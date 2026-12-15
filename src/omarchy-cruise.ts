// NIX/FM At Sea: THE OMARCHY WORLD CRUISE 2.0 (SS Omarchy)
// 14-port round-the-world floating Linux, Local-AI & Omarchy festival across 200 distinct
// hand-authored scripts/setups (data/omarchy-cruise-200.json):
//   - 5 Big Multi-Episode Story Arcs with ongoing callbacks across all 200 episodes
//   - 12 Hilarious Parody Tech Celebrities based on real AI & Omarchy figures
//   - Wild Live Gimmicks: Hot-Mic Caught Talking Shit About Fred, Drunk Ship-Goers Crashing
//     the Live Mic, Furious Larry Hijacks from Atlanta, Captain PA Interrupts, Dotfile Roasts
//   - Exact Geographic IANA Timezone Math + Real Live Open-Meteo Weather at all 14 world ports
//   - 20 Dedicated Kokoro International Accent Voices + Real Omarchy Radio Music Drops
//   - Zero repeats across all 200 scripts before Voyage #2!

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import cruiseCatalogJson from '../data/omarchy-cruise-200.json' with { type: 'json' };
import { cleanDisplay } from './pronunciation.ts';
import type { FactCheckLlmFn } from './fact-check.ts';
import {
  FRED_CREW_HOST_INFO,
  FRED_CREW_PERSONA_BLOCK,
  isFredVoice,
  sanitizeFredSpokenLine,
  type FredCrewScheduler,
} from './fred-voice.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import type { SegmentMeta, TranscriptLine } from './producer.ts';
import { getHostBoothEqFilter } from './studio-mix.ts';
import { formatBeatSheetForPrompt, planSegmentBeatSheet } from './writers-room.ts';

export type CruiseFormatId =
  | 'port-interview'
  | 'ship-workshop'
  | 'deck-party'
  | 'overserved-night'
  | 'roast-larry'
  | 'beginner-vs-expert';

export type CruiseTimeSlot = 'morning' | 'afternoon' | 'sunset' | 'late-night' | 'anytime';

export interface CruisePort {
  id: string;
  order: number;
  city: string;
  country: string;
  region: string;
  utcOffsetHours: number;
  ianaTz: string;
  lat: number;
  lon: number;
  visualScene: string;
  accentVoiceM: string;
  accentVoiceF: string;
  accentLabel: string;
  landmark: string;
  localDrink: string;
  localFood: string;
  vibe: string;
  ambientSound: string;
}

export interface CruiseStoryArc {
  id: string;
  num: number;
  title: string;
  summary: string;
  milestones: string[];
}

export interface CruiseParodyCeleb {
  id: string;
  name: string;
  basedOn: string;
  accentVoice: string;
  persona?: string;
  catchphrase: string;
}

export interface CruiseEpisodeSpec {
  id: string;
  epNum: number;
  code: string;
  format: CruiseFormatId;
  portId: string;
  timeSlot: CruiseTimeSlot;
  title: string;
  deckLocation: string;
  hosts: string[];
  guestName: string | null;
  guestRole: string | null;
  guestAccentVoice: string | null;
  guestSkillLevel: 'beginner' | 'expert' | 'both' | 'dj' | 'none';
  overServedHosts: string[];
  drinkOrVibe: string;
  playsOmarchyMusic: boolean;
  includesLarryStarlink: boolean;
  premise: string;
  openingHook: string;
  keyBeats: [string, string, string];
  larryRoastLine: string;
  teachingTakeaway: string;
  artScenePrompt: string;
  storyArcId: string;
  storyArcTitle: string;
  storyArcChapter: number;
  storyArcMilestone: string;
  callbackRef: string;
  gimmickType: string;
  gimmickCue: string;
  parodyCeleb: CruiseParodyCeleb | null;
  drunkCrasher: { name: string; vibe: string } | null;
  angryLarryLevel: 'furious' | 'salty' | 'petty';
}

export interface CruiseCatalog {
  version: number;
  showName: string;
  premiseBible: {
    logline: string;
    shipName: string;
    homeBase: string;
    cruiseCast: string[];
    stuckAtHomeCast: string[];
    timeOfDayRules: string[];
  };
  ports: CruisePort[];
  storyArcs: CruiseStoryArc[];
  parodyCelebs: CruiseParodyCeleb[];
  episodes: CruiseEpisodeSpec[];
}

export const OMARCHY_CRUISE_CATALOG: CruiseCatalog = cruiseCatalogJson as unknown as CruiseCatalog;
export const CRUISE_PORTS: CruisePort[] = OMARCHY_CRUISE_CATALOG.ports;
export const CRUISE_STORY_ARCS: CruiseStoryArc[] = OMARCHY_CRUISE_CATALOG.storyArcs || [];
export const CRUISE_PARODY_CELEBS: CruiseParodyCeleb[] = OMARCHY_CRUISE_CATALOG.parodyCelebs || [];
export const CRUISE_EPISODES: CruiseEpisodeSpec[] = OMARCHY_CRUISE_CATALOG.episodes;

const PORT_BY_ID = new Map<string, CruisePort>(CRUISE_PORTS.map((p) => [p.id, p]));
const EP_BY_ID = new Map<string, CruiseEpisodeSpec>(CRUISE_EPISODES.map((e) => [e.id, e]));
const ARC_BY_ID = new Map<string, CruiseStoryArc>(CRUISE_STORY_ARCS.map((a) => [a.id, a]));

export interface CruiseClockContext {
  etHour: number;
  etLabel: string;
  etSlot: CruiseTimeSlot;
  portLocalHour: number;
  portLocalSlot: CruiseTimeSlot;
  portLocalLabel: string;
  portTzAbbr: string;
  isLateNight: boolean;
  isPortLateNight: boolean;
}

export interface LivePortWeather {
  tempF: number;
  tempC: number;
  feelsLikeF: number;
  windKnots: number;
  condition: string;
  isDay: boolean;
  source: 'open-meteo' | 'fallback';
  fetchedAt: string;
  spokenSummary: string;
}

const WEATHER_CACHE = new Map<string, { weather: LivePortWeather; expiresAt: number }>();
const WEATHER_TTL_MS = 20 * 60_000;

export function decodeWmoWeatherCode(code: number, isDay: boolean): string {
  if (code === 0) return isDay ? 'clear sunny skies' : 'clear starlit skies';
  if (code === 1) return isDay ? 'mostly sunny skies' : 'mostly clear night skies';
  if (code === 2) return 'partly cloudy skies';
  if (code === 3) return 'overcast marine clouds';
  if (code === 45 || code === 48) return 'coastal sea mist';
  if (code >= 51 && code <= 57) return 'light ocean drizzle';
  if (code >= 61 && code <= 65) return 'warm passing rain showers';
  if (code >= 71 && code <= 77) return 'crisp northern snow flurries';
  if (code >= 80 && code <= 82) return 'scattered tropical rain squalls';
  if (code >= 95) return 'dramatic offshore lightning and thunder';
  return 'fresh ocean air';
}

/**
 * Fetch REAL live geographic weather for any of the 14 SS Omarchy world ports
 * via zero-key Open-Meteo API, cached 20 minutes per port with clean offline fallback.
 */
export async function fetchLivePortWeather(port: CruisePort, nowMs = Date.now()): Promise<LivePortWeather> {
  const cached = WEATHER_CACHE.get(port.id);
  if (cached && cached.expiresAt > nowMs) return cached.weather;

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${port.lat}&longitude=${port.lon}` +
      `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day` +
      `&temperature_unit=fahrenheit&wind_speed_unit=kn&timezone=${encodeURIComponent(port.ianaTz)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (res.ok) {
      const json = (await res.json()) as {
        current?: {
          temperature_2m?: number;
          apparent_temperature?: number;
          weather_code?: number;
          wind_speed_10m?: number;
          is_day?: number;
        };
      };
      const cur = json?.current;
      if (cur && typeof cur.temperature_2m === 'number') {
        const tempF = Math.round(cur.temperature_2m);
        const tempC = Math.round(((cur.temperature_2m - 32) * 5) / 9);
        const feelsLikeF = Math.round(typeof cur.apparent_temperature === 'number' ? cur.apparent_temperature : tempF);
        const windKnots = Math.round(typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : 8);
        const isDay = cur.is_day !== 0;
        const condition = decodeWmoWeatherCode(Number(cur.weather_code ?? 0), isDay);
        const weather: LivePortWeather = {
          tempF,
          tempC,
          feelsLikeF,
          windKnots,
          condition,
          isDay,
          source: 'open-meteo',
          fetchedAt: new Date(nowMs).toISOString(),
          spokenSummary: `${tempF} degrees Fahrenheit (${tempC} Celsius) with ${condition} and a ${windKnots}-knot sea breeze in ${port.city}`,
        };
        WEATHER_CACHE.set(port.id, { weather, expiresAt: nowMs + WEATHER_TTL_MS });
        return weather;
      }
    }
  } catch {}

  const fallbackTempF = port.id === 'reykjavik' ? 37 : port.id === 'lisbon' || port.id === 'barcelona' || port.id === 'amalfi' ? 61 : 77;
  const fallbackTempC = Math.round(((fallbackTempF - 32) * 5) / 9);
  const fallback: LivePortWeather = {
    tempF: fallbackTempF,
    tempC: fallbackTempC,
    feelsLikeF: fallbackTempF,
    windKnots: 9,
    condition: 'fresh ocean breeze',
    isDay: true,
    source: 'fallback',
    fetchedAt: new Date(nowMs).toISOString(),
    spokenSummary: `${fallbackTempF} degrees Fahrenheit (${fallbackTempC} Celsius) with a fresh 9-knot sea breeze in ${port.city}`,
  };
  WEATHER_CACHE.set(port.id, { weather: fallback, expiresAt: nowMs + 180_000 });
  return fallback;
}

export function getCruiseTimeSlotForHour(hour24: number): CruiseTimeSlot {
  const h = ((Math.floor(hour24) % 24) + 24) % 24;
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'sunset';
  return 'late-night';
}

