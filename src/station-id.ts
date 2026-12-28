// NIX/FM Top-of-the-Hour Station ID + Live Atlanta Weather + Auto Sunday Builders Club Countdown.
// Runs at most once per Eastern Time hour (persisted across restarts in station-id-state.json),
// uses Open-Meteo for live Atlanta temperature/conditions with a 2.5s timeout and graceful fallback,
// and masters cleanly through the standard -16 LUFS / -1.5 dBTP studio chain.

import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getActiveSeasonNumber } from './season-engine.ts';
import { PolarLog, weatherLine } from './polar-log.ts';
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { buildLiveCruiseUndertonePrompt, isOmarchyCruiseEnabled, readLiveCruisePublicStatus } from './omarchy-cruise.ts';
import {
  buildLiveStationUndertonePrompt,
  isNixStationSeason2Enabled,
  readLiveStationPublicStatus,
} from './nix-station.ts';
import {
  buildLiveSubUndertonePrompt,
  isNixDeepSeason3Enabled,
  readLiveSubPublicStatus,
} from './nix-deep.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { audioWithArt, type SegmentArtRequest, type SegmentArtResult } from './segment-art.ts';
import { pickFallbackSfx, renderSfxWav, type SfxKind } from './sfx-library.ts';

import { renderProgramMaster } from './studio-mix.ts';

