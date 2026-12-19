// NIX/FM Season 2 Permanent Orbital Engine: "STATION NIX-1 — FUTURE GHETTO IN LOW EARTH ORBIT"
// 500 unique interconnected episodes (NX-001..NX-500), 10 story arcs, 6 future-ghetto modules,
// 16 live 90-minute orbital ground-track sectors, 15 deterministic $0 orbital DSP SFX gimmicks,
// NASA Quindar 2525/2475 Hz CAPCOM framing for salty Atlanta Mission Control Larry, and
// EVA Helmet-Mic bandpass EQ for outer-hull spacewalks.
//
// Episodes NX-001 through NX-010 use Larry:Prime's hand-written verbatim premiere scripts
// (src/nix-station-premiere.ts) strictly in order 1 -> 10 and auto-save to Broadcast Library!

import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FRED_CREW_HOST_INFO,
  type FredCrewScheduler,
  isFredVoice,
  isFredVoiceEnabled,
  sanitizeFredSpokenLine,
  STATION_FRED_PERSONA_BLOCK,
} from './fred-voice.ts';
import { isHexTtsEnabled, isHexTtsVoice, synthesizeHexTtsBatch } from './hex-tts.ts';
import { getHostBoothEqFilter } from './studio-mix.ts';
import {
  type OrbitalSfxKind,
  type PremiereEpisodeScript,
  STATION_CAST,
  STATION_PREMIERE_SCRIPTS,
  type StationHostKey,
} from './nix-station-premiere.ts';
import { guardCruiseSpeakerIdentity } from './omarchy-cruise.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { cleanDisplay, cleanWeirdPhrasings, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { SegmentArtEngine } from './segment-art.ts';
import { renderSfxWav, type SfxKind } from './sfx-library.ts';
import {
  formatSourceLabelForUrl,
  resolveArtworkSourceFromScript,
  verifyStorySourceUrl,
} from './urlguard.ts';

export interface StationModuleSpec {
  id: string;
  name: string;
  vibe: string;
  owner: string;
}

export interface StationSectorSpec {
  id: string;
  idx: number;
  name: string;
  region: string;
  lat: number;
  lon: number;
  relay: string;
  guestVoice: string;
}

export interface StationArcSpec {
  id: number;
  title: string;
  summary: string;
}

export interface StationEpisodeSpec {
  id: string;
  epNum: number;
  code: string;
  title: string;
  format: string;
  arcId: number;
  arcTitle: string;
  arcChapter: number;
  moduleId: string;
  sectorIdx: number;
  hosts: string[];
  includesLarry: boolean;
  includesFred: boolean;
  handWritten: boolean;
  saveToLibrary: boolean;
  gimmickType: string;
  gimmickSfx: OrbitalSfxKind | SfxKind;
  gimmickCue: string;
  futureGhettoProp: string;
  premise: string;
  openingHook: string;
  teachingTakeaway: string;
  parodyCeleb: { name: string; basedOn: string; voice: string; vibe: string } | null;
  relayGuest: { name: string; role: string; voice: string } | null;
  playsOmarchyMusic: boolean;
  evaHelmetHost: string | null;
}

interface StationCatalogFile {
  version: number;
  season: number;
  stationName: string;
  aesthetic: string;
  auctionLot: string;
  modules: StationModuleSpec[];
  sectors: StationSectorSpec[];
  arcs: StationArcSpec[];
  episodes: StationEpisodeSpec[];
}

const CATALOG_PATH = join(import.meta.dir, '..', 'data', 'nix-station-500.json');
const CATALOG: StationCatalogFile = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as StationCatalogFile;

export const STATION_MODULES: StationModuleSpec[] = CATALOG.modules;
export const STATION_SECTORS: StationSectorSpec[] = CATALOG.sectors;
export const STATION_ARCS: StationArcSpec[] = CATALOG.arcs;
export const STATION_EPISODES: StationEpisodeSpec[] = CATALOG.episodes;

const MODULE_BY_ID = new Map(STATION_MODULES.map((m) => [m.id, m]));
const SECTOR_BY_IDX = new Map(STATION_SECTORS.map((s) => [s.idx, s]));
const ARC_BY_ID = new Map(STATION_ARCS.map((a) => [a.id, a]));
const EP_BY_ID = new Map(STATION_EPISODES.map((e) => [e.id, e]));

export function isNixStationSeason2Enabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.NIX_STATION_SEASON2 ?? '1').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

export interface OrbitalClockContext {
  orbitMinute: number; // 0..89
  orbitNumberToday: number; // 1..16
  sunriseNumberToday: number; // 1..16
  isEclipse: boolean;
  phaseLabel: string;
  sector: StationSectorSpec;
  altitudeMiles: number;
  velocityMph: number;
  liveCityShoutout: string;
  utcClockSpoken: string;
}

export function getOrbitalClockContext(now = new Date(), liveCities: string[] = []): OrbitalClockContext {
  const totalMinUtc = now.getUTCHours() * 60 + now.getUTCMinutes();
  const orbitMinute = totalMinUtc % 90;
  const orbitNumberToday = Math.floor(totalMinUtc / 90) + 1;
  const sectorIdx = Math.floor((orbitMinute / 90) * STATION_SECTORS.length) % STATION_SECTORS.length;
  const sector = SECTOR_BY_IDX.get(sectorIdx) || STATION_SECTORS[0]!;
  const isEclipse = orbitMinute >= 54 && orbitMinute < 88;
  const phaseLabel = isEclipse
    ? `Earth Shadow Eclipse (minute ${orbitMinute} of 90)`
    : `Orbital Sunlight — Sunrise #${orbitNumberToday} of 16 today (minute ${orbitMinute} of 90)`;

  const cleanCities = liveCities.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 4);
  const liveCityShoutout = cleanCities.length
    ? `Active NixFM.com listeners tuned in below right now: ${cleanCities.join(', ')}`
    : `Passing 254 miles above ${sector.region} (${sector.relay})`;

  const hh = now.getUTCHours();
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  const utcClockSpoken = `${String(hh).padStart(2, '0')}:${mm} UTC`;

  return {
    orbitMinute,
    orbitNumberToday,
    sunriseNumberToday: orbitNumberToday,
    isEclipse,
    phaseLabel,
    sector,
    altitudeMiles: 254,
    velocityMph: 17500,
    liveCityShoutout,
    utcClockSpoken,
  };
}

export interface NixStationState {
  orbitCycle: number;
  totalProduced: number;
  airedIds: string[];
  lastEpisodeId: string | null;
  lastFormat: string | null;
  recentCallbacks: Array<{
    code: string;
    title: string;
    arcTitle: string;
    gimmickType: string;
    moduleName: string;
    airedAt: string;
  }>;
  savedLibraryCodes: string[];
  recentHumanHosts: string[];
  updatedAt: string;
}

const DEFAULT_STATE: NixStationState = {
  orbitCycle: 1,
  totalProduced: 0,
  airedIds: [],
  lastEpisodeId: null,
  lastFormat: null,
  recentCallbacks: [],
  savedLibraryCodes: [],
  recentHumanHosts: [],
  updatedAt: new Date(0).toISOString(),
};