function formatZonedClock(now: Date, timeZone: string): {
  hour24: number;
  weekday: string;
  label12: string;
  tzAbbr: string;
} {
  // Round to nearest minute so spoken broadcast clocks stay within ±30s instead of truncating up to -59s.
  const rounded = new Date(Math.round(now.getTime() / 60_000) * 60_000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).formatToParts(rounded);
  const h24Parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(rounded);
  const rawH = Number(h24Parts.find((p) => p.type === 'hour')?.value || '12');
  const hour24 = rawH === 24 ? 0 : rawH;
  const weekday = parts.find((p) => p.type === 'weekday')?.value || 'Today';
  const hr = parts.find((p) => p.type === 'hour')?.value || '12';
  const mn = parts.find((p) => p.type === 'minute')?.value || '00';
  const dp = parts.find((p) => p.type === 'dayPeriod')?.value || 'PM';
  const tzAbbr = parts.find((p) => p.type === 'timeZoneName')?.value || '';
  return {
    hour24,
    weekday,
    label12: `${weekday} ${hr}:${mn} ${dp}`,
    tzAbbr,
  };
}

const SPOKEN_TZ_BY_IANA: Record<string, { standard: string; daylight?: string }> = {
  'America/New_York': { standard: 'Eastern Standard Time', daylight: 'Eastern Daylight Time' },
  'America/Nassau': { standard: 'Eastern Standard Time', daylight: 'Eastern Daylight Time' },
  'America/Cancun': { standard: 'Eastern Standard Time' },
  'America/Bogota': { standard: 'Colombia Time' },
  'America/Sao_Paulo': { standard: 'Brasilia Time' },
  'Africa/Johannesburg': { standard: 'South Africa Time' },
  'Europe/Lisbon': { standard: 'Western European Time', daylight: 'Western European Summer Time' },
  'Europe/Madrid': { standard: 'Central European Time', daylight: 'Central European Summer Time' },
  'Europe/Rome': { standard: 'Central European Time', daylight: 'Central European Summer Time' },
  'Europe/Athens': { standard: 'Eastern European Time', daylight: 'Eastern European Summer Time' },
  'Atlantic/Reykjavik': { standard: 'Greenwich Mean Time' },
  'Asia/Singapore': { standard: 'Singapore Standard Time' },
  'Asia/Tokyo': { standard: 'Japan Standard Time' },
  'Australia/Sydney': { standard: 'Australian Eastern Standard Time', daylight: 'Australian Eastern Daylight Time' },
};

export function formatSpokenPortTimeZone(ianaTz: string, rawTzAbbr: string): string {
  const abbr = String(rawTzAbbr || '').trim();
  const mapped = SPOKEN_TZ_BY_IANA[ianaTz];
  if (mapped) {
    if (mapped.daylight) {
      const isDst =
        /(?:DT|ST\b)/.test(abbr) && !/(?:EST|CST|MST|PST|AEST|JST|SGT|SAST|WET|CET|EET)\b/.test(abbr)
        || (ianaTz === 'Australia/Sydney' && /GMT\+11|AEDT/i.test(abbr))
        || (ianaTz === 'Europe/Lisbon' && /GMT\+1|WEST|BST/i.test(abbr))
        || ((ianaTz === 'Europe/Madrid' || ianaTz === 'Europe/Rome') && /GMT\+2|CEST/i.test(abbr))
        || (ianaTz === 'Europe/Athens' && /GMT\+3|EEST/i.test(abbr))
        || ((ianaTz === 'America/New_York' || ianaTz === 'America/Nassau') && /EDT|GMT-4/i.test(abbr));
      return isDst ? mapped.daylight : mapped.standard;
    }
    return mapped.standard;
  }
  return abbr || 'local time';
}

/**
 * Compute exact forecasted listener air time for a newly rendered broadcast segment.
 * FIFO queue physics:
 * - While this segment renders (expectedRenderSec), Liquidsoap drains already-queued audio at 1:1.
 * - If queueLeadSec >= expectedRenderSec, it airs at now + queueLeadSec.
 * - If queueLeadSec < expectedRenderSec, the queue drains first and it airs at now + expectedRenderSec.
 * - Add speakerAndIntroSec (~6s remaining Icecast/browser buffer beyond server's +4s + ~6s into Turn 1)
 *   so the clock announced on air matches the listener's real wall clock within ~1 minute!
 */
export function computeForecastAirDate(
  nowMs: number,
  queueLeadSec: number,
  expectedRenderSec = 70,
  speakerAndIntroSec = 12,
): { airDate: Date; offsetSec: number } {
  const safeQueueSec = Number.isFinite(queueLeadSec) && queueLeadSec > 0 ? queueLeadSec : 0;
  const safeRenderSec = Number.isFinite(expectedRenderSec) && expectedRenderSec > 0 ? expectedRenderSec : 0;
  const safePadSec = Number.isFinite(speakerAndIntroSec) && speakerAndIntroSec > 0 ? speakerAndIntroSec : 0;
  const offsetSec = Math.round(Math.max(safeQueueSec, safeRenderSec) + safePadSec);
  return { airDate: new Date(nowMs + offsetSec * 1000), offsetSec };
}

/**
 * Compute mathematically exact Atlanta Eastern time AND exact geographic IANA local time
 * (DST-accurate!) at any of the 14 SS Omarchy world cruise ports, using clean human broadcast
 * time zone names (never raw machine offsets like GMT+11 or GMT-5).
 */
export function getCruiseClockContext(now = new Date(), port?: CruisePort): CruiseClockContext {
  const et = formatZonedClock(now, 'America/New_York');
  const etSlot = getCruiseTimeSlotForHour(et.hour24);
  const etSpokenTz = formatSpokenPortTimeZone('America/New_York', et.tzAbbr);
  const etLabel = `${et.label12} ${etSpokenTz}`;

  const tz = port?.ianaTz || 'America/New_York';
  const loc = formatZonedClock(now, tz);
  const portLocalSlot = getCruiseTimeSlotForHour(loc.hour24);
  const spokenPortTz = formatSpokenPortTimeZone(tz, loc.tzAbbr);
  const portLocalLabel = port
    ? `${loc.label12} ${spokenPortTz} local time in ${port.city}`
    : etLabel;

  return {
    etHour: et.hour24,
    etLabel,
    etSlot,
    portLocalHour: loc.hour24,
    portLocalSlot,
    portLocalLabel,
    portTzAbbr: spokenPortTz,
    isLateNight: etSlot === 'late-night',
    isPortLateNight: portLocalSlot === 'late-night',
  };
}

interface CruiseCallbackEntry {
  code: string;
  portCity: string;
  title: string;
  arcTitle: string;
  gimmickType: string;
  airedAt: string;
}

interface CruiseSchedulerState {
  talksSinceLast: number;
  totalProduced: number;
  voyageNumber: number;
  currentPortIdx: number;
  episodesAtCurrentPort: number;
  airedIds: string[];
  lastFormat: CruiseFormatId | '';
  lastEpisodeId: string;
  recentCallbacks: CruiseCallbackEntry[];
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function isOmarchyCruiseEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.OMARCHY_CRUISE_ENABLED ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}

/**
 * When ON (default ON during the 200-episode voyage), ALL old Atlanta studio segments are retired
 * and the station runs all 200 Omarchy World Cruise episodes back-to-back continuously from the
 * SS Omarchy (mixing live Omarchy/Linux news into every episode, Fred Nix every 3rd segment,
 * and handling listener Q&A and Dev Bait strictly from aboard the ship!).
 */