export interface StationIdDeps {
  studioScript?: (script: string, rendered: boolean) => Promise<void>;
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  timeOffsetMin: number;
  ollamaChat: FactCheckLlmFn;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (path: string) => Promise<number>;
  runCmd: (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
}

interface StationIdState {
  lastHourKey: string;
}

const WMO_WEATHER_DESC: Record<number, string> = {
  0: 'clear skies',
  1: 'mostly clear skies',
  2: 'partly cloudy skies',
  3: 'overcast skies',
  45: 'fog',
  48: 'freezing fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'steady drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  80: 'passing rain showers',
  81: 'rain showers',
  82: 'heavy rain showers',
  95: 'thunderstorms',
};

const BROADCAST_MASTER_AF =
  'highpass=f=75,equalizer=f=180:t=q:w=1.2:g=1.6,equalizer=f=3200:t=q:w=1.5:g=1.3,equalizer=f=6800:t=q:w=2.0:g=-1.8,acompressor=threshold=-20dB:ratio=2.4:attack=12:release=160,loudnorm=I=-16:TP=-1.5:LRA=11,apad=pad_dur=0.85';

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function getEtTimeParts(offsetMin = 8): {
  hourKey: string;
  weekday: string;
  hour24: number;
  minute: number;
  spokenHour: string;
  sundaySpaceNote: string | null;
} {
  const d = new Date(Date.now() + offsetMin * 60_000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const hour24 = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  const weekday = get('weekday');
  // Snap top-of-hour label when minute >= 52 (pre-rendered a few minutes ahead for the upcoming hour)
  const displayHour24 = minute >= 52 ? (hour24 + 1) % 24 : hour24;
  const hour12 = displayHour24 % 12 === 0 ? 12 : displayHour24 % 12;
  const ampm = displayHour24 >= 12 ? 'P M' : 'A M';
  const spokenHour = `${hour12} o'clock ${ampm} Eastern`;
  const hourKey = `${get('year')}-${get('month')}-${get('day')}-${String(displayHour24).padStart(2, '0')}`;

  // Auto countdown whenever Sunday Builders Club (Sundays 3 PM ET on X Spaces) is within 24 hours!
  let sundaySpaceNote: string | null = null;
  if (weekday === 'Saturday' && hour24 >= 15) {
    sundaySpaceNote = 'Tomorrow at 3 PM Eastern, the Omarchy Sunday Builders Club X Space goes on air with @SundayBuildClub — come hang out!';
  } else if (weekday === 'Sunday' && displayHour24 < 15) {
    const hrsLeft = 15 - displayHour24;
    if (hrsLeft <= 1) {
      sundaySpaceNote = 'Coming up in less than an hour at 3 PM Eastern: the Omarchy Sunday Builders Club X Space with @SundayBuildClub!';
    } else {
      sundaySpaceNote = `Today at 3 PM Eastern (just ${hrsLeft} hours away): the Omarchy Sunday Builders Club X Space with @SundayBuildClub!`;
    }
  }

  return { hourKey, weekday, hour24, minute, spokenHour, sundaySpaceNote };
}

async function fetchAtlantaWeather(): Promise<string | null> {
  try {
    const res = await fetch(
      'https://api.open-meteo.com/v1/forecast?latitude=33.749&longitude=-84.388&current=temperature_2m,weather_code&temperature_unit=fahrenheit',
      { signal: AbortSignal.timeout(2500) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
    const temp = data?.current?.temperature_2m;
    const code = data?.current?.weather_code;
    if (typeof temp !== 'number' || !Number.isFinite(temp)) return null;
    const rounded = Math.round(temp);
    const desc = typeof code === 'number' && WMO_WEATHER_DESC[code] ? WMO_WEATHER_DESC[code] : 'classic Atlanta weather';
    return `${rounded} degrees and ${desc} in Atlanta`;
  } catch {
    return null;
  }
}

export class StationIdScheduler {
  private readonly statePath: string;
  private state: StationIdState = { lastHourKey: '' };

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'station-id-state.json');
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<StationIdState>;
      this.state = { lastHourKey: typeof parsed.lastHourKey === 'string' ? parsed.lastHourKey : '' };
    } catch {
      this.state = { lastHourKey: '' };
    }
  }

  // Due when the estimated air time enters the tight top-of-hour window (:55..:05) and has not yet aired for that hourKey.
  isDue(timeOffsetMin = 8): boolean {
    const { hourKey, minute } = getEtTimeParts(timeOffsetMin);
    const inTopOfHourWindow = minute >= 55 || minute <= 5;
    return inTopOfHourWindow && this.state.lastHourKey !== hourKey;
  }

  async markDone(hourKey: string): Promise<void> {
    this.state.lastHourKey = hourKey;
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}

export async function buildStationIdSegment(
  seq: number,
  voiceHost: HostInfo,
  scheduler: StationIdScheduler,
  deps: StationIdDeps,
  opts: { outDir?: string; recordState?: boolean } = {},
): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-stationid-${Date.now()}`;
  const timeInfo = getEtTimeParts(deps.timeOffsetMin);
  // Forecast exact listener air time (queue lead + speaker delay) so Cruise Station IDs never announce a stale clock!
  const forecastAirDate = new Date(
    Date.now() + Math.max((Number(deps.timeOffsetMin) || 0) * 60, 28) * 1000 + 8_000,
  );
  const polar = getActiveSeasonNumber() === 4;
  let fieldReport = '';
  if (polar) {
    const log = new PolarLog(deps.stateDir);
    try { const w=await log.refresh(); if(w) fieldReport=weatherLine(w); }
    finally { log.close(); }
  }
  const subActive = isNixDeepSeason3Enabled();
  const subStatus = subActive
    ? await readLiveSubPublicStatus(deps.stateDir, [], forecastAirDate).catch(() => null)
    : null;
  const stationActive = !polar && !subActive && isNixStationSeason2Enabled();
  const stationStatus = stationActive
    ? await readLiveStationPublicStatus(deps.stateDir, forecastAirDate).catch(() => null)
    : null;
  const cruiseActive = !polar && !subActive && !stationActive && isOmarchyCruiseEnabled();
  const cruiseStatus = cruiseActive
    ? await readLiveCruisePublicStatus(deps.stateDir, forecastAirDate).catch(() => null)
    : null;
  const weather = polar || subActive || stationActive || cruiseActive ? null : await fetchAtlantaWeather();
  const cruiseUndertone = polar ? '' : subActive && subStatus
    ? buildLiveSubUndertonePrompt(subStatus)
    : stationActive
    ? await buildLiveStationUndertonePrompt(deps.stateDir, {
        now: forecastAirDate,
        segmentKind: 'station-id',
      }).catch(() => '')
    : await buildLiveCruiseUndertonePrompt(deps.stateDir, {
        now: forecastAirDate,
        segmentKind: 'station-id',
      }).catch(() => '');

  const system = subActive && subStatus
    ? `You are writing a crisp, ultra-cool 12-to-18-second Top-of-the-Hour FM Station ID for NIX/FM (NixFM.com) broadcasting 100% from two miles beneath the ocean aboard 1986 research submarine NIX-DEEP 1!
Write 2 to 3 punchy spoken sentences (35 to 55 words total) read by one confident FM voice.
MUST include:
1. Open directly with "Live from two miles beneath the Atlantic aboard NIX Deep One in ${subStatus.clock.sector.name}..."!
2. Mention depth (${subStatus.clock.depthFeet.toLocaleString()} feet down, ${subStatus.clock.waterTempC} degree ocean cooling for hex) and salty Larry keeping watch topside on the Azores Starlink barge.
3. Station callout: NIX/FM at NixFM.com (nonstop Omarchy, Linux, and zero-cloud local AI radio across 500 submarine episodes).
4. NEVER mention Low Earth Orbit, Station NIX-1, cruise ships, or an Atlanta studio! Output plain spoken text only. No markdown, no labels, no stage directions, no quotes.
${cruiseUndertone}`
    : stationActive && stationStatus
    ? `You are writing a crisp, ultra-cool 12-to-18-second Top-of-the-Hour FM Station ID for NIX/FM (NixFM.com) broadcasting 100% from Low Earth Orbit aboard future-ghetto Station NIX-1!
Write 2 to 3 punchy spoken sentences (35 to 55 words total) read by one confident FM voice.
MUST include:
1. Open directly with "Live from Orbit aboard Station NIX One, two hundred fifty four miles above ${stationStatus.clock.sector.region}..."!
2. Mention orbital phase (${stationStatus.clock.isEclipse ? 'Earth shadow eclipse' : `orbital sunrise ${stationStatus.clock.sunriseNumberToday} of sixteen today`}) and salty Larry keeping watch down at Atlanta Mission Control.
3. Station callout: NIX/FM at NixFM.com (nonstop Omarchy, Linux, and zero-cloud local AI radio across 500 orbital episodes).
4. NEVER mention the old cruise ship and NEVER say we are in an Atlanta studio! Output plain spoken text only. No markdown, no labels, no stage directions, no quotes.
${cruiseUndertone}`
    : cruiseActive && cruiseStatus
    ? `You are writing a crisp, ultra-cool 12-to-18-second Top-of-the-Hour FM Station ID for NIX/FM (NixFM.com) broadcasting 100% from aboard the SS Omarchy World Cruise!
Write 2 to 3 punchy spoken sentences (35 to 55 words total) read by one confident FM voice.
MUST include:
1. Open directly with "Live from the Omarchy Cruise aboard the SS Omarchy in ${cruiseStatus.port.city}, ${cruiseStatus.port.country}..."!
2. Announce the SS Omarchy's real local time (${cruiseStatus.port.localTime.split(' local')[0]}) and real live weather (${cruiseStatus.port.weather.tempF} degrees Fahrenheit, ${cruiseStatus.port.weather.condition}).
3. Station callout: NIX/FM at NixFM.com (nonstop Omarchy, Linux, and local-AI talk across 200 world cruise episodes).
4. NEVER say we are in an Atlanta studio! Output plain spoken text only. No markdown, no labels, no stage directions, no quotes.
${cruiseUndertone}`
    : `You are writing a crisp, ultra-cool 12-to-18-second Top-of-the-Hour FM Station ID for NIX/FM (NixFM.com).
Write 2 to 3 punchy spoken sentences (35 to 55 words total) read by one confident FM voice.
MUST include:
1. Station callout: NIX/FM at NixFM.com, Linux and Omarchy from Atlanta. Vary the wording around the call letters and clock.
2. Exact top-of-the-hour Eastern Time provided below (and Atlanta weather if provided).
3. If an upcoming event note is provided, include a tight 1-line plug for it.
4. Keep it sleek, modern cyberpunk FM radio — zero cheesy radio clichés, zero "wild"/"terrifying"/"insane".
${cruiseUndertone ? `${cruiseUndertone}\n` : ''}Output plain spoken text only. No markdown, no labels, no stage directions, no quotes.`;

  const user = subActive && subStatus
    ? `${buildCanonicalFactAnchor()}

SUBSEA ZONE: ${subStatus.clock.sector.name} (${subStatus.clock.sector.relay})
DEPTH & PHASE: -${subStatus.clock.depthFeet.toLocaleString()} ft (${subStatus.clock.pressurePsi.toLocaleString()} PSI) | ${subStatus.clock.phaseLabel}
EPISODE PROGRESS: NIX-DEEP 1 Episode ${subStatus.airedCount}/${subStatus.totalScripts} (Patrol Cycle ${subStatus.patrolCycle})
UPCOMING EVENT NOTE: ${timeInfo.sundaySpaceNote || 'none'}

Write the crisp 12-to-18-second NIX-DEEP 1 Submarine Station ID now (NO orbit, NO cruise ship, NO Atlanta studio!).`
    : stationActive && stationStatus
    ? `${buildCanonicalFactAnchor()}

ORBITAL SECTOR: ${stationStatus.clock.sector.region} (${stationStatus.clock.sector.relay})
ORBITAL PHASE: ${stationStatus.clock.phaseLabel}
EPISODE PROGRESS: Station NIX-1 Episode ${stationStatus.airedCount}/${stationStatus.totalScripts} (Orbit Cycle ${stationStatus.orbitCycle})
UPCOMING EVENT NOTE: ${timeInfo.sundaySpaceNote || 'none'}

Write the crisp 12-to-18-second Station NIX-1 Orbital Station ID now (NO cruise ship, NO Atlanta studio!).`
    : cruiseActive && cruiseStatus
    ? `${buildCanonicalFactAnchor()}

SHIP PORT: ${cruiseStatus.port.city}, ${cruiseStatus.port.country} (SS Omarchy Episode ${cruiseStatus.airedCount}/${cruiseStatus.totalScripts})
PORT LOCAL TIME: ${cruiseStatus.port.localTime}
PORT LIVE WEATHER: ${cruiseStatus.port.weather.spokenSummary}
UPCOMING EVENT NOTE: ${timeInfo.sundaySpaceNote || 'none'}

Write the crisp 12-to-18-second SS Omarchy Cruise Station ID now (NO Atlanta studio references!).`
    : `${buildCanonicalFactAnchor()}

TIME: ${timeInfo.weekday}, ${timeInfo.spokenHour}
ATLANTA WEATHER: ${weather || 'unavailable (skip weather smoothly)'}
UPCOMING EVENT NOTE: ${timeInfo.sundaySpaceNote || 'none'}

Write the crisp 12-to-18-second Station ID now.`;

  let script = '';
  if (polar) {
    const stationLines = [
      'Fred gave Larry the keys. You get the ninth line.',
      'A piano on the ice, a voice on the tape, and one empty chair. It is yours.',
      'You are tuned to Line Nine. Choose the next move on the listener desk.',
      'Eight headsets in a radio hut. One more voice gets through. Yours.',
    ];
    script = ['This is Nix FM. Line Nine from Nix Pole One, Antarctica.', fieldReport, stationLines[timeInfo.hour24%4], 'NixFM.com.'].filter(Boolean).join(' ');
  } else try {
    script = mixUpOverusedAdjectives(cleanDisplay(await deps.ollamaChat(system, user, 220)));
  } catch (err) {
    if (deps.studioScript) throw err;
    script = subActive && subStatus
      ? `Live from two miles beneath the Atlantic aboard NIX Deep One in ${subStatus.clock.sector.name}! Cruising at minus ${subStatus.clock.depthFeet.toLocaleString()} feet with ${subStatus.clock.waterTempC}-degree ocean cooling while salty Larry rides the swells on our Azores surface barge. You are locked into NIX FM at NixFM.com.`
      : stationActive && stationStatus
      ? `Live from Orbit aboard Station NIX One, two hundred fifty four miles above ${stationStatus.clock.sector.region}! ${stationStatus.clock.isEclipse ? 'Cruising through Earth shadow eclipse' : `Catching orbital sunrise ${stationStatus.clock.sunriseNumberToday} of sixteen today`} while salty Larry guards Mission Control in Atlanta. You are locked into NIX FM at NixFM.com.`
      : cruiseActive && cruiseStatus
      ? `Live from the Omarchy Cruise aboard the SS Omarchy in ${cruiseStatus.port.city}! It is ${cruiseStatus.port.localTime.split(' local')[0]} with ${cruiseStatus.port.weather.tempF} degrees and ${cruiseStatus.port.weather.condition}. You are locked into NIX/FM at NixFM.com.`
      : `You are locked into NIX/FM at NixFM.com. It is ${timeInfo.spokenHour}${weather ? `, sitting at ${weather}` : ''}. ${timeInfo.sundaySpaceNote || 'Stay tuned for nonstop Linux, Omarchy, and AI talk.'}`;
  }
  if (script.length < 30) {
    script = stationActive && stationStatus
      ? `Live from Orbit aboard Station NIX One above ${stationStatus.clock.sector.region}. Nonstop Omarchy, Linux, and zero-cloud local AI radio rolls on at NixFM.com.`
      : cruiseActive && cruiseStatus
      ? `Live from the Omarchy Cruise aboard the SS Omarchy in ${cruiseStatus.port.city}, ${cruiseStatus.port.weather.tempF} degrees and ${cruiseStatus.port.weather.condition}. Nonstop Omarchy and AI radio rolls on at NixFM.com.`
      : `You are locked into NIX/FM at NixFM.com. It is ${timeInfo.spokenHour}${weather ? ` with ${weather}` : ''}. ${timeInfo.sundaySpaceNote || 'Nonstop Linux, Omarchy, and AI talk keeps rolling right now.'}`;
  }
  const sidFc = await factCheckScriptTurns({
    turns: [{ speaker: 'announcer', name: voiceHost.name, text: script }],
    segmentType: 'station-id',
    title: `Station ID (${timeInfo.spokenHour})`,
    groundingContext: `TIME: ${timeInfo.weekday}, ${timeInfo.spokenHour}\nWEATHER: ${fieldReport || weather || 'none'}\nEVENT: ${timeInfo.sundaySpaceNote || 'none'}`,
    ollamaChat: deps.ollamaChat,
    stateDir: deps.stateDir,
  });
  script = sidFc.turns[0]?.text || script;
  await deps.studioScript?.(script, false);

  const targetDir = opts.outDir || deps.queueDir;
  await mkdir(targetDir, { recursive: true });
  const workDir = join(deps.tmpDir, id);
  await mkdir(workDir, { recursive: true });

  try {
    const skyMood =
      timeInfo.hour24 >= 6 && timeInfo.hour24 < 11
        ? 'golden morning sunrise over the Atlanta Midtown skyline'
        : timeInfo.hour24 >= 11 && timeInfo.hour24 < 17
          ? 'crisp afternoon light over the Atlanta Midtown glass towers'
          : timeInfo.hour24 >= 17 && timeInfo.hour24 < 20
            ? 'warm twilight sunset glowing over the Atlanta skyline'
            : 'deep midnight neon glow over the Atlanta skyline';
    const artPromise = deps.generateArt
      ? deps
          .generateArt(
            polar ? {segmentId:id, title:'NIX/FM · Line Nine',topicSummary:'1978 Antarctic shortwave booth',kind:'polar',sourceUrl:'https://nixfm.com/polar'}
              : cruiseActive && cruiseStatus
              ? {
                  segmentId: id,
                  title: `SS Omarchy Station ID · ${cruiseStatus.port.city}`,
                  subtitle: `${cruiseStatus.port.localTime.split(' local')[0]} · ${cruiseStatus.port.weather.tempF}°F ${cruiseStatus.port.weather.condition}`,
                  topicSummary: `Luxury dark-obsidian cruise ship SS Omarchy illuminated in emerald lights docked in ${cruiseStatus.port.city}, ${cruiseStatus.port.country} with ${cruiseStatus.port.weather.condition}, glowing deck broadcast console overlooking ocean horizon, zero people`,
                  sourceUrl: 'https://radio.nixfred.com',
                  landmarkName: `SS OMARCHY · ${cruiseStatus.port.city.toUpperCase()}`,
                  kind: 'cruise',
                }
              : {
                  segmentId: id,
                  title: `NIX/FM Station ID (${timeInfo.spokenHour.replace(/ P M/, ' PM').replace(/ A M/, ' AM')})`,
                  subtitle: weather ? `Top of the Hour · ${weather}` : 'Top of the Hour · Atlanta, GA',
                  topicSummary: `Wide architectural glass radio broadcast booth overlooking ${skyMood}${weather ? ` with ${weather}` : ''}, glowing emerald-mint radio transmitter tower beacon and warm illuminated mixing console in foreground`,
                  sourceUrl: 'https://radio.nixfred.com',
                  kind: 'talk',
                },
          )
          .catch(() => null)
      : Promise.resolve(null);

    const used = new Set<SfxKind>();
    const openSfx = pickFallbackSfx('commercial', used, 'open');
    const closeSfx = pickFallbackSfx('commercial', used, 'close');

    const openWav = join(workDir, 'open.wav');
    const voiceWav = join(workDir, 'voice.wav');
    const closeWav = join(workDir, 'close.wav');
    const gapWav = join(workDir, 'gap.wav');

    const [openDur, voiceDur, closeDur] = await Promise.all([
      renderSfxWav(openSfx, openWav),
      deps.synthesizeTurn(script, voiceHost.voice, voiceWav),
      renderSfxWav(closeSfx, closeWav),
      deps.runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.09', gapWav]),
    ]);

    const listFile = join(workDir, 'concat.txt');
    await writeFile(
      listFile,
      `file '${openWav}'\nfile '${gapWav}'\nfile '${voiceWav}'\nfile '${gapWav}'\nfile '${closeWav}'\n`,
    );

    const stagedMp3 = join(workDir, 'out.mp3');
    const outMp3 = join(targetDir, `${id}.mp3`);
    await renderProgramMaster(stagedMp3, deps.runCmd, async post => {
      const { code, stderr } = await deps.runCmd([
        'ffmpeg', '-y',
        '-f', 'concat', '-safe', '0', '-i', listFile,
        '-af', BROADCAST_MASTER_AF + post,
        '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
        stagedMp3,
      ]);
      if (code !== 0) throw new Error(`ffmpeg station-id failed: ${stderr.slice(-250)}`);
    }, Boolean(deps.studioScript));
    const [durationSec, artRes] = await audioWithArt(deps.probeDuration(stagedMp3), artPromise, Boolean(deps.studioScript));
    if (durationSec <= 0) throw new Error('ffmpeg station-id produced unreadable audio');
    await rename(stagedMp3, outMp3).catch(async (err: any) => {
      if (err?.code === 'EXDEV') {
        await copyFile(stagedMp3, outMp3);
        await rm(stagedMp3, { force: true }).catch(() => {});
      } else {
        throw err;
      }
    });

    const timeline: TranscriptLine[] = [
      {
        speaker: 'announcer',
        name: `${voiceHost.name} (Station ID)`,
        voice: voiceHost.voice,
        text: script,
        startSec: Number((openDur + 0.09).toFixed(2)),
        endSec: Number((openDur + 0.09 + voiceDur).toFixed(2)),
      },
    ];

    const meta: SegmentMeta = {
      id,
      seq,
      type: 'commercial',
      title: `NIX/FM Station ID (${timeInfo.spokenHour.replace(/ P M/, ' PM').replace(/ A M/, ' AM')})`,
      subtitle: polar ? 'NIX-POLE 1 · Line Nine' : weather ? `Top of the Hour · ${weather}` : 'Top of the Hour · NixFM.com',
      sourceUrl: polar ? 'https://nixfm.com/polar' : timeInfo.sundaySpaceNote ? 'https://spaces.nixfred.com' : 'https://radio.nixfred.com',
      sourceLabel: 'NIX/FM Station ID',
      durationSec: Number(durationSec.toFixed(1)),
      audioPath: outMp3,
      createdAt: new Date().toISOString(),
      ...(artRes
        ? {
            artUrl: artRes.artUrl,
            artRenderSec: artRes.renderSec,
            artModel: artRes.model,
            artStamp: artRes.stampLabel,
          }
        : deps.studioScript ? { artUrl: '/art/' + encodeURIComponent(id) + '.jpg' } : {}),
      hosts: [{ slot: 'announcer', name: `${voiceHost.name} (Station ID)`, role: 'Top of Hour', voice: voiceHost.voice }],
      lines: timeline,
    };

    await deps.studioScript?.(script, true);
    await writeFileAtomic(join(targetDir, `${id}.json`), JSON.stringify(meta, null, 2));
    if (opts.recordState !== false) {
      await scheduler.markDone(timeInfo.hourKey);
    }
    console.log(
      `[producer] built STATION ID ${id} (${durationSec.toFixed(1)}s, voice=${voiceHost.voice}, weather=${weather || 'none'}, sfx=${openSfx}+${closeSfx})`,
    );
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