export class NixStationScheduler {
  private readonly statePath: string;
  private state: NixStationState = { ...DEFAULT_STATE };

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'nix-station-state.json');
  }

  async load(): Promise<NixStationState> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<NixStationState>;
      this.state = {
        ...DEFAULT_STATE,
        ...parsed,
        airedIds: Array.isArray(parsed.airedIds) ? parsed.airedIds : [],
        recentCallbacks: Array.isArray(parsed.recentCallbacks) ? parsed.recentCallbacks.slice(-12) : [],
        savedLibraryCodes: Array.isArray(parsed.savedLibraryCodes) ? parsed.savedLibraryCodes : [],
        recentHumanHosts: Array.isArray(parsed.recentHumanHosts) ? parsed.recentHumanHosts.slice(-24) : [],
      };
    } catch {
      this.state = { ...DEFAULT_STATE };
    }
    return this.state;
  }

  private async save(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2));
    await rename(tmp, this.statePath);
  }

  getState(): NixStationState {
    return this.state;
  }

  peekNextEpisode(now = new Date(), liveCities: string[] = []): { episode: StationEpisodeSpec; clock: OrbitalClockContext } {
    const aired = new Set(this.state.airedIds);
    const clock = getOrbitalClockContext(now, liveCities);

    // STRICT SEQUENTIAL LOCK for the 10 Premiere Episodes (NX-001 through NX-010):
    // Guarantees the 5-part Launch Arc + first 5 orbital shows ALWAYS air 1 -> 2 -> ... -> 10 in exact order!
    for (let n = 1; n <= 10; n++) {
      const premId = `nx-${String(n).padStart(3, '0')}`;
      if (!aired.has(premId)) {
        const ep = EP_BY_ID.get(premId);
        if (ep) return { episode: ep, clock };
      }
    }

    let remaining = STATION_EPISODES.filter((e) => e.epNum > 10 && !aired.has(e.id));
    if (remaining.length === 0) {
      // Orbit Cycle 2+ begins cleanly after all 500 episodes air!
      remaining = STATION_EPISODES.filter((e) => e.epNum > 5);
    }

    // Progress sequentially through the 10 story arcs (50 episodes per arc) while preferring
    // variety across consecutive formats and gimmicks + live orbital sector synergy.
    const nextArcId = Math.min(...remaining.map((e) => e.arcId));
    const arcPool = remaining.filter((e) => e.arcId === nextArcId);
    const recentGimmicks = new Set(this.state.recentCallbacks.slice(-2).map((c) => c.gimmickType));

    const score = (ep: StationEpisodeSpec): number => {
      let s = 0;
      // Preserve exact finale sequence for NX-491..500
      if (ep.epNum >= 491) return 10000 - ep.epNum;
      if (ep.sectorIdx === clock.sector.idx) s += 45;
      if (clock.isEclipse && ep.format === 'eclipse-hotmic') s += 40;
      if (!clock.isEclipse && ep.format === 'cupola-flyover') s += 20;
      if (this.state.lastFormat && ep.format !== this.state.lastFormat) s += 30;
      if (recentGimmicks.has(ep.gimmickType)) s -= 32;
      // Mild chronological bias so chapters advance smoothly
      s -= ep.epNum * 0.08;
      return s;
    };

    arcPool.sort((a, b) => score(b) - score(a));
    return { episode: arcPool[0]!, clock };
  }

  async recordCompleted(episodeId: string, savedToLibrary = false, humanHostsUsed: string[] = []): Promise<void> {
    await this.load();
    const ep = EP_BY_ID.get(episodeId);
    this.state.totalProduced += 1;
    this.state.lastEpisodeId = episodeId;
    if (humanHostsUsed.length > 0) {
      this.state.recentHumanHosts = [...this.state.recentHumanHosts, ...humanHostsUsed].slice(-24);
    }
    if (ep) {
      this.state.lastFormat = ep.format;
      const mod = MODULE_BY_ID.get(ep.moduleId);
      this.state.recentCallbacks = [
        ...this.state.recentCallbacks,
        {
          code: ep.code,
          title: ep.title,
          arcTitle: ep.arcTitle,
          gimmickType: ep.gimmickType,
          moduleName: mod?.name || ep.moduleId,
          airedAt: new Date().toISOString(),
        },
      ].slice(-12);
      if (savedToLibrary && !this.state.savedLibraryCodes.includes(ep.code)) {
        this.state.savedLibraryCodes.push(ep.code);
      }
    }
    if (!this.state.airedIds.includes(episodeId)) {
      this.state.airedIds.push(episodeId);
    }
    if (this.state.airedIds.length >= STATION_EPISODES.length) {
      this.state.orbitCycle += 1;
      // On Cycle 2+, keep NX-001..005 marked aired (we already launched!) and replay NX-006..500 fresh forever
      this.state.airedIds = ['nx-001', 'nx-002', 'nx-003', 'nx-004', 'nx-005'];
      console.log(`[nix-station] Completed all 500 orbital episodes! Entering Orbit Cycle #${this.state.orbitCycle}!`);
    }
    await this.save();
  }
}

export async function readLiveStationPublicStatus(
  stateDir: string,
  now = new Date(),
  liveCities: string[] = [],
): Promise<{
  stationName: string;
  orbitCycle: number;
  airedCount: number;
  totalScripts: number;
  clock: OrbitalClockContext;
  currentArcTitle: string;
  lastCode: string;
}> {
  const sched = new NixStationScheduler(stateDir);
  await sched.load();
  const st = sched.getState();
  const { episode, clock } = sched.peekNextEpisode(now, liveCities);
  return {
    stationName: CATALOG.stationName,
    orbitCycle: st.orbitCycle,
    airedCount: st.airedIds.length,
    totalScripts: STATION_EPISODES.length,
    clock,
    currentArcTitle: episode.arcTitle,
    lastCode: episode.code,
  };
}

/**
 * Standing orbital context block injected into EVERY non-episode show format
 * (Station IDs, Listener Q&A, Dev Bait repo drops, Live Studio Notes, Larry Hot Takes)
 * whenever Season 2 (STATION NIX-1) is active.
 */
export async function buildLiveStationUndertonePrompt(
  stateDir: string,
  opts: {
    now?: Date;
    liveCities?: string[];
    isFredInBooth?: boolean;
    segmentKind?: 'talk' | 'news' | 'qa' | 'devbait' | 'roundtable' | 'gimmick' | 'mirror' | 'dropin' | 'station-id';
  } = {},
): Promise<string> {
  if (!isNixStationSeason2Enabled()) return '';
  const st = await readLiveStationPublicStatus(stateDir, opts.now || new Date(), opts.liveCities || []);
  const { clock } = st;
  const kind = opts.segmentKind || 'talk';
  const fredLine = opts.isFredInBooth
    ? 'FRED NIX IS RIGHT HERE IN ORBIT WITH US: Fred is floating beside the hosts inside the future-ghetto Cupola Broadcast Deck of Station NIX-1 (254 miles up), speaking in first person with ZERO profanity!'
    : 'FRED NIX AND ALL 8 HUMAN HOSTS ARE IN ORBIT ABOARD STATION NIX-1: Fred bought this beat-up 1998 6-module future-ghetto space station at GSA Auction Lot #407 for $14,200 + shipping and brought all 8 human hosts into Low Earth Orbit. ONLY SALTY LARRY got stuck alone in Atlanta Mission Control (CAPCOM) after missing hatch-lock by 12 seconds!';

  return [
    'MANDATORY LIVE SEASON 2 SETTING: STATION NIX-1 (FUTURE GHETTO IN LOW EARTH ORBIT — NO CRUISE SHIP, NO ATLANTA STUDIO!)',
    `- STATION STATUS: Orbit Cycle #${st.orbitCycle}, Episode ${st.lastCode} (${st.airedCount}/${st.totalScripts} aired), Active Arc: "${st.currentArcTitle}".`,
    `- LIVE ORBITAL TELEMETRY: 254 miles up, 17,500 mph, ${clock.phaseLabel}, streaking directly over ${clock.sector.region} (${clock.sector.relay}).`,
    `- ${clock.liveCityShoutout}.`,
    `- FUTURE-GHETTO AESTHETIC: Flickering 1998 fluorescent tubes beside 100Gb fiber, bungee-corded lawn chairs facing Earth in the Cupola, Velcro'd microwave, zip-tied sunshades, hex bolted to the -270C outer hull radiator, YubiKey-padlocked snack locker, and welded-shut Section 7B leaking MIR_GUEST_5G Wi-Fi.`,
    `- ${fredLine}`,
    `- MANDATORY OPENER & URL RULE: Open naturally with "On the air from Orbit aboard Station NIX One..." (NEVER mention the old SS Omarchy cruise ship and NEVER say "broadcasting from our Atlanta studio"!). Always give the station URL as NixFM.com (never radio.nixfred.com!).`,
    kind === 'station-id'
      ? '- STATION ID RULE: Name Station NIX One in Low Earth Orbit (254 miles up), the current flyover region, sunlit/eclipse status, and NixFM.com.'
      : '- KEEP IT BALANCED: Cover the real tech/Omarchy news, listener Q&A, or Dev Bait repo thoroughly while weaving natural future-ghetto zero-G space station color throughout.',
  ].join('\n');
}