export function isOmarchyCruiseAll200Mode(env: Record<string, string | undefined> = process.env): boolean {
  if (!isOmarchyCruiseEnabled(env)) return false;
  const v = String(env.OMARCHY_CRUISE_ALL_200 ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}

export class OmarchyCruiseScheduler {
  readonly everyNTalks: number;
  private readonly statePath: string;
  private state: CruiseSchedulerState = {
    talksSinceLast: 0,
    totalProduced: 0,
    voyageNumber: 1,
    currentPortIdx: 0,
    episodesAtCurrentPort: 0,
    airedIds: [],
    lastFormat: '',
    lastEpisodeId: '',
    recentCallbacks: [],
  };

  constructor(stateDir: string, everyN = Number(process.env.OMARCHY_CRUISE_EVERY_N_TALKS || '2')) {
    this.statePath = join(stateDir, 'omarchy-cruise-state.json');
    this.everyNTalks = Number.isFinite(everyN) && everyN >= 1 ? Math.floor(everyN) : 2;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<CruiseSchedulerState>;
      const validIds = new Set(CRUISE_EPISODES.map((e) => e.id));
      this.state = {
        talksSinceLast: Math.max(0, Number(raw.talksSinceLast) || 0),
        totalProduced: Math.max(0, Number(raw.totalProduced) || 0),
        voyageNumber: Math.max(1, Number(raw.voyageNumber) || 1),
        currentPortIdx: Math.max(0, Number(raw.currentPortIdx) || 0) % CRUISE_PORTS.length,
        episodesAtCurrentPort: Math.max(0, Number(raw.episodesAtCurrentPort) || 0),
        airedIds: Array.isArray(raw.airedIds) ? raw.airedIds.filter((id) => validIds.has(id)) : [],
        lastFormat: (raw.lastFormat as CruiseFormatId) || '',
        lastEpisodeId: String(raw.lastEpisodeId || ''),
        recentCallbacks: Array.isArray(raw.recentCallbacks) ? raw.recentCallbacks.slice(-8) : [],
      };
    } catch {}
  }

  private async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  getState(): Readonly<CruiseSchedulerState> {
    return {
      ...this.state,
      airedIds: [...this.state.airedIds],
      recentCallbacks: [...this.state.recentCallbacks],
    };
  }

  getCurrentPort(): CruisePort {
    return CRUISE_PORTS[this.state.currentPortIdx % CRUISE_PORTS.length]!;
  }

  getRecentCallbacks(limit = 4): CruiseCallbackEntry[] {
    return this.state.recentCallbacks.slice(-limit);
  }

  isDue(env: Record<string, string | undefined> = process.env): boolean {
    if (!isOmarchyCruiseEnabled(env)) return false;
    return this.state.talksSinceLast >= this.everyNTalks;
  }

  async recordOtherTalk(): Promise<void> {
    this.state.talksSinceLast += 1;
    await this.save();
  }

  async recordFailed(): Promise<void> {
    this.state.talksSinceLast = 0;
    await this.save();
  }

  peekNextEpisode(now = new Date(), preferredFormat?: CruiseFormatId): { episode: CruiseEpisodeSpec; port: CruisePort } {
    const aired = new Set(this.state.airedIds);
    let remaining = CRUISE_EPISODES.filter((e) => !aired.has(e.id));
    if (remaining.length === 0) {
      remaining = [...CRUISE_EPISODES];
    }

    const activePort = this.getCurrentPort();
    const recentGimmicks = new Set(this.state.recentCallbacks.slice(-2).map((c) => c.gimmickType));
    const recentArcs = new Set(this.state.recentCallbacks.slice(-2).map((c) => c.arcTitle));
    const portClockCache = new Map<string, CruiseClockContext>();
    const clockForPort = (portId: string): CruiseClockContext => {
      let c = portClockCache.get(portId);
      if (!c) {
        c = getCruiseClockContext(now, PORT_BY_ID.get(portId) || activePort);
        portClockCache.set(portId, c);
      }
      return c;
    };

    const scoreEpisode = (ep: CruiseEpisodeSpec): number => {
      const candClock = clockForPort(ep.portId);
      let score = 0;
      if (preferredFormat && ep.format === preferredFormat) score += 200;
      // Keep the ship docked at activePort until that port's episodes are finished (no off-port teleports)
      if (ep.portId === activePort.id) score += 140;
      // Match EITHER Atlanta ET slot OR that candidate port's real geographic local time slot!
      if (ep.timeSlot === candClock.etSlot) score += 55;
      if (ep.timeSlot === candClock.portLocalSlot) score += 35;
      if (candClock.isLateNight && (ep.format === 'overserved-night' || ep.format === 'deck-party')) score += 45;
      if (this.state.lastFormat && ep.format !== this.state.lastFormat) score += 28;
      // Keep back-to-back segments rotating across distinct gimmick categories and story arcs!
      if (recentGimmicks.has(ep.gimmickType)) score -= 34;
      if (ep.storyArcTitle && recentArcs.has(ep.storyArcTitle)) score -= 26;
      if (!candClock.isLateNight && !candClock.isPortLateNight && ep.format === 'overserved-night') score -= 80;
      score += Math.max(0, 10 - (ep.epNum % 10)) * 0.2;
      return score;
    };

    remaining.sort((a, b) => scoreEpisode(b) - scoreEpisode(a));
    const episode = remaining[0]!;
    const port = PORT_BY_ID.get(episode.portId) || activePort;
    return { episode, port };
  }

  async recordCompleted(episodeId: string): Promise<void> {
    // Reload disk state first so external CLI runs (--run-cruise-now) and the live producer daemon
    // never overwrite each other's airedIds or duplicate an episode.
    await this.load();
    const ep = EP_BY_ID.get(episodeId);
    const port = ep ? PORT_BY_ID.get(ep.portId) : undefined;
    this.state.talksSinceLast = 0;
    this.state.totalProduced += 1;
    this.state.lastEpisodeId = episodeId;
    if (ep) {
      this.state.lastFormat = ep.format;
      this.state.recentCallbacks = [
        ...this.state.recentCallbacks,
        {
          code: ep.code,
          portCity: port?.city || ep.portId,
          title: ep.title,
          arcTitle: ep.storyArcTitle || '',
          gimmickType: ep.gimmickType || '',
          airedAt: new Date().toISOString(),
        },
      ].slice(-10);
    }
    if (!this.state.airedIds.includes(episodeId)) {
      this.state.airedIds.push(episodeId);
    }
    if (this.state.airedIds.length >= CRUISE_EPISODES.length) {
      // Voyage complete! Restart cleanly at Port 1 (Miami) for the next full voyage;
      // every episode on Voyage #2+ is still generated 100% fresh with live clock, live weather, and live news!
      this.state.airedIds = [];
      this.state.voyageNumber += 1;
      this.state.currentPortIdx = 0;
      this.state.episodesAtCurrentPort = 0;
    } else {
      this.state.episodesAtCurrentPort += 1;
      if (this.state.episodesAtCurrentPort >= 5) {
        this.state.episodesAtCurrentPort = 0;
        this.state.currentPortIdx = (this.state.currentPortIdx + 1) % CRUISE_PORTS.length;
      }
    }
    await this.save();
  }
}

export interface LiveCruisePublicStatus {
  active: boolean;
  shipName: string;
  voyageNumber: number;
  airedCount: number;
  totalScripts: number;
  port: {
    id: string;
    order: number;
    city: string;
    country: string;
    ianaTz: string;
    localTime: string;
    weather: LivePortWeather;
  };
  lastEpisodeCode: string | null;
  activeArcTitle: string;
}

/**
 * Read live SS Omarchy ship status (current port, exact IANA geographic local time,
 * live Open-Meteo port weather, and voyage progress) for /api/now-playing and Control Wall!
 */
export async function readLiveCruisePublicStatus(stateDir: string, now = new Date()): Promise<LiveCruisePublicStatus> {
  const sched = new OmarchyCruiseScheduler(stateDir);
  await sched.load();
  const st = sched.getState();
  const port = sched.getCurrentPort();
  const clock = getCruiseClockContext(now, port);
  const weather = await fetchLivePortWeather(port, now.getTime());
  const lastEp = st.lastEpisodeId ? EP_BY_ID.get(st.lastEpisodeId) : CRUISE_EPISODES[0];
  return {
    active: isOmarchyCruiseEnabled(),
    shipName: 'SS Omarchy',
    voyageNumber: st.voyageNumber,
    airedCount: st.airedIds.length,
    totalScripts: CRUISE_EPISODES.length,
    port: {
      id: port.id,
      order: port.order,
      city: port.city,
      country: port.country,
      ianaTz: port.ianaTz,
      localTime: clock.portLocalLabel,
      weather,
    },
    lastEpisodeCode: lastEp?.code || null,
    activeArcTitle: lastEp?.storyArcTitle || CRUISE_STORY_ARCS[0]?.title || "Arc 1: Larry's Atlanta Mutiny",
  };
}

/**
 * Build the station-wide "LIVE FROM THE OMARCHY CRUISE" undertone prompt block injected into
 * EVERY NIX/FM segment (Tech News, Talk, Q&A, Dev Bait, Roundtable, Gimmicks, Larry Drop-In,
 * Larry Mirror, Station ID, and dedicated Cruise shows) whenever OMARCHY_CRUISE_ENABLED is ON!
 *
 * Preserves each segment's true format and real engineering topic while anchoring every show
 * aboard the SS Omarchy with the current global port, exact IANA local time, real live
 * Open-Meteo port weather, active 5-arc storyline, and furious Larry stuck in Atlanta with Fred.
 */
export async function buildLiveCruiseUndertonePrompt(
  stateDir: string,
  opts: {
    now?: Date;
    isLarrySolo?: boolean;
    isFredInBooth?: boolean;
    segmentKind?: 'talk' | 'news' | 'qa' | 'dev-bait' | 'roundtable' | 'gimmick' | 'station-id' | 'larry-dropin' | 'mirror';
  } = {},
): Promise<string> {
  if (!isOmarchyCruiseEnabled()) return '';
  const now = opts.now || new Date();
  const status = await readLiveCruisePublicStatus(stateDir, now);
  const sched = new OmarchyCruiseScheduler(stateDir);
  await sched.load();
  const port = sched.getCurrentPort();
  const recent = sched.getRecentCallbacks(2);
  const clock = getCruiseClockContext(now, port);
  const arc = CRUISE_STORY_ARCS.find((a) => a.title === status.activeArcTitle) || CRUISE_STORY_ARCS[0]!;
  const recentLine = recent.length
    ? recent.map((r) => `${r.code} in ${r.portCity}: "${r.title}"`).join(' | ')
    : 'PortMiami Grand Embarkation kickoff';

  if (opts.segmentKind === 'station-id') {
    return `STATION-WIDE OMARCHY CRUISE THEME (100% SHIP-ONLY — NO ATLANTA STUDIO!):
- Start the Station ID naturally with "Live from the Omarchy Cruise..." naming the SS Omarchy currently docked in ${port.city}, ${port.country}!
- Announce the SS Omarchy's real local time (${clock.portLocalLabel.split(' local')[0]}) and live port weather (${status.port.weather.tempF}F, ${status.port.weather.condition}).
- Do NOT say we are in an Atlanta studio! All hosts AND Fred Nix are sailing aboard the SS Omarchy (only furious Larry got left behind alone in Atlanta guarding hex).`;
  }

  const vantageRule = opts.isLarrySolo
    ? `- LARRY'S VANTAGE POINT: Open with "Live from the Omarchy Cruise... well, while all eight hosts AND even Fred Nix are floating off ${port.city} on the SS Omarchy (${status.port.weather.tempF}F, ${status.port.weather.condition}), I got left behind ALL ALONE in Atlanta guarding hex!" Keep the real tech hot take sharp while roasting the ship crew and Fred as a dry undertone.`
    : opts.isFredInBooth
      ? `- FRED & SHIP CREW ON DECK (NO ATLANTA STUDIO!): Open Turn 1 naturally with "Live from the Omarchy Cruise..."! BOTH the host AND FRED NIX are RIGHT ON BOARD THE SS OMARCHY in ${port.city}, ${port.country} (${clock.portLocalLabel}, ${status.port.weather.tempF}F ${status.port.weather.condition}), acting as permanent teammates on the ship! Keep the real topic/question front and center while weaving ship life, ${port.city} weather/vibe, cruise chaos, and furious Larry left behind alone in Atlanta naturally underneath.`
      : `- MANDATORY CRUISE OPENER & UNDERTONE (100% ON THE SHIP — NEVER SAY "FROM ATLANTA"!):
  1. START TURN 1 WITH "Live from the Omarchy Cruise..."! Ground listeners immediately aboard the SS Omarchy in ${port.city}, ${port.country} (${clock.portLocalLabel}, ${status.port.weather.tempF}F ${status.port.weather.condition}, ${port.landmark}).
  2. KEEP THIS SEGMENT'S TRUE FORMAT & REAL TOPIC 100% INTACT (cover the real news, repo, Q&A, debate, or comedy bit thoroughly and accurately!), while keeping the SS Omarchy voyage alive as a natural ONGOING UNDERTONE throughout (ocean breeze, current port ${port.city}, ship deck ambience, parody tech celebs walking past the pool, late-night deck chaos, Fred hanging on deck with the crew, and teasing furious Larry left behind ALL ALONE in Atlanta guarding hex!).`;

  return `=== ACTIVE STATION-WIDE THEME: LIVE FROM THE NEVER-ENDING OMARCHY CRUISE (SS OMARCHY — VOYAGE #${status.voyageNumber}, EPISODE ${status.airedCount}/${status.totalScripts}) ===
- HARD CANONICAL TRUTH (NEVER CONTRADICT!): Fred Nix IS ON BOARD THE SS OMARCHY sailing on this never-ending world cruise alongside all 8 human hosts! NEVER say Fred is back in Atlanta, NEVER send love "back to Fred in Atlanta", and NEVER say the cruise is ending or flying home! ONLY furious Larry was left behind alone in Atlanta guarding hex!
- CURRENT SHIP PORT: ${port.city}, ${port.country} (${port.landmark}) | LOCAL CLOCK: ${clock.portLocalLabel} | LIVE WEATHER: ${status.port.weather.spokenSummary}.
- PORT VIBE RIGHT NOW: ${port.vibe}; local flavor: ${port.localDrink}, ${port.localFood}.
- ACTIVE SEASON STORY ARC: ${arc.title} — ${arc.summary.slice(0, 220)}
- WHAT JUST HAPPENED ON THE SHIP: ${recentLine}
${vantageRule}
- Do NOT hijack the whole segment away from the real assigned topic — the cruise is the LIVE SETTING AND UNDERTONE woven naturally into the opening, 1-2 quick mid-show ship asides, and the sign-off!`;
}

export interface CruiseHostVoiceMap {
  [hostName: string]: { voice: string; name: string; role?: string };
}

export interface CruiseNewsBrief {
  title: string;
  subtitle?: string;
  sourceLabel: string;
  sourceUrl: string;
  facts: string[];
}

export interface OmarchyCruiseDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  priorityDir: string;
  larryVoice: string;
  hostVoices: CruiseHostVoiceMap;
  ollamaChat: FactCheckLlmFn;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  synthesizeTurnsBatch?: (items: Array<{ text: string; voice: string; outWav: string }>) => Promise<Map<number, number>>;
  probeDuration: (filePath: string) => Promise<number>;
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  scrubPrices: (text: string) => string;
  pickOmarchyMusicTrack?: () => Promise<{ title: string; artist: string; path: string } | null>;
  fetchOmarchyNewsBrief?: () => Promise<CruiseNewsBrief | null>;
  fredCrewScheduler?: FredCrewScheduler;
  /** Returns exact live seconds of audio currently ahead in Liquidsoap/queue before this segment airs. */
  estimateLeadSec?: (forPriority: boolean) => Promise<number>;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
}

interface ParsedCruiseTurn {
  slot: 'HOST1' | 'HOST2' | 'GUEST1' | 'GUEST2';
  name: string;
  voice: string;
  speaker: 'host1' | 'host2';
  text: string;
}