export const EVA_HELMET_AF =
  'highpass=f=380,lowpass=f=3100,equalizer=f=1500:t=q:w=1.4:g=4.0,acompressor=threshold=-20dB:ratio=4.0:attack=4:release=80,volume=-1.5dB';

const ORBITAL_SFX_SET = new Set<string>([
  'QUINDAR_INTRO',
  'QUINDAR_OUTRO',
  'ROCKET_IGNITION',
  'DOCKING_CLANK',
  'AIRLOCK_HISS',
  'SAA_STATIC',
  'SURPLUS_PA_CHIME',
  'ORBITAL_SUNRISE',
  'COSMIC_BITFLIP',
  'CENTRIFUGE_HUM',
  'SECTION_7B_KNOCKS',
  'FLYOVER_PING',
]);

export function isOrbitalSfx(sfx: string): sfx is OrbitalSfxKind {
  return ORBITAL_SFX_SET.has(sfx);
}

/**
 * Synthesizes 100% deterministic $0 orbital broadcast SFX WAVs (44.1kHz stereo, cleanly leveled)
 * via FFmpeg lavfi so Station NIX-1 has authentic NASA Quindar tones, rocket ignition, docking clanks,
 * airlock hisses, and Section 7B bulkhead knocks with zero licensing spend.
 */
export async function renderOrbitalSfxWav(
  sfx: OrbitalSfxKind,
  outWav: string,
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
): Promise<number> {
  const specs: Record<OrbitalSfxKind, { input: string; dur: number; af: string }> = {
    QUINDAR_INTRO: {
      input: 'sine=frequency=2525:sample_rate=44100:duration=0.18',
      dur: 0.18,
      af: 'afade=t=in:st=0:d=0.01,afade=t=out:st=0.15:d=0.03,volume=-14dB',
    },
    QUINDAR_OUTRO: {
      input: 'sine=frequency=2475:sample_rate=44100:duration=0.18',
      dur: 0.18,
      af: 'afade=t=in:st=0:d=0.01,afade=t=out:st=0.15:d=0.03,volume=-15dB',
    },
    ROCKET_IGNITION: {
      input: 'anoisesrc=color=brown:sample_rate=44100:amplitude=0.75:duration=2.4',
      dur: 2.4,
      af: 'lowpass=f=340,highpass=f=32,afade=t=in:st=0:d=0.45,afade=t=out:st=1.7:d=0.7,volume=-8dB',
    },
    DOCKING_CLANK: {
      input: "aevalsrc='0.7*sin(2*PI*118*t)*exp(-7*t)+0.45*sin(2*PI*312*t)*exp(-11*t)+0.35*sin(2*PI*740*t)*exp(-16*t)':s=44100:d=0.85",
      dur: 0.85,
      af: 'highpass=f=50,lowpass=f=3600,aecho=0.8:0.5:45:0.35,volume=-7dB',
    },
    AIRLOCK_HISS: {
      input: 'anoisesrc=color=pink:sample_rate=44100:amplitude=0.55:duration=1.15',
      dur: 1.15,
      af: 'highpass=f=900,lowpass=f=6800,afade=t=in:st=0:d=0.08,afade=t=out:st=0.55:d=0.60,volume=-12dB',
    },
    SAA_STATIC: {
      input: 'anoisesrc=color=white:sample_rate=44100:amplitude=0.45:duration=0.85',
      dur: 0.85,
      af: 'bandpass=f=2200:width_type=h:w=2800,afade=t=in:st=0:d=0.04,afade=t=out:st=0.65:d=0.20,volume=-14dB',
    },
    SURPLUS_PA_CHIME: {
      input: "aevalsrc='if(lt(t,0.22),0.5*sin(2*PI*659.25*t)*exp(-5*t),if(lt(t,0.44),0.5*sin(2*PI*523.25*t)*exp(-5*(t-0.22)),0.5*sin(2*PI*783.99*t)*exp(-4*(t-0.44))))':s=44100:d=0.85",
      dur: 0.85,
      af: 'bandpass=f=1200:width_type=h:w=1800,volume=-12dB',
    },
    ORBITAL_SUNRISE: {
      input: "aevalsrc='0.30*sin(2*PI*440*t)+0.25*sin(2*PI*554.37*t)+0.25*sin(2*PI*659.25*t)+0.15*sin(2*PI*880*t)':s=44100:d=1.35",
      dur: 1.35,
      af: 'afade=t=in:st=0:d=0.35,afade=t=out:st=0.75:d=0.60,volume=-13dB',
    },
    COSMIC_BITFLIP: {
      input: "aevalsrc='0.45*sin(2*PI*(1800+900*sin(2*PI*38*t))*t)':s=44100:d=0.38",
      dur: 0.38,
      af: 'afade=t=in:st=0:d=0.01,afade=t=out:st=0.32:d=0.06,volume=-14dB',
    },
    CENTRIFUGE_HUM: {
      input: "aevalsrc='0.45*sin(2*PI*(65+65*t)*t)+0.20*sin(2*PI*(130+130*t)*t)':s=44100:d=1.2",
      dur: 1.2,
      af: 'lowpass=f=600,afade=t=in:st=0:d=0.25,afade=t=out:st=0.85:d=0.35,volume=-11dB',
    },
    SECTION_7B_KNOCKS: {
      input: "aevalsrc='0.8*sin(2*PI*92*t)*exp(-14*mod(t,0.42))+0.4*sin(2*PI*240*t)*exp(-22*mod(t,0.42))':s=44100:d=1.26",
      dur: 1.26,
      af: 'lowpass=f=800,aecho=0.8:0.5:55:0.3,volume=-7dB',
    },
    FLYOVER_PING: {
      input: "aevalsrc='0.55*sin(2*PI*1760*t)*exp(-6.5*t)':s=44100:d=0.55",
      dur: 0.55,
      af: 'aecho=0.8:0.5:110:0.35,volume=-12dB',
    },
  };
  const sp = specs[sfx];
  const res = await runCmd([
    'ffmpeg', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', sp.input,
    '-af', `${sp.af},pan=stereo|c0=0.70*c0|c1=0.70*c0,aformat=sample_fmts=s16:channel_layouts=stereo`,
    '-ar', '44100', '-ac', '2',
    outWav,
  ]);
  return res.code === 0 ? sp.dur : 0;
}

export interface NixStationDeps {
  stateDir: string;
  queueDir: string;
  priorityDir: string;
  tmpDir: string;
  larryVoice: string;
  hostVoices: Record<string, { name: string; voice: string; role: string }>;
  artEngine: SegmentArtEngine;
  ollamaChat: (system: string, user: string, maxTokens: number, opts?: { temperature?: number }) => Promise<string>;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (filePath: string) => Promise<number>;
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  pickOmarchyMusicTrack?: () => Promise<{ title: string; artist: string; path: string } | null>;
  fetchOmarchyNewsBrief?: () => Promise<{ title: string; sourceUrl: string; sourceLabel: string; facts: string[] } | null>;
  getLiveListenerCities?: () => string[];
  fredCrewScheduler?: FredCrewScheduler;
  autoSaveToLibrary?: (segmentId: string) => Promise<boolean>;
}

interface ParsedTurn {
  speaker: string;
  name: string;
  voice: string;
  text: string;
  evaHelmet?: boolean;
  capcomQuindar?: boolean;
}