export function buildCruisePrompt(
  ep: CruiseEpisodeSpec,
  port: CruisePort,
  clock: CruiseClockContext,
  castLines: {
    slot1: { tag: string; name: string; role: string };
    slot2: { tag: string; name: string; role: string };
    slot3?: { tag: string; name: string; role: string };
  },
  opts: {
    weather?: LivePortWeather;
    recentCallbacks?: CruiseCallbackEntry[];
    musicTrackTitle?: string;
    beatSheetBlock?: string;
    newsBrief?: CruiseNewsBrief | null;
    includesFred?: boolean;
    voyageNumber?: number;
  } = {},
): { system: string; user: string } {
  const arc = ARC_BY_ID.get(ep.storyArcId);
  const weatherLine = opts.weather
    ? `REAL LIVE WEATHER RIGHT NOW IN ${port.city.toUpperCase()}: ${opts.weather.spokenSummary}. (Mention the actual temperature/breeze naturally!)`
    : `PORT WEATHER VIBE: ${port.vibe}.`;

  const overServedNote = ep.overServedHosts.length > 0
    ? `OVER-SERVED LATE-NIGHT COMEDY: ${ep.overServedHosts.join(' and ')} clearly had way too many ${ep.drinkOrVibe.replace(/^OVER-SERVED LATE NIGHT · /i, '')} tonight! Play them hilariously buzzed, over-confident, giggly, wildly emotional about dotfiles/Linux, and unhinged (clean broadcast-fun comedy, never unreadable slurred gibberish!). Explicitly name the exact real port time ("${clock.portLocalLabel}")!`
    : `LIVE CLOCK & PORT ENERGY: Explicitly ground the show in the real geographic local time right here on deck (${clock.portLocalLabel}), docked at ${port.city}, ${port.country} (${port.landmark}). NEVER say we are in an Atlanta studio!`;

  const onMicNames = [
    castLines.slot1.name,
    castLines.slot2.name,
    ...(castLines.slot3 ? [castLines.slot3.name] : []),
  ];
  const onMicFirstSet = new Set(onMicNames.map((n) => (n.trim().split(/\s+/)[0] || '').toLowerCase()).filter(Boolean));
  const larryIsOnMic = onMicFirstSet.has('larry');
  const absentStudioHosts = ['Larry', 'Maya', 'Marcus', 'Stuart', 'Anna', 'Devon', 'Vera', 'Claire', 'Nora']
    .filter((n) => !onMicFirstSet.has(n.toLowerCase()));

  // CRITICAL: If this episode's gimmick was "angry-larry-hijack" but Larry is NOT actually cast on mic
  // (e.g. slot3 is a local port guest like Eleni), NEVER tell the LLM that Larry breaks in over the mic
  // or the LLM will make another host call FRED "Larry"! Convert to a remote Jumbotron prank instead.
  const effectiveGimmickCue =
    ep.gimmickType === 'angry-larry-hijack' && !larryIsOnMic
      ? `SHIP JUMBOTRON PRANK FROM ATLANTA: Angry Larry is NOT on the mic in this episode — instead he remotely flashes a petty green gecko banner on the Deck 12 Jumbotron mocking their ${port.city} paradise while ${onMicNames.join(' and ')} laugh at him from the ship!`
      : ep.gimmickCue;

  const larryAngerNote = larryIsOnMic
    ? `FURIOUS LARRY LEFT ALONE IN ATLANTA DIRECTIVE: Larry is on the Starlink call right now and GENUINELY MAD that ALL 8 human hosts AND even Fred Nix boarded the SS Omarchy for ocean balconies, exotic ports, Mai Tais, and Tokyo ramen while Larry got left behind ALL ALONE in Atlanta guarding hex and Proxmox VM 105! Make Larry bitterly sarcastic, petty, hilarious, and plotting ridiculous remote revenge over Starlink while the ship crew and Fred laugh in paradise!`
    : `ANGRY LARRY RUNNING GAG (LARRY IS NOT ON MIC — ONLY TALK ABOUT HIM IN 3RD PERSON!): Tease Larry for being left behind ALL ALONE in Atlanta chained to hex while all 8 hosts AND Fred Nix party across ${port.city}! ("${ep.larryRoastLine}") NEVER address ${castLines.slot2.name} as "Larry"!`;

  const fredBlock = opts.includesFred
    ? `\n${FRED_CREW_PERSONA_BLOCK}\n- FRED CO-LEAD RULE FOR THIS EPISODE: ${castLines.slot2.tag} IS FRED NIX! Give ${castLines.slot2.tag} (Fred) AT LEAST 6 to 8 meaty, funny, substantive turns (roughly HALF of the entire episode's spoken words!). Let Fred lead the Omarchy/tech news take, trade direct banter with ${castLines.slot1.name}${castLines.slot3 ? ` and ${castLines.slot3.name}` : ''}, roast Larry back in Atlanta, and deliver a killer wrap-up — NEVER sideline Fred to a 1-or-2-line cameo, NEVER call Fred "Larry" or any other host's name, and NEVER make Fred refer to himself in third person (Fred ALWAYS says "I", "me", "my", NEVER "Fred invented..." or "Fred's box")!\n`
    : '';
  const newsBlock = opts.newsBrief
    ? `LIVE OMARCHY & TECH NEWS BRIEFING TO WEAVE IN FROM THE SHIP DECK:
- Real Story: "${opts.newsBrief.title}" (${opts.newsBrief.sourceLabel})
- Verified Facts (stick strictly to these facts — zero invented benchmarks!):
${opts.newsBrief.facts.slice(0, 4).map((f) => `  * ${f}`).join('\n')}
- Naturally break and discuss this real Omarchy/tech story right from the SS Omarchy deck alongside the cruise action, and tell listeners to click the graphic to open the link!`
    : '';

  const celebNote = ep.parodyCeleb
    ? `PARODY TECH CELEBRITY CAMEO (FUNNY AS HELL): Work in ${ep.parodyCeleb.name} (obvious affectionate comedic parody of ${ep.parodyCeleb.basedOn} — real AI & Omarchy listeners immediately get the joke!). Catchphrase vibe: "${ep.parodyCeleb.catchphrase}". Keep it razor-sharp, affectionate satire — NEVER mean or defamatory, pure comedy gold!`
    : '';

  const callbackList = (opts.recentCallbacks || [])
    .slice(-3)
    .map((c) => `- Earlier (${c.code} in ${c.portCity}): ${c.title} [${c.gimmickType}]`)
    .join('\n');

  const musicNote = opts.musicTrackTitle
    ? `LIVE DECK PARTY MUSIC DROP: Cue up "${opts.musicTrackTitle}" from Official Omarchy Radio on Deck 12 speakers so everyone dances! Put [MUSIC_DROP] alone on its own line right where the 11-second music blast kicks in, then react live to the crowd!`
    : '';

  const castRoster = [
    `- ${castLines.slot1.tag} is ${castLines.slot1.name} (${castLines.slot1.role})`,
    `- ${castLines.slot2.tag} is ${castLines.slot2.name} (${castLines.slot2.role})`,
    ...(castLines.slot3 ? [`- ${castLines.slot3.tag} is ${castLines.slot3.name} (${castLines.slot3.role})`] : []),
  ].join('\n');

  const bareTags = [
    castLines.slot1.tag,
    castLines.slot2.tag,
    ...(castLines.slot3 ? [castLines.slot3.tag] : []),
  ];

  const system = `You are writing a wildly entertaining, razor-sharp, unhinged-in-the-best-way live radio remote broadcast for NIX/FM's flagship global series: "NIX/FM AT SEA: THE OMARCHY WORLD CRUISE" aboard the SS Omarchy!

CAST ON MIC (ONLY THESE SPEAKERS ARE PRESENT — ADDRESS EACH OTHER BY THEIR EXACT NAME BELOW!):
${castRoster}
- HARD SPEAKER-IDENTITY RULE: There are ONLY ${onMicNames.length} voices on mic right now: ${onMicNames.join(', ')}. ABSENT HOSTS NOT ON MIC: ${absentStudioHosts.join(', ')}. NEVER address ANY absent host as if they are sitting here or interrupting! NEVER call ${castLines.slot2.name} ${larryIsOnMic ? `${castLines.slot1.name}` : `"Larry", ${castLines.slot1.name}`}, or ANY absent host's name! ${castLines.slot1.name} speaks ONLY on ${castLines.slot1.tag}: lines and addresses ${castLines.slot2.name} as "${castLines.slot2.name}". ${castLines.slot2.name} speaks ONLY on ${castLines.slot2.tag}: lines and addresses ${castLines.slot1.name} as "${castLines.slot1.name}".
${fredBlock}
SERIES BIBLE & LIVE WORLD STATE (HARD CANONICAL TRUTH — NEVER CONTRADICT!):
- FRED NIX IS ON THE CRUISE SHIP: Fred Nix is RIGHT ON BOARD THE SS OMARCHY sailing around the world with all 8 human NIX/FM hosts (Maya, Marcus, Stuart, Anna, Devon, Vera, Claire, Nora)! NEVER say Fred stayed back in Atlanta, NEVER say "Larry and Fred in Atlanta", NEVER say "tell Fred back home"! ONLY FURIOUS LARRY got left behind ALL ALONE in Atlanta guarding hex and Proxmox VM 105!
- THE NEVER-ENDING CRUISE: The SS Omarchy NEVER ends its voyage and the crew NEVER flies home to Atlanta! After Port 14 (Sydney and Bora Bora), the ship loops straight back into Port 1 (Miami) for the next fresh voyage forever until Fred announces a brand-new NIX/FM theme!
- Current Geographic Port: ${port.city}, ${port.country} (${port.landmark}). Local flavor: ${port.localDrink}, ${port.localFood}, ${port.ambientSound}.
- EXACT GEOGRAPHIC LOCAL TIME ON DECK: ${clock.portLocalLabel}. (Say times and time zones cleanly in plain spoken English like "ten thirty PM Australian Eastern Daylight Time" or "six oh five AM Eastern Standard Time" — NEVER read raw offsets like "GMT+11" or "GMT-5"! NEVER say we are broadcasting from an Atlanta studio!)${opts.voyageNumber && opts.voyageNumber > 1 ? `\n- VOYAGE #${opts.voyageNumber} FRESH ENCORE: This is Voyage #${opts.voyageNumber} of the Never-Ending Cruise — take a BRAND-NEW comedic angle, fresh opening riff, and today's real live weather, local port clock, and breaking Omarchy news so it feels 100% new!` : ''}
- ${weatherLine}
- ${overServedNote}
- ${larryAngerNote}
- ACTIVE SEASON STORY ARC (${ep.storyArcTitle}, Chapter ${ep.storyArcChapter}): ${arc?.summary || ''}
  Current Arc Beat: ${ep.storyArcMilestone}
- MANDATORY WILD GIMMICK (${ep.gimmickType}): ${effectiveGimmickCue}
- RETIRED OVERPLAYED GAGS (BANNED): NEVER drop a $600 or $640 bar-tab receipt, seafood tower receipt, blockchain ice-bucket pitch, or 6-foot seagull swell — play THIS episode's fresh gimmick cleanly!
${celebNote ? `- ${celebNote}` : ''}
${newsBlock ? `- ${newsBlock}` : ''}
${callbackList ? `- RECENT VOYAGE CALLBACKS (weave at least one natural callback!):\n${callbackList}` : `- VOYAGE CALLBACK SEED: ${ep.callbackRef}`}
${musicNote ? `- ${musicNote}` : ''}

STRICT FORMAT RULES:
- MANDATORY OPENER: Start Turn 1 naturally with "Live from the Omarchy Cruise..." naming the SS Omarchy, ${port.city}, ${clock.portLocalLabel}, and the live ${opts.weather ? `${opts.weather.tempF}F ${opts.weather.condition}` : 'ocean'} weather!
- Write 11 to 14 punchy, hilarious, natural spoken turns (~2.8 to 3.8 minutes total spoken time, 18-48 words per turn, high-energy late-night FM banter, zero slurs!).${opts.includesFred ? ' HARD RULE FOR FRED: FRED NEVER CURSES OR USES ANY PROFANITY ON AIR (not even mild words like damn, hell, crap, ass, shit, or fuck — keep every single FRED line 100% clean, sharp, and witty!).' : ''}
- Start EVERY spoken line with ONLY one of these bare speaker tags followed by a colon and the spoken words: ${bareTags.map((t) => `${t}:`).join(', ')}
- Example format:
  ${castLines.slot1.tag}: It is way too late in ${port.city} and someone just ordered a round of daiquiris for the whole deck!
  ${castLines.slot2.tag}: Do not look at me, I am just trying to keep my laptop dry in this sea breeze.
- NEVER put a speaker name, role description, or parenthetical label after the colon (NEVER write "(${castLines.slot1.name} - ${castLines.slot1.role})" or "${castLines.slot1.name}:"). Only write words spoken out loud!
- ZERO stage directions in parentheses/brackets/asterisks like (laughs), *chuckles*, [applause] (EXCEPT [MUSIC_DROP] once if requested above).
- ZERO markdown, ZERO bullet lists, ZERO em-dashes or en-dashes. Clean spoken broadcast English.
- Weave in the practical Omarchy/Linux takeaway ("${ep.teachingTakeaway}") cleanly amid the comedy!
- Close tossing cleanly back to the NIX/FM Broadcast Control Wall at NixFM.com.`;

  const user = `EPISODE ${ep.code}: ${ep.title}
FORMAT: ${ep.format} | DECK/SPOT: ${ep.deckLocation} (${port.city}, ${port.country})
PREMISE: ${ep.premise}
OPENING HOOK: ${ep.openingHook}
KEY STORY BEATS:
1. ${ep.keyBeats[0]}
2. ${ep.keyBeats[1]}
3. ${ep.keyBeats[2]}
BIG STORY ARC MILESTONE: ${ep.storyArcMilestone}
MANDATORY GIMMICK TO PLAY OUT LIVE: ${effectiveGimmickCue}
LARRY ROAST ANGLE: ${ep.larryRoastLine}
PRACTICAL TAKEAWAY: ${ep.teachingTakeaway}
${opts.beatSheetBlock ? `\n${opts.beatSheetBlock}` : ''}

Go crazy, keep it hilarious, grounded in the real weather & geographic time, and write the full SS Omarchy broadcast now!`;

  return { system, user };
}

/**
 * Defense-in-depth sanitizer for spoken cruise turns: strips any leaked speaker/role
 * parentheticals like `(Vera - SS Omarchy host on deck)`, `[Nora - co-host]`, repeated
 * speaker prefixes (`Vera:`, `HOST1:`), and inline stage directions so hosts NEVER read
 * script metadata out loud on air.
 */
export function sanitizeCruiseSpokenLine(raw: string, speakerNames: string[] = []): string {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameTokens = speakerNames
    .flatMap((n) => [n.trim(), n.trim().split(/\s+/)[0] || ''])
    .filter((n) => n.length >= 2);
  const nameAlt = nameTokens.length > 0 ? nameTokens.map(esc).join('|') : '';

  const stripLeadingMeta = (input: string): string => {
    let s = input.trim();
    for (let pass = 0; pass < 6; pass++) {
      const before = s;
      // Strip leading bold speaker headers like "**Larry - Atlanta Starlink:** " or "**Vera**: "
      s = s.replace(/^\*{1,2}\s*([^*\n]{1,80}?)\s*:\s*\*{1,2}\s*/u, '');
      s = s.replace(/^\*{1,2}\s*([^*\n]{1,80}?)\s*\*{1,2}\s*:\s*/u, '');
      // Strip ANY leading parenthetical or bracketed block right after the speaker tag
      // e.g. "(Vera - SS Omarchy host on deck) ...", "[Nora - SS Omarchy co-host] ...", "(on deck) ..."
      s = s.replace(/^\s*(?:\([^()\n]{1,120}\)|\[[^\[\]\n]{1,120}\])\s*[:\-–—]?\s*/u, '');
      // Strip leaked secondary bare speaker tags like "HOST1:" or "GUEST1:"
      s = s.replace(/^\s*(?:HOST\s*[12]|GUEST\s*[12])\s*:\s*/i, '');
      // Strip leaked speaker name + optional role prefix like "Vera:" or "Vera - SS Omarchy host on deck:"
      if (nameAlt) {
        s = s.replace(new RegExp(`^\\s*(?:${nameAlt})(?:\\s*[-–—]\\s*[^:\\n]{1,80})?\\s*:\\s*`, 'i'), '');
      }
      if (s === before) break;
    }
    return s;
  };

  return stripLeadingMeta(cleanDisplay(stripLeadingMeta(String(raw || ''))));
}

/**
 * When Fred Nix steps into an episode as primary co-lead replacing an original host (e.g. Claire),
 * rewrite every mention of that replaced host across the episode prompt fields -> "Fred" so the
 * LLM never confuses Fred with the absent host or swaps the two hosts' identities!
 */
export function rewriteEpisodeForFredCoLead(
  ep: CruiseEpisodeSpec,
  replacedHostName: string,
): CruiseEpisodeSpec {
  const cleanReplaced = String(replacedHostName || '').trim();
  // NEVER replace Larry (e.g. on roast-larry Starlink check-ins where Larry is the Atlanta caller!) —
  // Fred stays ON DECK aboard the SS Omarchy and roasts Larry alongside the human host!
  if (!cleanReplaced || cleanReplaced.toLowerCase() === 'fred' || cleanReplaced.toLowerCase() === 'larry') return ep;
  const esc = cleanReplaced.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${esc}\\b`, 'gi');
  const swap = (s: string) => s.replace(re, 'Fred');
  return {
    ...ep,
    hosts: ep.hosts.map((h) => (h.toLowerCase() === cleanReplaced.toLowerCase() ? 'Fred' : h)),
    overServedHosts: ep.overServedHosts.map((h) => (h.toLowerCase() === cleanReplaced.toLowerCase() ? 'Fred' : h)),
    title: swap(ep.title),
    premise: swap(ep.premise),
    openingHook: swap(ep.openingHook),
    keyBeats: ep.keyBeats.map(swap),
    gimmickCue: swap(ep.gimmickCue),
    larryRoastLine: swap(ep.larryRoastLine),
  };
}

const CORE_HUMAN_HOST_FIRST_NAMES = ['Maya', 'Marcus', 'Stuart', 'Anna', 'Devon', 'Vera', 'Claire', 'Nora'];
const DISTANT_LARRY_CONTEXT_RE =
  /\b(?:atlanta|starlink|stuck|guarding|hex|proxmox|vm\s*105|monitor|jumbotron|jealous|sorry|back\s+home|back\s+in|server\s+(?:room|closet|rack)|left\s+behind|listening\s+from|watching\s+from)\b/i;

/**
 * Deterministic post-parse speaker-identity guard:
 * 1. Rewrites any mention of a replaced/absent host (e.g. Claire after Fred took Claire's chair).
 * 2. Fixes vocative self-address ("It is a vulnerability, Marcus" spoken by Marcus -> "Fred").
 * 3. Rewrites direct vocative address of ANY absent studio host (Maya/Marcus/Stuart/Anna/Devon/Vera/Claire/Nora)
 *    to the actual on-mic partner so hosts never accidentally call Fred by another host's name!
 * 4. When Larry is NOT on the mic, catches direct in-room vocative address of "Larry" (e.g.
 *    "Larry, calm down, you are interrupting the demo!") and rewrites it to partnerFirst (Fred),
 *    while preserving genuine distant-Larry Atlanta roasts ("sorry, Larry, stuck guarding hex in Atlanta").
 */
export function guardCruiseSpeakerIdentity(
  text: string,
  speakerName: string,
  partnerName: string,
  replacedHostName?: string,
  onMicNames: string[] = [],
): string {
  let out = String(text || '');
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const spkFirst = speakerName.trim().split(/\s+/)[0] || '';
  const partnerFirst = partnerName.trim().split(/\s+/)[0] || '';
  const repFirst = (replacedHostName || '').trim().split(/\s+/)[0] || '';

  const presentFirstSet = new Set(
    [spkFirst, partnerFirst, ...onMicNames.map((n) => n.trim().split(/\s+/)[0] || '')]
      .map((n) => n.toLowerCase())
      .filter(Boolean),
  );

  // 1. Replace any mention of the replaced absent host
  if (repFirst && repFirst.toLowerCase() !== spkFirst.toLowerCase() && repFirst.toLowerCase() !== partnerFirst.toLowerCase()) {
    const repRe = new RegExp(`\\b${esc(repFirst)}\\b`, 'gi');
    const target = spkFirst.toLowerCase() === 'fred' ? partnerFirst : 'Fred';
    out = out.replace(repRe, target);
  }

  const allHostAlt = ['Larry', 'Fred', ...CORE_HUMAN_HOST_FIRST_NAMES].map(esc).join('|');
  const crewListNeighborBeforeRe = new RegExp(`\\b(?:${allHostAlt})\\s*,\\s*$`, 'i');
  const crewListNeighborAfterRe = new RegExp(`^\\s*,\\s*(?:(?:and|or)\\s+)?(?:${allHostAlt})\\b`, 'i');

  const replaceVocative = (sourceName: string, targetName: string) => {
    const sn = esc(sourceName);
    // Trailing or mid-sentence vocative: ", Name," / ", Name." / ", Name!" / ", Name?"
    // Skip comma-separated crew roll-calls like "Maya, Marcus, Stuart, and Anna"!
    out = out.replace(new RegExp(`(,\\s*)${sn}(?=\\s*[,!.?]|$)`, 'gi'), (full, prefix: string, offset: number, whole: string) => {
      const before = whole.slice(Math.max(0, offset - 28), offset + prefix.length);
      const after = whole.slice(offset + full.length, offset + full.length + 28);
      if (crewListNeighborBeforeRe.test(before) || crewListNeighborAfterRe.test(after)) {
        return full;
      }
      return `${prefix}${targetName}`;
    });
    // Leading vocative: "Name, ..." / "Hey Name," / "Listen Name," / "Wait Name," / "Come on Name,"
    out = out.replace(
      new RegExp(
        `(^|[.!?]\\s+)((?:hey|listen|wait|look|come on|alright|okay|seriously|honestly|relax|trust me|oh|well|yeah|no|thanks|right)\\s+)?${sn}(,\\s*)`,
        'gi',
      ),
      (full, lead: string, interj: string | undefined, comma: string, offset: number, whole: string) => {
        const after = whole.slice(offset + full.length, offset + full.length + 24);
        if (!interj && new RegExp(`^(?:(?:and|or)\\s+)?(?:${allHostAlt})\\b`, 'i').test(after)) {
          return full;
        }
        return `${lead}${interj || ''}${targetName}${comma}`;
      },
    );
  };

  // 2. Fix vocative self-address (e.g. Marcus saying "Come on, Marcus," or "vulnerability, Marcus.")
  if (spkFirst && partnerFirst && spkFirst.toLowerCase() !== partnerFirst.toLowerCase()) {
    replaceVocative(spkFirst, partnerFirst);
  }

  // 3. Fix direct vocative address of ANY absent human studio host (never call Fred "Devon", "Stuart", "Maya", etc.!)
  if (partnerFirst) {
    for (const hostName of CORE_HUMAN_HOST_FIRST_NAMES) {
      if (!presentFirstSet.has(hostName.toLowerCase())) {
        replaceVocative(hostName, partnerFirst);
      }
    }
  }

  // 4. When Larry is NOT on the mic, catch direct in-room vocatives ("Larry, calm down, you are interrupting!")
  //    and rewrite to partnerFirst (Fred), while preserving genuine roasts of distant Larry in Atlanta!
  if (partnerFirst && !presentFirstSet.has('larry') && /\bLarry\b/i.test(out) && !DISTANT_LARRY_CONTEXT_RE.test(out)) {
    replaceVocative('Larry', partnerFirst);
  }

  return out;
}