export function parseStationScript(
  raw: string,
  slots: Array<{ tag: string; speaker: string; name: string; voice: string; evaHelmet?: boolean; capcomQuindar?: boolean }>,
): Array<{ kind: 'turn'; turn: ParsedTurn } | { kind: 'musicDrop' }> {
  const byTag = new Map<string, (typeof slots)[number]>();
  for (const sl of slots) {
    byTag.set(sl.tag.toUpperCase(), sl);
    byTag.set(sl.name.split(/\s+/)[0]!.toUpperCase(), sl);
  }
  const items: Array<{ kind: 'turn'; turn: ParsedTurn } | { kind: 'musicDrop' }> = [];
  let pendingSlot: (typeof slots)[number] | null = null;
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[?MUSIC[_\s-]*DROP\]?$/i.test(line)) {
      pendingSlot = null;
      items.push({ kind: 'musicDrop' });
      continue;
    }
    const cleanedLine = line.replace(/^(?:[-*•]+|\d+[.):-])\s+/, '').replace(/^(?:\*\*|__)/, '');
    const m = /^([A-Za-z][A-Za-z0-9 _-]{0,24}?)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/.exec(cleanedLine);
    if (m) {
      const rawTag = m[1]!.trim().toUpperCase().split(/\s+/)[0]!;
      const sl = byTag.get(rawTag);
      if (sl) {
        const body = m[2]!.trim();
        if (!body) {
          pendingSlot = sl;
          continue;
        }
        pendingSlot = null;
        let text = mixUpOverusedAdjectives(cleanWeirdPhrasings(cleanDisplay(body)));
        if (isFredVoice(sl.voice)) {
          text = sanitizeFredSpokenLine(text);
        }
        if (text.length < 4) continue;
        items.push({
          kind: 'turn',
          turn: {
            speaker: sl.speaker,
            name: sl.name,
            voice: sl.voice,
            text,
            evaHelmet: sl.evaHelmet,
            capcomQuindar: sl.capcomQuindar,
          },
        });
        continue;
      }
    }
    if (pendingSlot) {
      let text = mixUpOverusedAdjectives(cleanWeirdPhrasings(cleanDisplay(cleanedLine)));
      if (isFredVoice(pendingSlot.voice)) {
        text = sanitizeFredSpokenLine(text);
      }
      if (text.length >= 4) {
        items.push({
          kind: 'turn',
          turn: {
            speaker: pendingSlot.speaker,
            name: pendingSlot.name,
            voice: pendingSlot.voice,
            text,
            evaHelmet: pendingSlot.evaHelmet,
            capcomQuindar: pendingSlot.capcomQuindar,
          },
        });
      }
      pendingSlot = null;
      continue;
    }
    // Continuation line wrapped across a newline inside an active host turn
    const prev = items[items.length - 1];
    if (prev && prev.kind === 'turn' && !/^\[?[A-Z0-9 _-]{2,24}\]?$/.test(cleanedLine)) {
      let extra = mixUpOverusedAdjectives(cleanWeirdPhrasings(cleanDisplay(cleanedLine)));
      if (isFredVoice(prev.turn.voice)) {
        extra = sanitizeFredSpokenLine(extra);
      }
      if (extra.length >= 2) {
        prev.turn.text = `${prev.turn.text} ${extra}`.replace(/\s+/g, ' ').trim();
      }
    }
  }
  return items;
}

export interface StationCastSlot {
  tag: string;
  speaker: 'host1' | 'host2' | 'larry';
  name: string;
  role: string;
  voice: string;
  evaHelmet: boolean;
  capcomQuindar: boolean;
}

const ORBITAL_HUMAN_HOST_KEYS: StationHostKey[] = [
  'stuart',
  'marcus',
  'devon',
  'claire',
  'maya',
  'vera',
  'anna',
  'nora',
];

export const LARRY_CAPCOM_GRIEVANCES: readonly string[] = [
  'arguing with Georgia Power because the backyard tracking dish tripped the garage breaker during a pass',
  'babysitting Freya the dog on the Atlanta porch while she stares up at the sky wondering where Fred went',
  'watching I-285 rush-hour traffic crawl outside the window while the crew brags about doing 17,500 mph with zero red lights',
  'fighting an expired TLS certificate on the Peachtree ground-relay dish right before an orbital handover',
  'explaining to the Atlanta HOA why a nine-foot surplus S-band tracking dish is bolted to the back deck',
  'signing for three surprise pallets of freeze-dried espresso pouches from a very confused Atlanta delivery driver',
  'replacing a screaming 40mm rack fan in the Atlanta closet while the crew complains about centrifuge bass shakers',
  'tracking the station ground-track from a booth at an Atlanta Waffle House over scattered-smothered hashbrowns',
  'blocking the crew from ordering a second Velcro-mounted air fryer on the station expense card',
  'scraping thick yellow Georgia pine pollen off the backyard satellite dish because it tanked the S-band SNR by 4 dB',
  'getting paged by Grafana because someone in orbit plugged a space heater into the UPS telemetry bus',
  'sitting on FAA hold music explaining why a 1998 surplus space station is broadcasting Omarchy Linux hot takes over Europe',
  'untangling ninety feet of yellow Cat6a patch cables in the Atlanta Mission Control garage',
  'waiting on a stubborn kernel rebuild on the ground-station Pi while the crew demands instant failover',
  'arguing with a rideshare launch broker after the snack resupply pod got bumped behind a weather satellite',
  'watching a Georgia thunderstorm add 180 milliseconds of rain-fade jitter to the Atlanta uplink dish',
  'auditing the orbital power budget because somebody left the centrifuge party LEDs running through three straight eclipses',
  'fixing a squeaky azimuth rotor on the backyard antenna mount with WD-40 and channel locks',
  'reviewing the crew\'s deeply questionable duct-tape patch schematic for Bulkhead 7B with zero safety sign-off',
  'dealing with a surprise Cape Canaveral customs invoice for one lightly scorched surplus orbital microwave',
  'babysitting the Atlanta UPS battery runtime during a Georgia brownout while nobody in orbit sends sympathy',
  'nursing a 2014 ThinkPad ground console through an SSH drop across the South Atlantic Anomaly',
  'staring at eight empty studio microphone arms in Atlanta while the crew flexes sixteen orbital sunrises a day',
  'swapping a flaky SFP+ fiber transceiver on the Atlanta ground switch while getting zero thank-you cards from orbit',
] as const;

export function pickLarryCapcomGrievance(epNum: number, orbitCycle = 1): string {
  const idx = Math.abs(Math.floor(epNum) + Math.floor(orbitCycle - 1) * 7) % LARRY_CAPCOM_GRIEVANCES.length;
  return LARRY_CAPCOM_GRIEVANCES[idx]!;
}

// Balanced 7-step cadence across 1, 2, and 3 other voices alongside Fred (~29% duo, ~43% trio, ~29% 4-way)
const OTHER_SPEAKER_COUNT_CADENCE = [2, 3, 1, 2, 3, 2, 1] as const;

/**
 * Permanent Season 2 Cast Rotator (Fred's $0 local GPU mandate):
 * - Fred Nix is in EVERY segment (100% when Fred voice is enabled)
 * - Paired with 1 to 3 rotating others (total 2 to 4 speakers per segment)
 * - Rotates fairly across all 8 human orbital hosts using persisted LRU history
 * - Brings salty Atlanta Mission Control Larry in often (~65-70% of segments) on 2s Quindar radio delay
 */