export async function buildOmarchyCruiseSegment(
  seq: number,
  scheduler: OmarchyCruiseScheduler,
  deps: OmarchyCruiseDeps,
  opts: {
    outDir?: string;
    recordState?: boolean;
    priorityPrefix?: string;
    forcedEpisodeId?: string;
    preferredFormat?: CruiseFormatId;
  } = {},
): Promise<SegmentMeta> {
  // Always sync state from disk before picking so CLI runs (--run-cruise-now) and the
  // long-running producer daemon never pick the same episode back-to-back.
  await scheduler.load();

  const outDir = opts.outDir || deps.queueDir;
  const forPriority = Boolean(opts.outDir && opts.outDir === deps.priorityDir);
  const rawLeadSec = deps.estimateLeadSec
    ? await deps.estimateLeadSec(forPriority).catch(() => 0)
    : 0;
  const { airDate: forecastedAirDate, offsetSec: forecastOffsetSec } = computeForecastAirDate(
    Date.now(),
    rawLeadSec,
    70,
    12,
  );

  const picked = opts.forcedEpisodeId && EP_BY_ID.get(opts.forcedEpisodeId)
    ? {
        episode: EP_BY_ID.get(opts.forcedEpisodeId)!,
        port: PORT_BY_ID.get(EP_BY_ID.get(opts.forcedEpisodeId)!.portId) || CRUISE_PORTS[0]!,
      }
    : scheduler.peekNextEpisode(forecastedAirDate, opts.preferredFormat);

  const { episode: rawEp, port } = picked;
  const clock = getCruiseClockContext(forecastedAirDate, port);
  const weather = await fetchLivePortWeather(port);
  const recentCallbacks = scheduler.getRecentCallbacks(4);
  const ts = Date.now();
  const idPrefix = opts.priorityPrefix || String(seq).padStart(6, '0');
  const id = `${idPrefix}-talk-cruise-${rawEp.code.toLowerCase()}-${ts}`;
  const workDir = join(deps.tmpDir, `cruise-${rawEp.code.toLowerCase()}-${ts}`);
  await mkdir(workDir, { recursive: true });

  const resolveHost = (name: string, fallbackName: string): { name: string; voice: string } => {
    if (name.toLowerCase() === 'larry') return { name: 'Larry', voice: deps.larryVoice };
    const hit = deps.hostVoices[name] || deps.hostVoices[fallbackName];
    if (hit) return { name: hit.name, voice: hit.voice };
    const first = Object.values(deps.hostVoices)[0];
    return first ? { name: first.name, voice: first.voice } : { name: 'Devon', voice: 'paul' };
  };

  // Permanent Team Member Fred Nix: automatically joins EVERY other segment aboard the ship
  // ALWAYS cast as primary co-lead (never buried as a minor cameo!) so Fred owns 45-55% of his episodes!
  // On 2-guest beginner-vs-expert showdowns (OC-181..200), defer Fred by 1 episode so neither guest is dropped.
  let includeFred = false;
  const isTwoGuestShowdown = rawEp.format === 'beginner-vs-expert' && Boolean(rawEp.guestName && rawEp.guestAccentVoice?.includes('|'));
  if (deps.fredCrewScheduler && !isTwoGuestShowdown) {
    await deps.fredCrewScheduler.load();
    includeFred = deps.fredCrewScheduler.isCrewDropDue();
  }

  const h1 = resolveHost(rawEp.hosts[0] || 'Devon', 'Devon');
  const h2 = resolveHost(rawEp.hosts[1] || 'Maya', 'Maya');
  const h2IsLarry = h2.name.toLowerCase() === 'larry' || rawEp.includesLarryStarlink;
  const replacedHostName = includeFred && !h2IsLarry ? h2.name : '';
  const ep = includeFred && replacedHostName ? rewriteEpisodeForFredCoLead(rawEp, replacedHostName) : rawEp;

  const toTag = (name: string, fallback: string) =>
    name.split(/\s+/)[0]!.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || fallback;

  // Dynamic 3-speaker casting using REAL UPPERCASE SPEAKER NAMES (e.g. MARCUS:, FRED:, BENSON:)
  // instead of opaque HOST1:/HOST2: tags so the LLM NEVER swaps or misaddresses speakers!
  let slot1 = { tag: toTag(h1.name, 'HOST1'), name: h1.name, voice: h1.voice, role: 'SS Omarchy host on deck' };
  let slot2 = includeFred
    ? {
        tag: 'FRED',
        name: FRED_CREW_HOST_INFO.name,
        voice: FRED_CREW_HOST_INFO.voice,
        role: FRED_CREW_HOST_INFO.role,
      }
    : {
        tag: toTag(h2.name, 'HOST2'),
        name: h2.name,
        voice: h2.voice,
        role: ep.includesLarryStarlink
          ? 'Furious Larry dialing in over Starlink from Atlanta'
          : 'SS Omarchy co-host',
      };
  let slot3: { tag: string; name: string; voice: string; role: string } | undefined;

  if (includeFred && h2IsLarry) {
    // On roast-larry Starlink check-ins, keep Larry as slot3 calling from Atlanta while Fred + slot1 host ON DECK!
    slot3 = {
      tag: 'LARRY',
      name: 'Larry (Atlanta Starlink)',
      voice: deps.larryVoice,
      role: 'Furious Larry dialing in over Starlink from Atlanta because Fred and all 8 hosts sailed off on the never-ending cruise without him',
    };
  } else if (!includeFred && ep.format === 'beginner-vs-expert' && ep.guestName && ep.guestAccentVoice?.includes('|')) {
    const [bName, eName] = ep.guestName.split(/\s+vs\s+/i);
    const [bVoice, eVoice] = ep.guestAccentVoice.split('|');
    const bn = (bName || 'Guest Rookie').trim();
    const en = (eName || 'Guest Expert').trim();
    slot2 = {
      tag: toTag(bn, 'GUEST1'),
      name: bn,
      voice: (bVoice || port.accentVoiceF).trim(),
      role: 'Omarchy Beginner passenger onstage',
    };
    slot3 = {
      tag: toTag(en, 'GUEST2'),
      name: en,
      voice: (eVoice || port.accentVoiceM).trim(),
      role: 'Seasoned Omarchy Expert passenger onstage',
    };
  } else if (ep.guestName && ep.guestAccentVoice && !ep.guestAccentVoice.includes('|')) {
    slot3 = {
      tag: toTag(ep.guestName, 'GUEST1'),
      name: ep.guestName,
      voice: ep.guestAccentVoice,
      role: ep.guestRole || `Local ${port.city} Omarchy guest`,
    };
  } else if (ep.gimmickType === 'angry-larry-hijack' && !ep.includesLarryStarlink) {
    slot3 = {
      tag: 'LARRY',
      name: 'Larry (Atlanta Starlink)',
      voice: deps.larryVoice,
      role: 'Furious Larry breaking in uninvited over Starlink from Atlanta because he was left behind alone',
    };
  } else if (ep.parodyCeleb) {
    const cName = ep.parodyCeleb.name.split(' (')[0]!;
    slot3 = {
      tag: toTag(cName, 'GUEST1'),
      name: cName,
      voice: ep.parodyCeleb.accentVoice,
      role: `Parody tech celeb (${ep.parodyCeleb.basedOn}) crashing the deck broadcast`,
    };
  } else if (ep.drunkCrasher) {
    slot3 = {
      tag: toTag(ep.drunkCrasher.name, 'GUEST1'),
      name: ep.drunkCrasher.name,
      voice: 'cruise_dj_hype',
      role: `Loud over-served cruise passenger (${ep.drunkCrasher.vibe}) grabbing the live mic`,
    };
  }

  // Ensure distinct tags even if two speakers share a first word
  if (slot2.tag === slot1.tag) slot2.tag = 'HOST2';
  if (slot3 && (slot3.tag === slot1.tag || slot3.tag === slot2.tag)) slot3.tag = 'GUEST1';

  const [musicTrack, newsBrief] = await Promise.all([
    ep.playsOmarchyMusic && deps.pickOmarchyMusicTrack
      ? deps.pickOmarchyMusicTrack().catch(() => null)
      : Promise.resolve(null),
    deps.fetchOmarchyNewsBrief ? deps.fetchOmarchyNewsBrief().catch(() => null) : Promise.resolve(null),
  ]);

  console.log(
    `[omarchy-cruise] Building ${ep.code}${includeFred ? ' [+FRED ElevenLabs v4]' : ''}${newsBrief ? ` [News: ${newsBrief.title.slice(0, 48)}]` : ''} (${ep.format} | ${ep.gimmickType} | Arc ${ep.storyArcId} Ch.${ep.storyArcChapter} @ ${port.city}, air=+${forecastOffsetSec}s -> ${clock.portLocalLabel}, ${weather.tempF}F ${weather.condition}): ${ep.title}`,
  );

  const hostList = [slot1.name, slot2.name, ...(slot3 ? [slot3.name] : [])];
  const castHasLarry = hostList.some((n) => (n.trim().split(/\s+/)[0] || '').toLowerCase() === 'larry');
  const beatGimmickCue =
    ep.gimmickType === 'angry-larry-hijack' && !castHasLarry
      ? `SHIP JUMBOTRON PRANK FROM ATLANTA: Angry Larry is NOT on the mic — instead he remotely flashes a petty green gecko banner on the Deck 12 Jumbotron mocking their ${port.city} paradise.`
      : ep.gimmickCue;
  const beatSheet = await planSegmentBeatSheet({
    format: 'talk',
    title: ep.title,
    hosts: hostList,
    angle: `${ep.premise} Local time: ${clock.portLocalLabel}. Weather: ${weather.spokenSummary}. Gimmick: ${beatGimmickCue}`,
    facts: [
      `Location: ${ep.deckLocation} in ${port.city}, ${port.country}. Weather: ${weather.spokenSummary}.`,
      `Story Arc (${ep.storyArcTitle}): ${ep.storyArcMilestone}`,
      ...ep.keyBeats,
      `Takeaway: ${ep.teachingTakeaway}`,
    ],
    avoid: [
      'Never use stage directions in parentheses or asterisks',
      'Never repeat cliché openers like "welcome back to nix fm" or "it is not just X"',
    ],
    ollamaChat: deps.ollamaChat,
  }).catch(() => null);

  const { system, user } = buildCruisePrompt(
    ep,
    port,
    clock,
    { slot1, slot2, slot3 },
    {
      weather,
      recentCallbacks,
      musicTrackTitle: musicTrack ? `${musicTrack.title} by ${musicTrack.artist}` : undefined,
      beatSheetBlock: beatSheet ? formatBeatSheetForPrompt(beatSheet) : '',
      newsBrief,
      includesFred: includeFred,
      voyageNumber: scheduler.getState().voyageNumber,
    },
  );

  const rawScript = await deps.ollamaChat(
    system,
    user,
    1700,
    {
      temperature: ep.overServedHosts.length > 0 || ep.gimmickType === 'drunk-passenger-crash' ? 0.86 : 0.78,
      stageLabel: `SS Omarchy ${ep.code} (${port.city})`,
    },
  );

  const rawLines = rawScript.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const items: Array<{ kind: 'turn'; turn: ParsedCruiseTurn } | { kind: 'music' }> = [];
  let hasMusicDrop = false;

  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const speakerMap: Array<{ re: RegExp; slot: ParsedCruiseTurn['slot']; name: string; voice: string; speaker: 'host1' | 'host2'; partner: string }> = [
    {
      re: new RegExp(`^(?:\\*{0,2})(?:${esc(slot1.tag)}|HOST\\s*1|${esc(slot1.name)})(?:\\*{0,2})\\s*:\\s*(.+)$`, 'i'),
      slot: 'HOST1',
      name: slot1.name,
      voice: slot1.voice,
      speaker: 'host1',
      partner: slot2.name,
    },
    {
      re: new RegExp(`^(?:\\*{0,2})(?:${esc(slot2.tag)}|HOST\\s*2|${esc(slot2.name)})(?:\\*{0,2})\\s*:\\s*(.+)$`, 'i'),
      slot: 'HOST2',
      name: slot2.name,
      voice: slot2.voice,
      speaker: 'host2',
      partner: slot1.name,
    },
    ...(slot3
      ? [
          {
            re: new RegExp(
              `^(?:\\*{0,2})(?:${esc(slot3.tag)}|GUEST\\s*[12]|${esc(slot3.name)}|${esc(slot3.name.split(' ')[0]!)})(?:\\*{0,2})\\s*:\\s*(.+)$`,
              'i',
            ),
            slot: 'GUEST1' as const,
            name: slot3.name,
            voice: slot3.voice,
            speaker: 'host2' as const,
            partner: slot1.name,
          },
        ]
      : []),
  ];

  for (const line of rawLines) {
    if (/^\[?MUSIC[_\s-]?DROP\]?$/i.test(line) && musicTrack && !hasMusicDrop) {
      items.push({ kind: 'music' });
      hasMusicDrop = true;
      continue;
    }
    for (const sp of speakerMap) {
      const m = sp.re.exec(line);
      if (m?.[1]) {
        const sanitized = sanitizeCruiseSpokenLine(m[1], hostList);
        const identitySafe = guardCruiseSpeakerIdentity(sanitized, sp.name, sp.partner, replacedHostName, hostList);
        const fredSafe = isFredVoice(sp.voice) ? sanitizeFredSpokenLine(identitySafe) : identitySafe;
        const cleaned = deps.scrubPrices(fredSafe);
        if (cleaned.length >= 6) {
          items.push({
            kind: 'turn',
            turn: { slot: sp.slot, name: sp.name, voice: sp.voice, speaker: sp.speaker, text: cleaned },
          });
        }
        break;
      }
    }
  }

  const turnItems = items.filter((x) => x.kind === 'turn');
  if (turnItems.length < 4) {
    items.length = 0;
    items.push(
      { kind: 'turn', turn: { slot: 'HOST1', name: slot1.name, voice: slot1.voice, speaker: 'host1', text: cleanDisplay(ep.openingHook) } },
      { kind: 'turn', turn: { slot: 'HOST2', name: slot2.name, voice: slot2.voice, speaker: 'host2', text: cleanDisplay(`${ep.keyBeats[0]}. ${ep.larryRoastLine}`) } },
      ...(slot3 ? [{ kind: 'turn' as const, turn: { slot: slot3.tag, name: slot3.name, voice: slot3.voice, speaker: 'host2' as const, text: cleanDisplay(`${ep.keyBeats[1]}. ${ep.teachingTakeaway}`) } }] : []),
      { kind: 'turn', turn: { slot: 'HOST1', name: slot1.name, voice: slot1.voice, speaker: 'host1', text: cleanDisplay(`${ep.keyBeats[2]}. Live from ${port.city} where it is ${weather.tempF} degrees!`) } },
    );
  }

  if (musicTrack && !hasMusicDrop && items.length >= 4) {
    items.splice(Math.floor(items.length / 2), 0, { kind: 'music' });
  }

  // Paint bespoke CRUISE-THEME harbor artwork in parallel with TTS!
  const artPromise = deps.generateArt
    ? deps.generateArt({
        segmentId: id,
        title: ep.title,
        subtitle: `SS Omarchy · ${port.city}, ${port.country} · ${weather.tempF}F ${weather.condition}`,
        topicSummary: `${ep.artScenePrompt}, ${weather.condition}, ${clock.isPortLateNight ? 'moonlit glowing cruise ship night deck' : 'sunlit turquoise ocean horizon'}`,
        sourceUrl: 'https://radio.nixfred.com',
        landmarkName: `SS OMARCHY · ${port.city.toUpperCase()}`,
        hosts: hostList,
        kind: 'cruise',
      }).catch(() => null)
    : Promise.resolve(null);

  const wavPieces: string[] = [];
  const timeline: TranscriptLine[] = [];
  let cursorSec = 0;
  let pieceIdx = 0;
  const TURN_GAP_SEC = 0.15;

  try {
    // Generate a clean 150ms stereo breathing gap between spoken turns so consecutive speakers
    // never step on each other's final consonant and Control Wall transcript timing stays exact.
    const gapWav = join(workDir, 'turn-gap.wav');
    const gapRes = await deps.runCmd([
      'ffmpeg', '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-t', String(TURN_GAP_SEC),
      '-c:a', 'pcm_s16le',
      gapWav,
    ]);
    const hasGapWav = gapRes.code === 0;

    // Pre-batch all hex-tts-eligible turns (Fred + all 9 core hosts) in ONE GPU call (~0.52x RTF!)
    const cruiseBatchJobs: Array<{ itemIdx: number; text: string; voice: string; outWav: string }> = [];
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx]!;
      if (it.kind === 'turn') {
        const turnText = isFredVoice(it.turn.voice) ? sanitizeFredSpokenLine(it.turn.text) : it.turn.text;
        cruiseBatchJobs.push({
          itemIdx: idx,
          text: turnText,
          voice: it.turn.voice,
          outWav: join(workDir, `cruise-batch-${String(idx).padStart(3, '0')}.wav`),
        });
      }
    }
    const cruiseBatched = deps.synthesizeTurnsBatch
      ? await deps.synthesizeTurnsBatch(cruiseBatchJobs)
      : new Map<number, number>();
    const cruisePreByItem = new Map<number, { wav: string; dur: number }>();
    for (let j = 0; j < cruiseBatchJobs.length; j++) {
      const d = cruiseBatched.get(j);
      if (d && d > 0.1) {
        cruisePreByItem.set(cruiseBatchJobs[j]!.itemIdx, { wav: cruiseBatchJobs[j]!.outWav, dur: d });
      }
    }

    for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
      const item = items[itemIdx]!;
      if (item.kind === 'music' && musicTrack) {
        const musicWav = join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}-music.wav`);
        const clipRes = await deps.runCmd([
          'ffmpeg', '-y', '-ss', '18', '-t', '11', '-i', musicTrack.path,
          '-af', 'aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo,afade=t=in:st=0:d=0.6,afade=t=out:st=9.8:d=1.2,volume=0.82',
          musicWav,
        ]);
        if (clipRes.code === 0) {
          if (wavPieces.length > 0 && hasGapWav) {
            wavPieces.push(gapWav);
            cursorSec += TURN_GAP_SEC;
          }
          const dur = await deps.probeDuration(musicWav).catch(() => 11);
          wavPieces.push(musicWav);
          timeline.push({
            speaker: 'host2',
            name: `DJ · ${musicTrack.title}`,
            text: `Spinning live on SS Omarchy Deck 12: "${musicTrack.title}" by ${musicTrack.artist} (Official Omarchy Radio)`,
            startSec: Number(cursorSec.toFixed(2)),
            endSec: Number((cursorSec + dur).toFixed(2)),
          });
          cursorSec += dur;
        }
        continue;
      }
      if (item.kind !== 'turn') continue;
      const pre = cruisePreByItem.get(itemIdx);
      const wavPath = pre ? pre.wav : join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}.wav`);
      const turnText = isFredVoice(item.turn.voice) ? sanitizeFredSpokenLine(item.turn.text) : item.turn.text;
      const dur = pre ? pre.dur : await deps.synthesizeTurn(turnText, item.turn.voice, wavPath);
      if (dur > 0.1) {
        const normWav = join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}-st.wav`);
        // Apply per-voice studio booth EQ + Kokoro de-buzz smoothing + subtle stereo console panning
        // (fred_elevenlabs stays pan-only on its already-calibrated close-mic chain — zero double-EQ!)
        const panFilter =
          item.turn.speaker === 'host1'
            ? 'pan=stereo|c0=0.54*c0|c1=0.46*c0'
            : 'pan=stereo|c0=0.46*c0|c1=0.54*c0';
        const boothAf = `${getHostBoothEqFilter(item.turn.voice, panFilter)},aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo`;
        const nr = await deps.runCmd([
          'ffmpeg', '-y', '-i', wavPath,
          '-af', boothAf,
          normWav,
        ]);
        let finalTurnWav = nr.code === 0 ? normWav : '';
        if (!finalTurnWav) {
          // Never push raw 24kHz mono into 44.1kHz stereo concat.txt — attempt resample-only fallback first
          const fb = await deps.runCmd([
            'ffmpeg', '-y', '-i', wavPath,
            '-af', 'aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
            normWav,
          ]);
          if (fb.code === 0) finalTurnWav = normWav;
        }
        if (!finalTurnWav) {
          console.warn(`[omarchy-cruise] Skipping turn ${item.turn.name}: resample to 44.1kHz stereo failed`);
          continue;
        }
        if (wavPieces.length > 0 && hasGapWav) {
          wavPieces.push(gapWav);
          cursorSec += TURN_GAP_SEC;
        }
        wavPieces.push(finalTurnWav);
        timeline.push({
          speaker: item.turn.speaker,
          name: item.turn.name,
          text: turnText,
          startSec: Number(cursorSec.toFixed(2)),
          endSec: Number((cursorSec + dur).toFixed(2)),
        });
        cursorSec += dur;
      }
    }

    if (wavPieces.length === 0) {
      throw new Error(`No audio pieces rendered for Omarchy Cruise ${ep.code}`);
    }

    const concatList = join(workDir, 'concat.txt');
    await writeFile(concatList, wavPieces.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const outMp3 = join(outDir, `${id}.mp3`);
    const stagedMp3 = join(workDir, `${id}.mp3`);
    // Append a clean 0.95s trailing studio breath AFTER loudnorm so Liquidsoap EOF / incoming
    // Official Omarchy Radio music bumpers NEVER clip a host's or Fred's final sign-off!
    const enc = await deps.runCmd([
      'ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', concatList,
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,apad=pad_dur=0.95',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      '-f', 'mp3',
      stagedMp3,
    ]);
    if (enc.code !== 0) {
      throw new Error(`Omarchy Cruise ffmpeg stitch failed: ${enc.stderr.slice(-240)}`);
    }
    await rename(stagedMp3, outMp3);
    const [durationSec, artRes] = await Promise.all([
      deps.probeDuration(outMp3).catch(() => cursorSec),
      artPromise,
    ]);

    const meta: SegmentMeta = {
      id,
      seq,
      type: 'talk',
      title: includeFred ? `${ep.title} (With Fred Nix)` : ep.title,
      subtitle: `SS Omarchy ${ep.code} · ${port.city} (${weather.tempF}°F, ${clock.portLocalLabel.split(' local')[0]}) · ${hostList.join(' & ')}${newsBrief ? ` · News: ${newsBrief.title.slice(0, 48)}` : ''}`,
      sourceUrl: newsBrief?.sourceUrl || 'https://radio.nixfred.com',
      sourceLabel: newsBrief ? `${newsBrief.sourceLabel} · SS Omarchy ${port.city}` : `SS Omarchy · ${port.city} (${weather.tempF}°F)`,
      durationSec: Number(durationSec.toFixed(1)),
      audioPath: outMp3,
      createdAt: new Date().toISOString(),
      ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
      hosts: [
        { name: slot1.name, voice: slot1.voice, role: slot1.role },
        { name: slot2.name, voice: slot2.voice, role: slot2.role },
        ...(slot3 ? [{ name: slot3.name, voice: slot3.voice, role: slot3.role }] : []),
      ],
      lines: timeline,
    };

    await writeFileAtomic(join(outDir, `${id}.json`), JSON.stringify(meta, null, 2));
    if (opts.recordState !== false) {
      await scheduler.recordCompleted(ep.id);
      if (deps.fredCrewScheduler) {
        if (includeFred) {
          await deps.fredCrewScheduler.recordAppearance('cruise', meta.title);
          console.log(`[fred-crew] Permanent every-3-segments Fred Nix appearance recorded on ${ep.code}`);
        } else {
          await deps.fredCrewScheduler.recordOtherSegment();
        }
      }
    }
    console.log(
      `[omarchy-cruise] READY ${ep.code} ${id} (${durationSec.toFixed(1)}s, ${timeline.length} turns, port=${port.city}, ${weather.tempF}F) — ${ep.title}`,
    );
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