export function selectStationSegmentCast(opts: {
  ep: StationEpisodeSpec;
  rotationIndex: number;
  recentHumanHosts: string[];
  larryVoice: string;
  hostVoices?: Record<string, { name: string; voice: string; role: string }>;
  includeFred?: boolean;
}): {
  slots: StationCastSlot[];
  humanHostNames: string[];
  includesLarry: boolean;
  otherCount: number;
} {
  const { ep, rotationIndex, recentHumanHosts, larryVoice } = opts;
  const includeFred = opts.includeFred ?? true;
  const idx = Math.max(0, Math.floor(rotationIndex));
  const otherCount = OTHER_SPEAKER_COUNT_CADENCE[idx % OTHER_SPEAKER_COUNT_CADENCE.length]!;
  // Larry joins ~2 out of every 3 shows (or whenever the episode explicitly calls for CAPCOM Larry)
  const larryScheduled = Boolean(ep.includesLarry) || idx % 3 !== 2;

  const hasSpecialGuest = Boolean(ep.parodyCeleb || ep.relayGuest);
  // Decide whether Larry joins on this exact headcount
  let includeLarry = false;
  let includeSpecialGuest = false;
  let humanSlotsNeeded = otherCount;

  if (otherCount === 1) {
    // 1-other duos alternate between Fred + Larry (1-on-1 CAPCOM roast) and Fred + 1 orbital host
    if (larryScheduled && !ep.evaHelmetHost && Math.floor(idx / OTHER_SPEAKER_COUNT_CADENCE.length) % 2 === 0) {
      includeLarry = true;
      humanSlotsNeeded = 0;
    } else {
      includeLarry = false;
      humanSlotsNeeded = 1;
    }
  } else if (otherCount === 2) {
    if (larryScheduled) {
      includeLarry = true;
      humanSlotsNeeded = 1;
    } else if (hasSpecialGuest) {
      includeSpecialGuest = true;
      humanSlotsNeeded = 1;
    } else {
      humanSlotsNeeded = 2;
    }
  } else {
    // otherCount === 3 (full 4-person orbital table!)
    if (larryScheduled) {
      includeLarry = true;
      if (hasSpecialGuest) {
        includeSpecialGuest = true;
        humanSlotsNeeded = 1;
      } else {
        humanSlotsNeeded = 2;
      }
    } else if (hasSpecialGuest) {
      includeSpecialGuest = true;
      humanSlotsNeeded = 2;
    } else {
      humanSlotsNeeded = 3;
    }
  }

  // Score all 8 human orbital hosts by least-recently-used so every host gets fair rotation with Fred
  const lastSeenPos = new Map<string, number>();
  recentHumanHosts.forEach((h, i) => lastSeenPos.set(h.toLowerCase(), i));
  const veryRecent = new Set(recentHumanHosts.slice(-3).map((h) => h.toLowerCase()));
  const epPref = new Set((ep.hosts || []).map((h) => h.toLowerCase()));
  const evaKey = (ep.evaHelmetHost || '').toLowerCase();

  const rankedKeys = [...ORBITAL_HUMAN_HOST_KEYS].sort((a, b) => {
    const aEva = evaKey && a === evaKey ? -1000 : 0;
    const bEva = evaKey && b === evaKey ? -1000 : 0;
    if (aEva !== bEva) return aEva - bEva;
    const aLast = lastSeenPos.get(a) ?? -1;
    const bLast = lastSeenPos.get(b) ?? -1;
    // Slight preference for episode-authored host if they haven't JUST spoken in the last 3 appearances
    const aBonus = epPref.has(a) && !veryRecent.has(a) ? -3 : 0;
    const bBonus = epPref.has(b) && !veryRecent.has(b) ? -3 : 0;
    if (aLast + aBonus !== bLast + bBonus) return aLast + aBonus - (bLast + bBonus);
    return (ORBITAL_HUMAN_HOST_KEYS.indexOf(a) + idx) % 8 - ((ORBITAL_HUMAN_HOST_KEYS.indexOf(b) + idx) % 8);
  });

  const pickedHumanKeys = rankedKeys.slice(0, humanSlotsNeeded);
  const slots: StationCastSlot[] = [];
  const usedTags = new Set<string>();
  const pushUnique = (slot: StationCastSlot) => {
    if (usedTags.has(slot.tag)) return;
    usedTags.add(slot.tag);
    slots.push(slot);
  };

  // Lead speaker opens Turn 1 (first human orbital host if present, otherwise Fred)
  if (pickedHumanKeys[0]) {
    const h = STATION_CAST[pickedHumanKeys[0]];
    pushUnique({
      tag: h.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: 'host1',
      name: h.name,
      role: h.role,
      voice: h.voice,
      evaHelmet: evaKey === pickedHumanKeys[0],
      capcomQuindar: false,
    });
  }

  if (includeFred) {
    pushUnique({
      tag: 'FRED',
      speaker: slots.length === 0 ? 'host1' : 'host2',
      name: FRED_CREW_HOST_INFO.name,
      role: FRED_CREW_HOST_INFO.role,
      voice: FRED_CREW_HOST_INFO.voice,
      evaHelmet: false,
      capcomQuindar: false,
    });
  }

  for (let i = 1; i < pickedHumanKeys.length; i++) {
    const k = pickedHumanKeys[i]!;
    const h = STATION_CAST[k];
    pushUnique({
      tag: h.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: i % 2 === 1 ? 'host1' : 'host2',
      name: h.name,
      role: h.role,
      voice: h.voice,
      evaHelmet: evaKey === k,
      capcomQuindar: false,
    });
  }

  if (includeSpecialGuest && ep.parodyCeleb) {
    const gTag = ep.parodyCeleb.name.split(/\s+/)[0]!.replace(/[^A-Za-z]/g, '').toUpperCase() || 'GUEST';
    pushUnique({
      tag: gTag,
      speaker: 'larry',
      name: ep.parodyCeleb.name,
      role: ep.parodyCeleb.title,
      voice: ep.parodyCeleb.voice,
      evaHelmet: false,
      capcomQuindar: false,
    });
  } else if (includeSpecialGuest && ep.relayGuest) {
    const gTag = ep.relayGuest.name.split(/\s+/)[0]!.replace(/[^A-Za-z]/g, '').toUpperCase() || 'RELAY';
    pushUnique({
      tag: gTag,
      speaker: 'larry',
      name: ep.relayGuest.name,
      role: ep.relayGuest.role,
      voice: ep.relayGuest.voice,
      evaHelmet: false,
      capcomQuindar: false,
    });
  }

  if (includeLarry) {
    pushUnique({
      tag: 'LARRY',
      speaker: 'larry',
      name: 'Larry (Atlanta CAPCOM)',
      role: STATION_CAST.larry.role,
      voice: larryVoice,
      evaHelmet: false,
      capcomQuindar: true,
    });
  }

  // Safety guarantee: if Fred is disabled or tag dedup shrunk below 2, ensure at least 1 other speaker
  if (slots.length < 2) {
    const fallbackKey = rankedKeys.find((k) => !usedTags.has(k.toUpperCase())) || 'stuart';
    const fb = STATION_CAST[fallbackKey];
    pushUnique({
      tag: fb.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: 'host1',
      name: fb.name,
      role: fb.role,
      voice: fb.voice,
      evaHelmet: false,
      capcomQuindar: false,
    });
  }

  const humanHostNames = pickedHumanKeys.map((k) => STATION_CAST[k].name);
  return {
    slots,
    humanHostNames,
    includesLarry: slots.some((s) => s.tag === 'LARRY'),
    otherCount: Math.max(1, slots.length - (includeFred ? 1 : 0)),
  };
}

export async function buildNixStationSegment(
  seq: number,
  scheduler: NixStationScheduler,
  deps: NixStationDeps,
  opts: { outDir?: string; forceEpisodeNum?: number; idPrefix?: string } = {},
): Promise<SegmentMeta> {
  await scheduler.load();
  const liveCities = deps.getLiveListenerCities ? deps.getLiveListenerCities() : [];
  const now = new Date();
  let ep: StationEpisodeSpec;
  let clock: OrbitalClockContext;
  if (opts.forceEpisodeNum) {
    const found = STATION_EPISODES.find((e) => e.epNum === opts.forceEpisodeNum);
    if (!found) throw new Error(`Unknown Station NIX-1 episode #${opts.forceEpisodeNum}`);
    ep = found;
    clock = getOrbitalClockContext(now, liveCities);
  } else {
    const picked = scheduler.peekNextEpisode(now, liveCities);
    ep = picked.episode;
    clock = picked.clock;
  }

  const mod = MODULE_BY_ID.get(ep.moduleId) || STATION_MODULES[0]!;
  const arc = ARC_BY_ID.get(ep.arcId) || STATION_ARCS[0]!;
  const premiere: PremiereEpisodeScript | undefined = STATION_PREMIERE_SCRIPTS[ep.epNum];

  const seqPrefix = opts.idPrefix || String(seq).padStart(6, '0');
  const id = `${seqPrefix}-station-${ep.id}-${Date.now()}`;
  const outDir = opts.outDir || deps.queueDir;
  await mkdir(outDir, { recursive: true });
  const workDir = join(deps.tmpDir, id);
  await mkdir(workDir, { recursive: true });

  const renderPlan: Array<
    | { kind: 'orbitalSfx'; sfx: OrbitalSfxKind }
    | { kind: 'studioSfx'; sfx: SfxKind }
    | { kind: 'musicDrop'; durationSec: number }
    | { kind: 'turn'; turn: ParsedTurn }
  > = [];

  let title = ep.title;
  let subtitle = `Station NIX-1 (${ep.code}) · ${mod.name} · 254 mi Up`;
  const defaultStationUrl = 'https://radio.nixfred.com/space';
  const defaultStationLabel = `Station NIX-1 · ${ep.code}`;
  let sourceUrl = defaultStationUrl;
  let sourceLabel = defaultStationLabel;
  const orbitLighting = clock.isEclipse
    ? `passing through Earth shadow eclipse with glowing city lights glittering on the dark curved horizon 254 miles below over ${clock.sector.region} and vivid starfield`
    : `bathed in crisp orbital sunrise light over the bright curved blue atmosphere of Earth 254 miles below above ${clock.sector.region}`;
  let artPrompt = `Future-ghetto 1998 Low Earth Orbit space station ${mod.name} (${mod.vibe}), ${orbitLighting}, weathered riveted hull and exposed cable bundles, glowing emerald-mint and warm amber zero-G broadcast console, zero people`;
  let usedHosts: HostInfo[] = [];
  let includeFred = true;
  let humanHostsUsed: string[] = [];

  if (premiere) {
    // HAND-WRITTEN VERBATIM PREMIERE SCRIPT BY LARRY:PRIME (NX-001 through NX-010)!
    title = premiere.title;
    subtitle = premiere.subtitle;
    sourceLabel = premiere.sourceLabel;
    artPrompt = premiere.artPrompt;
    const seenHosts = new Set<string>();
    for (const item of premiere.items) {
      if (item.kind === 'orbitalSfx') {
        renderPlan.push({ kind: 'orbitalSfx', sfx: item.sfx });
      } else if (item.kind === 'studioSfx') {
        renderPlan.push({ kind: 'studioSfx', sfx: item.sfx });
      } else if (item.kind === 'musicDrop') {
        renderPlan.push({ kind: 'musicDrop', durationSec: item.durationSec });
      } else if (item.kind === 'turn') {
        const info = STATION_CAST[item.host as StationHostKey];
        const safeText = isFredVoice(info.voice)
          ? sanitizeFredSpokenLine(cleanDisplay(item.text))
          : cleanDisplay(item.text);
        if (!seenHosts.has(info.name)) {
          seenHosts.add(info.name);
          usedHosts.push(info);
        }
        renderPlan.push({
          kind: 'turn',
          turn: {
            speaker: info.slot,
            name: info.name,
            voice: info.voice,
            text: safeText,
            evaHelmet: item.evaHelmet,
            capcomQuindar: item.capcomQuindar,
          },
        });
      }
    }
    includeFred = usedHosts.some((h) => isFredVoice(h.voice));
    console.log(`[nix-station] Building HAND-WRITTEN PREMIERE ${ep.code} (${renderPlan.length} cues): ${title}`);
  } else {
    // EPISODES NX-011 .. NX-500: Dynamic orbital show with Fred in EVERY segment + 1 to 3 rotating hosts + frequent Larry!
    if (deps.fredCrewScheduler) {
      await deps.fredCrewScheduler.load();
      includeFred = deps.fredCrewScheduler.isCrewDropDue();
    } else {
      includeFred = isFredVoiceEnabled();
    }
    const stNow = scheduler.getState();
    const castPick = selectStationSegmentCast({
      ep,
      rotationIndex: stNow.totalProduced,
      recentHumanHosts: stNow.recentHumanHosts || [],
      larryVoice: deps.larryVoice,
      hostVoices: deps.hostVoices,
      includeFred,
    });
    const slots = castPick.slots;
    humanHostsUsed = castPick.humanHostNames;
    const slot1 = slots[0]!;
    const slot2 = slots[1] || slots[0]!;

    usedHosts = slots.map((s) => ({ slot: s.speaker, name: s.name, role: s.role, voice: s.voice }));
    subtitle = `Station NIX-1 (${ep.code}) · ${mod.name} · ${slots.map((s) => s.name.replace(/\s*\([^)]*\)/, '')).join(', ')}`;
    const newsBrief = deps.fetchOmarchyNewsBrief ? await deps.fetchOmarchyNewsBrief().catch(() => null) : null;
    const newsBriefDomain = newsBrief?.sourceUrl ? formatSourceLabelForUrl(newsBrief.sourceUrl, newsBrief.sourceLabel) : '';

    const recentCb = stNow.recentCallbacks
      .slice(-3)
      .map((c) => `- Earlier (${c.code} in ${c.moduleName}): ${c.title}`)
      .join('\n');

    const turnRange = slots.length >= 4 ? '15 to 17' : slots.length === 3 ? '13 to 15' : '11 to 13';
    const larryGrievance = pickLarryCapcomGrievance(ep.epNum, stNow.orbitCycle);

    const system = `You are writing an awesome, laugh-out-loud, technically grounded live radio broadcast for NIX/FM Season 2: "STATION NIX-1 — FUTURE GHETTO IN LOW EARTH ORBIT" (NixFM.com)!

CANONICAL TRUTH (NEVER CONTRADICT):
- Fred Nix won a beat-up 1998 6-module space station at GSA Government Surplus Auction Lot #407 for $14,200 + shipping ("zero latency to Starlink, free -270C cooling for hex, zero HOA").
- ALL 8 human hosts (Stuart, Marcus, Devon, Claire, Maya, Vera, Anna, Nora) AND Fred Nix are IN ORBIT right now 254 miles up at 17,500 mph aboard future-ghetto Station NIX-1!
- ONLY SALTY LARRY got stuck alone in Atlanta Mission Control (CAPCOM) running the ground relay after missing launch hatch-lock. The broadcast audio mixer AUTOMATICALLY inserts the real 2-second NASA Quindar radio delay and beep before every LARRY turn, so NEVER write "(two second delay)", "(2s delay)", "(beep)", or "(pause)" in the dialogue!
- FRESH LARRY CAPCOM ANGLE FOR THIS EPISODE ONLY: Tonight Larry is salty about ${larryGrievance}. NEVER reuse the stale "47 browser tabs" / "47 terminal tabs" / "coffee manifest" / "docking clamps" clichés! Keep Larry's Atlanta ground-control complaints fresh, witty, and varied!
- NEVER mention the old SS Omarchy cruise ship! NEVER say "broadcasting from Atlanta studio"! ALWAYS use NixFM.com as the station URL (never radio.nixfred.com)!
- FUTURE-GHETTO AESTHETIC: ${mod.name} (${mod.vibe}). Featured prop: ${ep.futureGhettoProp}.
- LIVE ORBITAL CLOCK: ${clock.phaseLabel} | Sector: ${clock.sector.region} (${clock.sector.relay}) | ${clock.liveCityShoutout}.
- ACTIVE ARC (${ep.arcTitle}, Ch. ${ep.arcChapter}/50): ${arc.summary}
- MANDATORY GIMMICK: ${ep.gimmickCue}
${includeFred ? `\n${STATION_FRED_PERSONA_BLOCK}` : ''}
${newsBrief ? `\nLIVE TECH / OMARCHY STORY TO WEAVE IN (MAKE SURE THE CREW DISCUSSES THIS FOR 1-2 TURNS AND TELLS LISTENERS TO CLICK THE ARTWORK ON SCREEN TO OPEN ${newsBriefDomain || newsBrief.sourceLabel}):\n- Story: "${newsBrief.title}" (${newsBriefDomain || newsBrief.sourceLabel})\n- Clickable URL: ${newsBrief.sourceUrl}\n${newsBrief.facts.slice(0, 3).map((f) => `  * ${f}`).join('\n')}` : ''}
${recentCb ? `\nRECENT STATION CALLBACKS:\n${recentCb}` : ''}

CAST ON MIC (${slots.length} VOICES — EVERY SINGLE PERSON BELOW MUST SPEAK AT LEAST 2 TO 3 TIMES! ONLY THESE TAGS ALLOWED):
${slots.map((s) => `- ${s.tag}: ${s.name} (${s.role})${s.evaHelmet ? ' [OUTSIDE THE HULL IN AN EVA SUIT — audio mixer applies helmet EQ automatically]' : ''}${s.capcomQuindar ? ' [ATLANTA MISSION CONTROL CAPCOM — audio mixer adds the real 2s radio delay + Quindar beep automatically; NEVER write "(two second delay)" or "(beep)" in dialogue!]' : ''}`).join('\n')}

FORMAT RULES:
- Open Turn 1 naturally with "On the air from Orbit aboard Station NIX One..." naming the current flyover region (${clock.sector.region}) and ${mod.name}.
- Write ${turnRange} punchy spoken turns (18 to 44 words per turn, zero stage directions in parentheses/asterisks, zero em-dashes, zero markdown).
- Give EVERY speaker on mic multiple strong turns and natural cross-talk!
- Start every turn ONLY with one of: ${slots.map((s) => `${s.tag}:`).join(', ')}.
- NEVER include [MUSIC_DROP] or mid-segment music breaks; Official Omarchy Radio music bumpers air cleanly between segments.
- Weave in the practical engineering takeaway: "${ep.teachingTakeaway}".
- Close tossing cleanly back to NixFM.com!`;

    const user = `EPISODE ${ep.code}: ${ep.title}
MODULE: ${mod.name}
PREMISE: ${ep.premise}
HOOK: ${ep.openingHook}
Write the complete spoken script now!`;

    const raw = await deps.ollamaChat(system, user, 1900, { temperature: 0.78 });
    const parsed = parseStationScript(raw, slots);
    if (isOrbitalSfx(String(ep.gimmickSfx))) {
      renderPlan.push({ kind: 'orbitalSfx', sfx: ep.gimmickSfx as OrbitalSfxKind });
    }
    const presentNames = slots.map((s) => s.name);
    const partnerFor = (name: string) => slots.find((s) => s.name !== name)?.name || slots[0]!.name;
    for (const p of parsed) {
      if (p.kind === 'musicDrop') {
        // Music bumpers play strictly between segments (never spliced mid-conversation)
        continue;
      } else {
        const guardedText = guardCruiseSpeakerIdentity(
          p.turn.text,
          p.turn.name,
          partnerFor(p.turn.name),
          '',
          presentNames,
        );
        const cleanText = isFredVoice(p.turn.voice)
          ? sanitizeFredSpokenLine(cleanDisplay(guardedText))
          : cleanDisplay(guardedText);
        renderPlan.push({ kind: 'turn', turn: { ...p.turn, text: cleanText } });
      }
    }
    if (renderPlan.filter((x) => x.kind === 'turn').length < 4) {
      // Safe deterministic fallback if LLM output was malformed
      renderPlan.push({
        kind: 'turn',
        turn: {
          speaker: slot1.speaker,
          name: slot1.name,
          voice: slot1.voice,
          text: `On the air from Orbit aboard Station NIX One with NIX FM at NixFM.com! We are streaking two hundred fifty four miles above ${clock.sector.region} right inside ${mod.name}, dodging the ${ep.futureGhettoProp} while keeping local AI running at zero cloud spend.`,
        },
      });
      renderPlan.push({
        kind: 'turn',
        turn: {
          speaker: slot2.speaker,
          name: slot2.name,
          voice: slot2.voice,
          text: `And remember the engineering takeaway for this orbit: ${ep.teachingTakeaway}. Stay tuned right here at NixFM.com for nonstop future-ghetto orbital radio!`,
        },
      });
    }
    const spokenTurns = renderPlan
      .filter((x): x is { kind: 'turn'; turn: ParsedTurn } => x.kind === 'turn')
      .map((x) => ({ text: x.turn.text }));
    const resolvedArtLink = resolveArtworkSourceFromScript({
      baseSourceUrl: defaultStationUrl,
      baseSourceLabel: defaultStationLabel,
      lines: spokenTurns,
      newsBrief,
      defaultUrl: defaultStationUrl,
      defaultLabel: defaultStationLabel,
    });
    sourceUrl = await verifyStorySourceUrl(resolvedArtLink.sourceUrl, defaultStationUrl);
    sourceLabel = sourceUrl === resolvedArtLink.sourceUrl ? resolvedArtLink.sourceLabel : defaultStationLabel;
    console.log(
      `[nix-station] Building ${ep.code} [${includeFred ? '+FRED + ' : ''}${castPick.otherCount} other(s): ${slots.filter((s) => s.tag !== 'FRED').map((s) => s.name).join(', ')}] (${ep.format} | ${mod.id} | over ${clock.sector.region} | artLink=${sourceUrl} [${resolvedArtLink.reason}]): ${ep.title}`,
    );
  }

  try {
    // 1. Pre-render hex-tts voices in ONE fast GPU batch (~0.6x RTF on ai CT 300)
    const batchItems: Array<{ planIdx: number; voice: string; text: string; outWav: string }> = [];
    for (let i = 0; i < renderPlan.length; i++) {
      const it = renderPlan[i]!;
      if (it.kind === 'turn' && isHexTtsEnabled() && isHexTtsVoice(it.turn.voice)) {
        batchItems.push({
          planIdx: i,
          voice: it.turn.voice,
          text: it.turn.text,
          outWav: join(workDir, `turn-${String(i).padStart(2, '0')}-raw.wav`),
        });
      }
    }
    const batchDurMap = batchItems.length >= 2
      ? await synthesizeHexTtsBatch(
          batchItems.map((b) => ({ text: b.text, voice: b.voice, outWav: b.outWav })),
          { probeDuration: deps.probeDuration },
        )
      : new Map<number, number>();
    const preRendered = new Map<number, { wav: string; dur: number }>();
    for (const [bIdx, dur] of batchDurMap) {
      const bi = batchItems[bIdx];
      if (bi) preRendered.set(bi.planIdx, { wav: bi.outWav, dur });
    }

    // 2. Render bespoke local GPU orbital artwork in parallel while FFmpeg stitches turns
    const artPromise = deps.artEngine
      .generateSegmentArt(
        {
          segmentId: id,
          title,
          subtitle,
          topicSummary: artPrompt,
          sourceUrl,
          kind: 'station',
        },
        deps.ollamaChat,
      )
      .catch(() => null);

    // 3. Build 0.34s studio breath gap, real 1.60s CAPCOM orbital radio delay gap, + Quindar beeps cache
    // (0.34s breath + 1.60s radio propagation delay + ~0.25s Quindar beep = authentic ~2.0s Atlanta CAPCOM lag!)
    const TURN_GAP_SEC = 0.34;
    const CAPCOM_DELAY_SEC = 1.60;
    const gapWav = join(workDir, 'gap.wav');
    const gapRes = await deps.runCmd([
      'ffmpeg', '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-t', String(TURN_GAP_SEC),
      '-c:a', 'pcm_s16le',
      gapWav,
    ]);
    const hasGapWav = gapRes.code === 0;

    const capcomDelayWav = join(workDir, 'capcom-delay.wav');
    const capcomDelayRes = await deps.runCmd([
      'ffmpeg', '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.0018:r=44100',
      '-t', String(CAPCOM_DELAY_SEC),
      '-af', 'highpass=f=320,lowpass=f=2400,afade=t=in:st=0:d=0.12,afade=t=out:st=1.45:d=0.15,aformat=sample_fmts=s16:channel_layouts=stereo',
      capcomDelayWav,
    ]);
    const hasCapcomDelayWav = capcomDelayRes.code === 0;

    const quindarIntroWav = join(workDir, 'quindar-intro.wav');
    const quindarOutroWav = join(workDir, 'quindar-outro.wav');
    const qIntroDur = await renderOrbitalSfxWav('QUINDAR_INTRO', quindarIntroWav, deps.runCmd);
    const qOutroDur = await renderOrbitalSfxWav('QUINDAR_OUTRO', quindarOutroWav, deps.runCmd);

    const wavPieces: string[] = [];
    const timeline: TranscriptLine[] = [];
    let cursorSec = 0;

    for (let i = 0; i < renderPlan.length; i++) {
      const it = renderPlan[i]!;
      if (it.kind === 'orbitalSfx') {
        const sfxWav = join(workDir, `osfx-${String(i).padStart(2, '0')}.wav`);
        const d = await renderOrbitalSfxWav(it.sfx, sfxWav, deps.runCmd);
        if (d > 0.05) {
          wavPieces.push(sfxWav);
          cursorSec += d;
        }
      } else if (it.kind === 'studioSfx') {
        const rawSfx = join(workDir, `ssfx-raw-${i}.wav`);
        const normSfx = join(workDir, `ssfx-${i}.wav`);
        const d = await renderSfxWav(it.sfx, rawSfx).catch(() => 0);
        if (d > 0.05) {
          const r = await deps.runCmd([
            'ffmpeg', '-y', '-v', 'error', '-i', rawSfx,
            '-af', 'pan=stereo|c0=0.55*c0|c1=0.55*c0,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
            normSfx,
          ]);
          if (r.code === 0) {
            wavPieces.push(normSfx);
            cursorSec += d;
          }
        }
      } else if (it.kind === 'musicDrop') {
        // Mid-segment music splicing disabled: Official Omarchy Radio bumpers play between talk segments.
        continue;
      } else if (it.kind === 'turn') {
        const pre = preRendered.get(i);
        const rawWav = pre ? pre.wav : join(workDir, `turn-${String(i).padStart(2, '0')}-raw.wav`);
        const normWav = join(workDir, `turn-${String(i).padStart(2, '0')}-norm.wav`);
        const dur = pre ? pre.dur : await deps.synthesizeTurn(it.turn.text, it.turn.voice, rawWav);
        if (!(dur > 0.1)) continue;

        const pan =
          it.turn.speaker === 'host1'
            ? 'pan=stereo|c0=0.54*c0|c1=0.46*c0'
            : it.turn.speaker === 'host2'
              ? 'pan=stereo|c0=0.46*c0|c1=0.54*c0'
              : 'pan=stereo|c0=0.50*c0|c1=0.50*c0';
        const baseEq = it.turn.evaHelmet
          ? `${EVA_HELMET_AF},${pan}`
          : getHostBoothEqFilter(it.turn.voice, pan);
        const turnTargetLufs = it.turn.evaHelmet || it.turn.capcomQuindar ? -16.0 : -16.5;
        const nr = await deps.runCmd([
          'ffmpeg', '-y', '-v', 'error', '-i', rawWav,
          '-af', `${baseEq},loudnorm=I=${turnTargetLufs}:TP=-1.8:LRA=6,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo`,
          normWav,
        ]);
        let finalTurn = nr.code === 0 ? normWav : '';
        if (!finalTurn) {
          const fb = await deps.runCmd([
            'ffmpeg', '-y', '-v', 'error', '-i', rawWav,
            '-af', 'aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
            normWav,
          ]);
          if (fb.code === 0) finalTurn = normWav;
        }
        if (!finalTurn) continue;

        if (wavPieces.length > 0 && hasGapWav) {
          wavPieces.push(gapWav);
          cursorSec += TURN_GAP_SEC;
        }
        if (it.turn.capcomQuindar && wavPieces.length > 0 && hasCapcomDelayWav) {
          wavPieces.push(capcomDelayWav);
          cursorSec += CAPCOM_DELAY_SEC;
        }
        if (it.turn.capcomQuindar && qIntroDur > 0.05) {
          wavPieces.push(quindarIntroWav);
          cursorSec += qIntroDur;
        }
        const probedFinalDur = await deps.probeDuration(finalTurn);
        const turnDur = probedFinalDur > 0.1 ? probedFinalDur : dur;
        wavPieces.push(finalTurn);
        timeline.push({
          speaker: it.turn.speaker,
          name: it.turn.name,
          text: it.turn.text,
          startSec: Number(cursorSec.toFixed(2)),
          endSec: Number((cursorSec + turnDur).toFixed(2)),
        });
        cursorSec += turnDur;
        if (it.turn.capcomQuindar && qOutroDur > 0.05) {
          wavPieces.push(quindarOutroWav);
          cursorSec += qOutroDur;
        }
      }
    }

    if (wavPieces.length === 0) {
      throw new Error(`No audio pieces rendered for Station NIX-1 ${ep.code}`);
    }

    const concatList = join(workDir, 'concat.txt');
    await writeFile(concatList, wavPieces.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const outMp3 = join(outDir, `${id}.mp3`);
    const stagedMp3 = join(workDir, `${id}.mp3`);
    const enc = await deps.runCmd([
      'ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concatList,
      '-af', 'loudnorm=I=-16.0:TP=-1.5:LRA=11,apad=pad_dur=0.95',
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
      stagedMp3,
    ]);
    if (enc.code !== 0) {
      throw new Error(`Station NIX-1 ffmpeg master failed for ${ep.code}: ${enc.stderr.slice(-240)}`);
    }
    const finalDur = await deps.probeDuration(stagedMp3);
    if (!(finalDur > 2)) throw new Error(`Station NIX-1 ${ep.code} unreadable duration ${finalDur}`);

    const artRes = await artPromise;
    const meta: SegmentMeta = {
      id,
      seq,
      type: 'talk',
      title,
      subtitle,
      sourceUrl,
      sourceLabel,
      hosts: usedHosts,
      lines: timeline,
      durationSec: Number(finalDur.toFixed(1)),
      createdAt: new Date().toISOString(),
      ...(artRes?.artUrl ? { artUrl: artRes.artUrl } : {}),
    };

    const metaStaged = join(workDir, `${id}.json`);
    await writeFile(metaStaged, JSON.stringify(meta, null, 2));
    await rename(stagedMp3, outMp3);
    await rename(metaStaged, join(outDir, `${id}.json`));

    // Automatically bookmark the first 10 Season 2 premiere episodes to Broadcast Library (/library)!
    let savedLib = false;
    if (ep.saveToLibrary && deps.autoSaveToLibrary) {
      savedLib = await deps.autoSaveToLibrary(id).catch(() => false);
      if (savedLib) {
        console.log(`[nix-station] Auto-saved ${ep.code} (${id}) to Broadcast Library (/library)!`);
      }
    }

    await scheduler.recordCompleted(ep.id, savedLib, humanHostsUsed);
    if (deps.fredCrewScheduler) {
      if (includeFred) {
        await deps.fredCrewScheduler.recordAppearance('station', `${ep.code}: ${title}`);
      } else {
        await deps.fredCrewScheduler.recordOtherSegment();
      }
    }

    console.log(`[nix-station] READY ${ep.code} (${finalDur.toFixed(1)}s, lib=${savedLib}) -> ${outMp3}`);
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
