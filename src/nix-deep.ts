// NIX/FM Season 3 Permanent Submarine Engine: "NIX-DEEP 1 - ABYSSAL RESEARCH SUBMARINE"
// 500 unique interconnected episodes (ND-001..ND-500), 10 story arcs, 6 hull compartments,
// 16 live 90-minute subsea cable/trench patrol zones, 15 deterministic $0 FFmpeg sonar &
// submarine DSP SFX gimmicks, 1.8s acoustic Hydrophone framing for salty Azores Surface-Barge
// Larry, and bubbly Dive-Helmet bandpass EQ for Devon's flooded sea-chest repairs.
//
// Episodes ND-001 through ND-010 use Larry:Prime's hand-written verbatim premiere scripts
// (src/nix-deep-premiere.ts) strictly in order 1 -> 10 and auto-save to Broadcast Library!

import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FRED_CREW_HOST_INFO,
  type FredCrewScheduler,
  isFredVoice,
  isFredVoiceEnabled,
  sanitizeFredSpokenLine,
} from './fred-voice.ts';
import { isHexTtsEnabled, isHexTtsVoice, synthesizeHexTtsBatch } from './hex-tts.ts';
import {
  SUB_CAST,
  SUB_PREMIERE_SCRIPTS,
  type SubHostKey,
  type SubPremiereEpisodeScript,
  type SubseaSfxKind,
} from './nix-deep-premiere.ts';
import { guardCruiseSpeakerIdentity } from './omarchy-cruise.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { cleanDisplay } from './pronunciation.ts';
import { getActiveSeasonNumber } from './season-engine.ts';
import type { SegmentArtEngine } from './segment-art.ts';
import { renderSfxWav, type SfxKind } from './sfx-library.ts';
import { getHostBoothEqFilter } from './studio-mix.ts';
import {
  formatSourceLabelForUrl,
  resolveArtworkSourceFromScript,
  verifyStorySourceUrl,
} from './urlguard.ts';

export interface SubModuleSpec {
  id: string;
  name: string;
  vibe: string;
  owner: string;
}

export interface SubSectorSpec {
  id: string;
  idx: number;
  name: string;
  region: string;
  lat: number;
  lon: number;
  relay: string;
  guestVoice: string;
}

export interface SubArcSpec {
  id: number;
  title: string;
  summary: string;
}

export interface SubEpisodeSpec {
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
  gimmickSfx: SubseaSfxKind | SfxKind;
  gimmickCue: string;
  submarineProp: string;
  premise: string;
  openingHook: string;
  teachingTakeaway: string;
  parodyCeleb: { name: string; basedOn: string; voice: string; vibe: string } | null;
  relayGuest: { name: string; role: string; voice: string } | null;
  playsOmarchyMusic: boolean;
  diveHelmetHost: string | null;
}

interface SubCatalogFile {
  version: number;
  season: number;
  stationName: string;
  aesthetic: string;
  auctionLot: string;
  modules: SubModuleSpec[];
  sectors: SubSectorSpec[];
  arcs: SubArcSpec[];
  episodes: SubEpisodeSpec[];
}

const CATALOG_PATH = join(import.meta.dir, '..', 'data', 'nix-deep-500.json');
const CATALOG: SubCatalogFile = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as SubCatalogFile;

export const SUB_MODULES: SubModuleSpec[] = CATALOG.modules;
export const SUB_SECTORS: SubSectorSpec[] = CATALOG.sectors;
export const SUB_ARCS: SubArcSpec[] = CATALOG.arcs;
export const SUB_EPISODES: SubEpisodeSpec[] = CATALOG.episodes;

const MODULE_BY_ID = new Map(SUB_MODULES.map((m) => [m.id, m]));
const SECTOR_BY_IDX = new Map(SUB_SECTORS.map((s) => [s.idx, s]));
const ARC_BY_ID = new Map(SUB_ARCS.map((a) => [a.id, a]));
const EP_BY_ID = new Map(SUB_EPISODES.map((e) => [e.id, e]));

export const SUB_FRED_PERSONA_BLOCK = `FRED NIX (ON BOARD NIX-DEEP 1 - MANDATORY RULES):
- Fred Nix is ALWAYS speaking in FIRST PERSON ("I", "my", "we") right inside the Conning Tower of NIX-DEEP 1 alongside all 8 human hosts.
- ZERO profanity for Fred, ever. Warm, sharp, pragmatic bare-metal infrastructure architect who bought a 1986 Cold-War research submarine for $19,500 because 4C ocean water beats cloud GPU bills.
- Never put Fred back in Atlanta or in orbit; ONLY salty Larry is stuck topside on the rolling Azores Starlink barge!`;

// 24 distinct rotating surface-barge Larry grievances so Larry NEVER repeats one stale cliché!
export const LARRY_BARGE_GRIEVANCES: readonly string[] = [
  'three bold Azores seagulls trying to unbolt the surface Starlink tripod',
  'holding the pressurized espresso drop-pod hostage until Stuart closes Jira ticket SUB-104',
  'six-foot North Atlantic chop soaking his mechanical keyboard under a tarp',
  'Devon routing mineral-oil pump telemetry over the same VLAN as the barge coffee maker',
  'Marcus secretly renting out the dry escape trunk for $75,000 a night without splitting commissions',
  'a Portuguese harbor patrol boat asking why a wooden barge has enterprise dual-homed fiber',
  'Claire rotating the snorkel-valve YubiKey while he is literally holding the spare air hose',
  'salt spray corroding his third Ethernet coupler since Tuesday morning',
  'Maya filing a seventeen-point typography critique of the 1986 brass depth dial',
  'Vera 40 Hz Ballast Tank synth drops making his lawn chair vibrate across the wooden deck',
  'having to lower eighty tins of emergency Azores sardines down the tether winch by hand',
  'an automated maritime buoy billing the surface barge for excessive abyssal subwoofer bleed',
  'Nora keeping the aft hydrophone channel open at 3:00 AM waiting for three 1994 clicks',
  'watching everyone enjoy dead-calm 11,000-foot water while he wears two rain ponchos',
  'finding out the auctioneer threw in forty crates of 1986 mystery crackers and left them on his barge',
  'Stuart insisting on British tea intervals while the surface umbilical winch squeaks in the wind',
  'a passing cargo freighter waking him up with a foghorn louder than Vera synth rack',
  'someone labeling the primary Starlink breaker switch "DO NOT BREATHE NEAR THIS"',
  'having to manually grease the steel umbilical pulley during a squall while Fred brags about 18C GPUs',
  'Anna turning his seasickness status into a live community poll on NixFM.com',
  'a curious bottlenose dolphin bumping his floating solar battery pontoon',
  'catching Devon trying to passively sniff MAREA cable timing packets from two miles down',
  'the Azores dockyard sending a handwritten invoice for "unexplained green underwater glow"',
  'realizing he missed hatch-lock by nine seconds and somehow ended up chief barge quartermaster',
];

export function pickLarryBargeGrievance(epNum: number, patrolCycle = 1): string {
  const idx = Math.abs(epNum * 7 + patrolCycle * 13) % LARRY_BARGE_GRIEVANCES.length;
  return LARRY_BARGE_GRIEVANCES[idx]!;
}

export function isNixDeepSeason3Enabled(env: Record<string, string | undefined> = process.env): boolean {
  return getActiveSeasonNumber(env) === 3;
}

export interface SubseaPatrolClockContext {
  patrolMinute: number; // 0..89
  patrolNumberToday: number; // 1..16
  isSilentRunning: boolean;
  phaseLabel: string;
  sector: SubSectorSpec;
  depthFeet: number;
  pressurePsi: number;
  waterTempC: number;
  liveCityShoutout: string;
  utcClockSpoken: string;
}

export function getSubseaPatrolClockContext(now = new Date(), liveCities: string[] = []): SubseaPatrolClockContext {
  const totalMinUtc = now.getUTCHours() * 60 + now.getUTCMinutes();
  const patrolMinute = totalMinUtc % 90;
  const patrolNumberToday = Math.floor(totalMinUtc / 90) + 1;
  const sectorIdx = Math.floor((patrolMinute / 90) * SUB_SECTORS.length) % SUB_SECTORS.length;
  const sector = SECTOR_BY_IDX.get(sectorIdx) || SUB_SECTORS[0]!;
  const isSilentRunning = patrolMinute >= 58 && patrolMinute < 82;
  const depthFeet = 6400 + Math.round(Math.sin((patrolMinute / 90) * Math.PI) * 9800);
  const pressurePsi = Math.round(depthFeet * 0.445);
  const waterTempC = Number((4.4 - (depthFeet / 16200) * 1.4).toFixed(1));
  const phaseLabel = isSilentRunning
    ? `Silent Running Trench Glide (minute ${patrolMinute} of 90)`
    : `Active Sonar Patrol #${patrolNumberToday} of 16 today (minute ${patrolMinute} of 90)`;

  const cleanCities = liveCities.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 4);
  const liveCityShoutout = cleanCities.length
    ? `Active NixFM.com listeners topside right now: ${cleanCities.join(', ')}`
    : `Cruising ${depthFeet.toLocaleString()} ft beneath ${sector.region} (${sector.relay})`;

  const hh = now.getUTCHours();
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  const utcClockSpoken = `${String(hh).padStart(2, '0')}:${mm} UTC`;

  return {
    patrolMinute,
    patrolNumberToday,
    isSilentRunning,
    phaseLabel,
    sector,
    depthFeet,
    pressurePsi,
    waterTempC,
    liveCityShoutout,
    utcClockSpoken,
  };
}

export interface NixDeepState {
  patrolCycle: number;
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

const DEFAULT_STATE: NixDeepState = {
  patrolCycle: 1,
  totalProduced: 0,
  airedIds: [],
  lastEpisodeId: null,
  lastFormat: null,
  recentCallbacks: [],
  savedLibraryCodes: [],
  recentHumanHosts: [],
  updatedAt: new Date(0).toISOString(),
};

export class NixDeepScheduler {
  private readonly statePath: string;
  private state: NixDeepState = { ...DEFAULT_STATE };

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'nix-deep-state.json');
  }

  async load(): Promise<NixDeepState> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<NixDeepState>;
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

  getState(): NixDeepState {
    return this.state;
  }

  peekNextEpisode(now = new Date(), liveCities: string[] = []): { episode: SubEpisodeSpec; clock: SubseaPatrolClockContext } {
    const aired = new Set(this.state.airedIds);
    const clock = getSubseaPatrolClockContext(now, liveCities);

    // STRICT SEQUENTIAL LOCK for the 10 Premiere Episodes (ND-001 through ND-010):
    // Guarantees the 5-part Launch/Dive Arc + first 5 abyssal episodes ALWAYS air 1 -> 10 in exact order!
    for (let n = 1; n <= 10; n++) {
      const premId = `nd-${String(n).padStart(3, '0')}`;
      if (!aired.has(premId)) {
        const ep = EP_BY_ID.get(premId);
        if (ep) return { episode: ep, clock };
      }
    }

    let remaining = SUB_EPISODES.filter((e) => e.epNum > 10 && !aired.has(e.id));
    if (remaining.length === 0) {
      remaining = SUB_EPISODES.filter((e) => e.epNum > 5);
    }

    const nextArcId = Math.min(...remaining.map((e) => e.arcId));
    const arcPool = remaining.filter((e) => e.arcId === nextArcId);
    const lastFormat = this.state.lastFormat || '';
    const scored = arcPool.map((ep) => {
      let score = 0;
      if (ep.format !== lastFormat) score += 20;
      if (ep.sectorIdx === clock.sector.idx) score += 12;
      score -= ep.arcChapter * 0.05;
      return { ep, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return { episode: scored[0]!.ep, clock };
  }

  async recordCompleted(epId: string, savedToLibrary = false, humanHostsUsed: string[] = []): Promise<void> {
    const ep = EP_BY_ID.get(epId);
    if (!ep) return;
    if (!this.state.airedIds.includes(epId)) {
      this.state.airedIds.push(epId);
    }
    this.state.totalProduced += 1;
    this.state.lastEpisodeId = epId;
    this.state.lastFormat = ep.format;
    const mod = MODULE_BY_ID.get(ep.moduleId);
    this.state.recentCallbacks.push({
      code: ep.code,
      title: ep.title,
      arcTitle: ep.arcTitle,
      gimmickType: ep.gimmickType,
      moduleName: mod?.name || 'Conning Tower',
      airedAt: new Date().toISOString(),
    });
    if (this.state.recentCallbacks.length > 12) {
      this.state.recentCallbacks = this.state.recentCallbacks.slice(-12);
    }
    if (savedToLibrary && !this.state.savedLibraryCodes.includes(ep.code)) {
      this.state.savedLibraryCodes.push(ep.code);
    }
    if (humanHostsUsed.length > 0) {
      this.state.recentHumanHosts = [...this.state.recentHumanHosts, ...humanHostsUsed].slice(-24);
    }
    if (this.state.airedIds.length >= SUB_EPISODES.length) {
      this.state.patrolCycle += 1;
      this.state.airedIds = SUB_EPISODES.filter((e) => e.epNum <= 10).map((e) => e.id);
      console.log(`[nix-deep] Completed all 500 abyssal episodes! Entering Patrol Cycle #${this.state.patrolCycle}!`);
    }
    await this.save();
  }
}

// Crisp underwater-radio hydrophone EQ for Surface-Barge Larry + Dive-Helmet Devon:
// Keeps unmistakable acoustic-link character WITHOUT losing 7 dB of loudness; paired with
// per-turn loudnorm=I=-16.0 so narrowband voices sit dead-even beside full-band studio hosts!
export const HYDROPHONE_LARRY_AF =
  'highpass=f=320,lowpass=f=3100,equalizer=f=1400:t=q:w=1.2:g=2.4,aecho=0.85:0.78:32:0.18,acompressor=threshold=-20dB:ratio=2.8:attack=6:release=90';

export const DIVE_HELMET_AF =
  'highpass=f=300,lowpass=f=2900,equalizer=f=1150:t=q:w=1.2:g=2.5,aecho=0.82:0.75:30:0.18,acompressor=threshold=-20dB:ratio=2.8:attack=6:release=85';

type RunCmdFn = (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

const SUBSEA_SFX_SET = new Set<string>([
  'SONAR_PING',
  'DIVE_KLAXON',
  'HULL_CREAK',
  'TORPEDO_LAUNCH',
  'BALLAST_FLOOD',
  'WHALE_SONG',
  'PIPE_DRIP',
  'PERISCOPE_WHINE',
  'UMBILICAL_TWANG',
  'REPEATER_THREE_CLICK',
  'ESCAPE_HATCH_KNOCK',
  'EMERGENCY_BLOW',
]);

export function isSubseaSfx(name: string): name is SubseaSfxKind {
  return SUBSEA_SFX_SET.has(name);
}

/**
 * Synthesizes deterministic $0 submarine & sonar DSP WAV cues cleanly via FFmpeg lavfi.
 * Every cue returns its approximate duration in seconds (0 on failure).
 */
export async function renderSubseaSfxWav(sfx: SubseaSfxKind, outWav: string, runCmd: RunCmdFn): Promise<number> {
  const specs: Record<SubseaSfxKind, { dur: number; input: string; af: string }> = {
    SONAR_PING: {
      dur: 1.65,
      input: "aevalsrc='0.45*sin(2*PI*1400*t)*exp(-4.2*t)+0.16*sin(2*PI*1400*(t-0.42))*exp(-4.8*max(0,t-0.42))*gte(t,0.42)+0.08*sin(2*PI*1394*(t-0.84))*exp(-5.0*max(0,t-0.84))*gte(t,0.84)':s=44100:d=1.65",
      af: 'highpass=f=600,lowpass=f=3200,afade=t=in:st=0:d=0.008,afade=t=out:st=1.45:d=0.20,volume=-4dB',
    },
    DIVE_KLAXON: {
      dur: 1.45,
      input: "aevalsrc='0.42*sin(2*PI*(380-150*mod(t,0.72))*t)+0.22*sin(2*PI*(760-300*mod(t,0.72))*t)':s=44100:d=1.45",
      af: 'highpass=f=180,lowpass=f=2400,afade=t=in:st=0:d=0.02,afade=t=out:st=1.30:d=0.15,volume=-7dB',
    },
    HULL_CREAK: {
      dur: 1.35,
      input: "aevalsrc='0.55*sin(2*PI*(58+12*sin(2*PI*2.2*t))*t)*exp(-1.5*t)+0.35*sin(2*PI*920*t)*exp(-38*max(0,t-0.65))*gte(t,0.65)':s=44100:d=1.35",
      af: 'lowpass=f=1800,afade=t=in:st=0:d=0.05,afade=t=out:st=1.15:d=0.20,volume=-4dB',
    },
    TORPEDO_LAUNCH: {
      dur: 1.3,
      input: 'anoisesrc=color=pink:amplitude=0.45:r=44100:d=1.3',
      af: 'lowpass=f=1100,highpass=f=90,afade=t=in:st=0:d=0.04,afade=t=out:st=0.85:d=0.45,aecho=0.8:0.7:65:0.35,volume=-4dB',
    },
    BALLAST_FLOOD: {
      dur: 1.5,
      input: 'anoisesrc=color=brown:amplitude=0.55:r=44100:d=1.5',
      af: 'lowpass=f=750,highpass=f=55,afade=t=in:st=0:d=0.12,afade=t=out:st=1.10:d=0.40,volume=-4dB',
    },
    WHALE_SONG: {
      dur: 2.1,
      input: "aevalsrc='0.40*sin(2*PI*(195+145*sin(PI*t/2.1))*t)+0.16*sin(2*PI*(390+290*sin(PI*t/2.1))*t)':s=44100:d=2.1",
      af: 'lowpass=f=1600,aecho=0.8:0.8:120:0.45,afade=t=in:st=0:d=0.25,afade=t=out:st=1.70:d=0.40,volume=-6dB',
    },
    PIPE_DRIP: {
      dur: 0.7,
      input: "aevalsrc='0.52*sin(2*PI*(1050+450*t)*t)*exp(-18*t)+0.32*sin(2*PI*(1080+420*max(0,t-0.34))*max(0,t-0.34))*exp(-18*max(0,t-0.34))*gte(t,0.34)':s=44100:d=0.7",
      af: 'highpass=f=500,lowpass=f=3200,aecho=0.7:0.6:35:0.25,volume=-4dB',
    },
    PERISCOPE_WHINE: {
      dur: 1.15,
      input: "aevalsrc='0.35*sin(2*PI*(240+280*t)*t)+0.18*sin(2*PI*(480+560*t)*t)':s=44100:d=1.15",
      af: 'lowpass=f=2200,afade=t=in:st=0:d=0.06,afade=t=out:st=0.95:d=0.20,volume=-7dB',
    },
    UMBILICAL_TWANG: {
      dur: 0.95,
      input: "aevalsrc='0.50*sin(2*PI*(110+95*exp(-6*t))*t)*exp(-3.4*t)':s=44100:d=0.95",
      af: 'highpass=f=70,lowpass=f=1800,afade=t=in:st=0:d=0.005,afade=t=out:st=0.75:d=0.20,volume=-5dB',
    },
    REPEATER_THREE_CLICK: {
      dur: 1.25,
      input: "aevalsrc='0.55*sin(2*PI*2200*t)*exp(-55*t)+0.55*sin(2*PI*2200*max(0,t-0.35))*exp(-55*max(0,t-0.35))*gte(t,0.35)+0.55*sin(2*PI*2200*max(0,t-0.70))*exp(-55*max(0,t-0.70))*gte(t,0.70)':s=44100:d=1.25",
      af: 'highpass=f=900,lowpass=f=4200,aecho=0.7:0.65:40:0.25,volume=-4dB',
    },
    ESCAPE_HATCH_KNOCK: {
      dur: 1.1,
      input: "aevalsrc='0.60*sin(2*PI*165*t)*exp(-22*t)+0.60*sin(2*PI*165*max(0,t-0.28))*exp(-22*max(0,t-0.28))*gte(t,0.28)+0.60*sin(2*PI*165*max(0,t-0.56))*exp(-22*max(0,t-0.56))*gte(t,0.56)':s=44100:d=1.1",
      af: 'lowpass=f=1400,aecho=0.8:0.7:28:0.30,volume=-3dB',
    },
    EMERGENCY_BLOW: {
      dur: 1.6,
      input: 'anoisesrc=color=white:amplitude=0.42:r=44100:d=1.6',
      af: 'bandpass=f=950:w=1100,afade=t=in:st=0:d=0.05,afade=t=out:st=1.05:d=0.55,volume=-5dB',
    },
  };
  const sp = specs[sfx];
  const r = await runCmd([
    'ffmpeg', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', sp.input,
    '-af', `${sp.af},loudnorm=I=-18.5:TP=-2.5:LRA=8,pan=stereo|c0=0.92*c0|c1=0.92*c0,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo`,
    outWav,
  ]);
  return r.code === 0 ? sp.dur : 0;
}

export interface NixDeepPublicStatus {
  active: boolean;
  season: number;
  stationName: string;
  aesthetic: string;
  auctionLot: string;
  patrolCycle: number;
  orbitCycle: number; // Alias kept for drop-in UI compatibility
  totalScripts: number;
  airedCount: number;
  totalProduced: number;
  premiereSavedCount: number;
  lastEpisodeId: string | null;
  clock: SubseaPatrolClockContext;
  currentArc: SubArcSpec;
  recentCallbacks: NixDeepState['recentCallbacks'];
}

export async function readLiveSubPublicStatus(
  stateDir: string,
  liveCities: string[] = [],
  now = new Date(),
  env: Record<string, string | undefined> = process.env,
): Promise<NixDeepPublicStatus> {
  const sched = new NixDeepScheduler(stateDir);
  const st = await sched.load();
  const clock = getSubseaPatrolClockContext(now, liveCities);
  const lastEp = st.lastEpisodeId ? EP_BY_ID.get(st.lastEpisodeId) : SUB_EPISODES[0];
  const currentArc = ARC_BY_ID.get(lastEp?.arcId || 1) || SUB_ARCS[0]!;
  return {
    active: isNixDeepSeason3Enabled(env),
    season: 3,
    stationName: CATALOG.stationName,
    aesthetic: CATALOG.aesthetic,
    auctionLot: CATALOG.auctionLot,
    patrolCycle: st.patrolCycle,
    orbitCycle: st.patrolCycle,
    totalScripts: SUB_EPISODES.length,
    airedCount: st.airedIds.length,
    totalProduced: st.totalProduced,
    premiereSavedCount: st.savedLibraryCodes.length,
    lastEpisodeId: st.lastEpisodeId,
    clock,
    currentArc,
    recentCallbacks: st.recentCallbacks.slice(-5),
  };
}

export function buildLiveSubUndertonePrompt(status: NixDeepPublicStatus): string {
  return [
    `LIVE SEASON 3 SETTING (NIX-DEEP 1 - TWO MILES UNDER THE ATLANTIC):`,
    `- NIX/FM broadcasts 24/7 from aboard NIX-DEEP 1 (1986 Cold-War research submarine bought at Azores GSA Lot #912 for $19,500).`,
    `- Current Patrol Zone: ${status.clock.sector.name} (${status.clock.sector.region}) at -${status.clock.depthFeet.toLocaleString()} ft (${status.clock.pressurePsi.toLocaleString()} PSI, ${status.clock.waterTempC}C seawater cooling hex).`,
    `- Phase: ${status.clock.phaseLabel}. ${status.clock.liveCityShoutout}.`,
    `- Fred Nix and all 8 human hosts are ON BOARD the submarine; ONLY salty Larry is topside on the rolling Azores Starlink barge.`,
    `- Station URL is ALWAYS NixFM.com (never radio.nixfred.com). Never mention cruise ships or Low Earth Orbit.`,
  ].join('\n');
}

interface ParsedSubTurn {
  speaker: 'host1' | 'host2' | 'larry';
  name: string;
  voice: string;
  text: string;
  diveHelmet?: boolean;
  hydrophoneLarry?: boolean;
}

interface SubCastSlot {
  tag: string;
  speaker: 'host1' | 'host2' | 'larry';
  name: string;
  role: string;
  voice: string;
  diveHelmet: boolean;
  hydrophoneLarry: boolean;
}

const SUB_HUMAN_HOST_KEYS: readonly Exclude<SubHostKey, 'fred' | 'larry' | 'auctioneer' | 'chadworth'>[] = [
  'stuart',
  'marcus',
  'devon',
  'claire',
  'maya',
  'vera',
  'anna',
  'nora',
];

function selectSubSegmentCast(opts: {
  ep: SubEpisodeSpec;
  rotationIndex: number;
  recentHumanHosts: string[];
  larryVoice: string;
  includeFred: boolean;
}): { slots: SubCastSlot[]; humanHostNames: string[]; includesLarry: boolean; otherCount: number } {
  const { ep, rotationIndex, recentHumanHosts, larryVoice, includeFred } = opts;
  const idx = Math.max(0, rotationIndex);
  const pattern = idx % 6;
  const hasSpecialGuest = Boolean(ep.parodyCeleb || ep.relayGuest);

  let includeLarry = false;
  let includeSpecialGuest = false;
  let humanSlotsNeeded = 2;

  if (pattern === 0 || pattern === 2) {
    includeLarry = true;
    humanSlotsNeeded = 1;
  } else if (pattern === 1 || pattern === 4) {
    includeLarry = true;
    humanSlotsNeeded = 2;
  } else if (pattern === 3) {
    includeLarry = false;
    humanSlotsNeeded = hasSpecialGuest ? 1 : 2;
    includeSpecialGuest = hasSpecialGuest;
  } else {
    includeLarry = ep.includesLarry;
    includeSpecialGuest = hasSpecialGuest && !includeLarry;
    humanSlotsNeeded = includeLarry ? 2 : hasSpecialGuest ? 2 : 3;
  }

  const lastSeenPos = new Map<string, number>();
  recentHumanHosts.forEach((h, i) => lastSeenPos.set(h.toLowerCase(), i));
  const veryRecent = new Set(recentHumanHosts.slice(-3).map((h) => h.toLowerCase()));
  const epPref = new Set((ep.hosts || []).map((h) => h.toLowerCase()));
  const diveKey = (ep.diveHelmetHost || '').toLowerCase();

  const rankedKeys = [...SUB_HUMAN_HOST_KEYS].sort((a, b) => {
    const aDive = diveKey && a === diveKey ? -1000 : 0;
    const bDive = diveKey && b === diveKey ? -1000 : 0;
    if (aDive !== bDive) return aDive - bDive;
    const aLast = lastSeenPos.get(a) ?? -1;
    const bLast = lastSeenPos.get(b) ?? -1;
    const aBonus = epPref.has(a) && !veryRecent.has(a) ? -3 : 0;
    const bBonus = epPref.has(b) && !veryRecent.has(b) ? -3 : 0;
    if (aLast + aBonus !== bLast + bBonus) return aLast + aBonus - (bLast + bBonus);
    return ((SUB_HUMAN_HOST_KEYS.indexOf(a) + idx) % 8) - ((SUB_HUMAN_HOST_KEYS.indexOf(b) + idx) % 8);
  });

  const pickedHumanKeys = rankedKeys.slice(0, humanSlotsNeeded);
  const slots: SubCastSlot[] = [];
  const usedTags = new Set<string>();
  const pushUnique = (slot: SubCastSlot) => {
    if (usedTags.has(slot.tag)) return;
    usedTags.add(slot.tag);
    slots.push(slot);
  };

  if (pickedHumanKeys[0]) {
    const h = SUB_CAST[pickedHumanKeys[0]];
    pushUnique({
      tag: h.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: 'host1',
      name: h.name,
      role: h.role,
      voice: h.voice,
      diveHelmet: diveKey === pickedHumanKeys[0],
      hydrophoneLarry: false,
    });
  }

  if (includeFred) {
    pushUnique({
      tag: 'FRED',
      speaker: slots.length === 0 ? 'host1' : 'host2',
      name: FRED_CREW_HOST_INFO.name,
      role: SUB_CAST.fred.role,
      voice: FRED_CREW_HOST_INFO.voice,
      diveHelmet: false,
      hydrophoneLarry: false,
    });
  }

  for (let i = 1; i < pickedHumanKeys.length; i++) {
    const k = pickedHumanKeys[i]!;
    const h = SUB_CAST[k];
    pushUnique({
      tag: h.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: i % 2 === 1 ? 'host1' : 'host2',
      name: h.name,
      role: h.role,
      voice: h.voice,
      diveHelmet: diveKey === k,
      hydrophoneLarry: false,
    });
  }

  if (includeSpecialGuest && ep.parodyCeleb) {
    const gTag = ep.parodyCeleb.name.split(/\s+/)[0]!.replace(/[^A-Za-z]/g, '').toUpperCase() || 'GUEST';
    pushUnique({
      tag: gTag,
      speaker: 'larry',
      name: ep.parodyCeleb.name,
      role: ep.parodyCeleb.basedOn,
      voice: ep.parodyCeleb.voice,
      diveHelmet: false,
      hydrophoneLarry: false,
    });
  } else if (includeSpecialGuest && ep.relayGuest) {
    const gTag = ep.relayGuest.name.split(/\s+/)[0]!.replace(/[^A-Za-z]/g, '').toUpperCase() || 'RELAY';
    pushUnique({
      tag: gTag,
      speaker: 'larry',
      name: ep.relayGuest.name,
      role: ep.relayGuest.role,
      voice: ep.relayGuest.voice,
      diveHelmet: false,
      hydrophoneLarry: false,
    });
  }

  if (includeLarry) {
    pushUnique({
      tag: 'LARRY',
      speaker: 'larry',
      name: 'Larry (Surface Barge)',
      role: SUB_CAST.larry.role,
      voice: larryVoice,
      diveHelmet: false,
      hydrophoneLarry: true,
    });
  }

  if (slots.length < 2) {
    const fallbackKey = rankedKeys.find((k) => !usedTags.has(k.toUpperCase())) || 'stuart';
    const fb = SUB_CAST[fallbackKey];
    pushUnique({
      tag: fb.name.split(/\s+/)[0]!.toUpperCase(),
      speaker: 'host1',
      name: fb.name,
      role: fb.role,
      voice: fb.voice,
      diveHelmet: false,
      hydrophoneLarry: false,
    });
  }

  return {
    slots,
    humanHostNames: pickedHumanKeys.map((k) => SUB_CAST[k].name),
    includesLarry: slots.some((s) => s.tag === 'LARRY'),
    otherCount: Math.max(1, slots.length - (includeFred ? 1 : 0)),
  };
}

export function parseSubScript(raw: string, slots: SubCastSlot[]): ParsedSubTurn[] {
  const byTag = new Map(slots.map((s) => [s.tag.toUpperCase(), s]));
  const out: ParsedSubTurn[] = [];
  let pendingSlot: SubCastSlot | null = null;
  const cleanLine = (s: string) =>
    s
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\([^)]*(?:delay|beep|ping|pause|sfx|static|klaxon)[^)]*\)/gi, '')
      .replace(/[—–]/g, ', ')
      .replace(/\s+/g, ' ')
      .trim();

  for (const line of String(raw || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('[')) continue;
    // Handle standalone "FRED:" followed by dialogue on the next line
    const tagOnly = /^\*{0,2}([A-Za-z0-9_-]{2,20})\*{0,2}\s*:\s*$/.exec(trimmed);
    if (tagOnly?.[1]) {
      const matched = byTag.get(tagOnly[1].toUpperCase());
      if (matched) {
        pendingSlot = matched;
        continue;
      }
    }
    const m = /^\*{0,2}([A-Za-z0-9_-]{2,20})\*{0,2}\s*:\s*(.+)$/.exec(trimmed);
    if (m?.[1] && m[2]) {
      const slot = byTag.get(m[1].toUpperCase());
      if (slot) {
        pendingSlot = null;
        const txt = cleanLine(m[2]);
        if (txt.length >= 4) {
          out.push({
            speaker: slot.speaker,
            name: slot.name,
            voice: slot.voice,
            text: txt,
            diveHelmet: slot.diveHelmet,
            hydrophoneLarry: slot.hydrophoneLarry,
          });
        }
        continue;
      }
    }
    // Wrapped continuation line belonging to the pending tag or previous speaker turn
    const cont = cleanLine(trimmed);
    if (cont.length >= 2) {
      if (pendingSlot) {
        out.push({
          speaker: pendingSlot.speaker,
          name: pendingSlot.name,
          voice: pendingSlot.voice,
          text: cont,
          diveHelmet: pendingSlot.diveHelmet,
          hydrophoneLarry: pendingSlot.hydrophoneLarry,
        });
        pendingSlot = null;
      } else if (out.length > 0) {
        out[out.length - 1]!.text = `${out[out.length - 1]!.text} ${cont}`.replace(/\s+/g, ' ').trim();
      }
    }
  }
  return out.filter((t) => t.text.length >= 8);
}

export interface NixDeepDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  larryVoice: string;
  artEngine: SegmentArtEngine;
  ollamaChat: (system: string, user: string, maxTokens?: number, opts?: { temperature?: number }) => Promise<string>;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (path: string) => Promise<number>;
  runCmd: RunCmdFn;
  getLiveListenerCities?: () => string[];
  fetchOmarchyNewsBrief?: () => Promise<{ title: string; sourceUrl: string; sourceLabel: string; facts: string[] } | null>;
  autoSaveToLibrary?: (segmentId: string) => Promise<boolean>;
  fredCrewScheduler?: FredCrewScheduler;
}

export async function buildNixDeepSegment(
  seq: number,
  scheduler: NixDeepScheduler,
  deps: NixDeepDeps,
  opts: { outDir?: string; forceEpisodeNum?: number; idPrefix?: string } = {},
): Promise<SegmentMeta> {
  await scheduler.load();
  const liveCities = deps.getLiveListenerCities ? deps.getLiveListenerCities() : [];
  const now = new Date();
  let ep: SubEpisodeSpec;
  let clock: SubseaPatrolClockContext;
  if (opts.forceEpisodeNum) {
    const found = SUB_EPISODES.find((e) => e.epNum === opts.forceEpisodeNum);
    if (!found) throw new Error(`Unknown NIX-DEEP 1 episode #${opts.forceEpisodeNum}`);
    ep = found;
    clock = getSubseaPatrolClockContext(now, liveCities);
  } else {
    const picked = scheduler.peekNextEpisode(now, liveCities);
    ep = picked.episode;
    clock = picked.clock;
  }

  const mod = MODULE_BY_ID.get(ep.moduleId) || SUB_MODULES[0]!;
  const arc = ARC_BY_ID.get(ep.arcId) || SUB_ARCS[0]!;
  const premiere: SubPremiereEpisodeScript | undefined = SUB_PREMIERE_SCRIPTS[ep.epNum];

  const seqPrefix = opts.idPrefix || String(seq).padStart(6, '0');
  const id = `${seqPrefix}-sub-${ep.id}-${Date.now()}`;
  const outDir = opts.outDir || deps.queueDir;
  await mkdir(outDir, { recursive: true });
  const workDir = join(deps.tmpDir, id);
  await mkdir(workDir, { recursive: true });

  const renderPlan: Array<
    | { kind: 'subseaSfx'; sfx: SubseaSfxKind }
    | { kind: 'studioSfx'; sfx: SfxKind }
    | { kind: 'turn'; turn: ParsedSubTurn }
  > = [];

  let title = ep.title;
  let subtitle = `NIX-DEEP 1 (${ep.code}) · ${mod.name} · -${clock.depthFeet.toLocaleString()} ft`;
  const defaultSubUrl = 'https://nixfm.com/sub';
  const defaultSubLabel = `NIX-DEEP 1 · ${ep.code}`;
  let sourceUrl = defaultSubUrl;
  let sourceLabel = defaultSubLabel;
  let artPrompt = `1986 Cold-War diesel-electric research submarine NIX-DEEP 1 inside ${mod.name} (${mod.vibe}) at -${clock.depthFeet.toLocaleString()} feet beneath ${clock.sector.region}, riveted olive-drab steel hull, glowing emerald sonar telemetry and warm amber brass gauges, zero people`;
  let usedHosts: HostInfo[] = [];
  let includeFred = true;
  let humanHostsUsed: string[] = [];

  if (premiere) {
    title = premiere.title;
    subtitle = premiere.subtitle;
    sourceLabel = premiere.sourceLabel;
    artPrompt = premiere.artPrompt;
    const seenHosts = new Set<string>();
    for (const item of premiere.items) {
      if (item.kind === 'subseaSfx') {
        renderPlan.push({ kind: 'subseaSfx', sfx: item.sfx });
      } else if (item.kind === 'studioSfx') {
        renderPlan.push({ kind: 'studioSfx', sfx: item.sfx });
      } else if (item.kind === 'turn') {
        const info = SUB_CAST[item.host as SubHostKey];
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
            diveHelmet: item.diveHelmet,
            hydrophoneLarry: item.hydrophoneLarry,
          },
        });
      }
    }
    includeFred = usedHosts.some((h) => isFredVoice(h.voice));
    console.log(`[nix-deep] Building HAND-WRITTEN PREMIERE ${ep.code} (${renderPlan.length} cues): ${title}`);
  } else {
    if (deps.fredCrewScheduler) {
      await deps.fredCrewScheduler.load();
      includeFred = deps.fredCrewScheduler.isCrewDropDue();
    } else {
      includeFred = isFredVoiceEnabled();
    }
    const stNow = scheduler.getState();
    const castPick = selectSubSegmentCast({
      ep,
      rotationIndex: stNow.totalProduced,
      recentHumanHosts: stNow.recentHumanHosts || [],
      larryVoice: deps.larryVoice,
      includeFred,
    });
    const slots = castPick.slots;
    humanHostsUsed = castPick.humanHostNames;
    const slot1 = slots[0]!;
    const slot2 = slots[1] || slots[0]!;

    usedHosts = slots.map((s) => ({ slot: s.speaker, name: s.name, role: s.role, voice: s.voice }));
    subtitle = `NIX-DEEP 1 (${ep.code}) · ${mod.name} · ${slots.map((s) => s.name.replace(/\s*\([^)]*\)/, '')).join(', ')}`;
    const newsBrief = deps.fetchOmarchyNewsBrief ? await deps.fetchOmarchyNewsBrief().catch(() => null) : null;
    const newsBriefDomain = newsBrief?.sourceUrl ? formatSourceLabelForUrl(newsBrief.sourceUrl, newsBrief.sourceLabel) : '';
    const recentCb = stNow.recentCallbacks
      .slice(-3)
      .map((c) => `- Earlier (${c.code} in ${c.moduleName}): ${c.title}`)
      .join('\n');
    const turnRange = slots.length >= 4 ? '15 to 17' : slots.length === 3 ? '13 to 15' : '11 to 13';
    const larryGrievance = pickLarryBargeGrievance(ep.epNum, stNow.patrolCycle);

    const system = `You are writing a sharp, funny, technically grounded live radio broadcast for NIX/FM Season 3: "NIX-DEEP 1 - ABYSSAL RESEARCH SUBMARINE" (NixFM.com)!

CANONICAL TRUTH (NEVER CONTRADICT):
- Fred Nix won a weathered 1986 Cold-War diesel-electric research submarine (NIX-DEEP 1) at Azores GSA Maritime Surplus Lot #912 for $19,500 + a pallet of surplus rations ("free 4C ocean liquid cooling for hex, direct subsea fiber, zero HOA").
- ALL 8 human hosts (Stuart, Marcus, Devon, Claire, Maya, Vera, Anna, Nora) AND Fred Nix are ON BOARD NIX-DEEP 1 two miles under the ocean!
- ONLY SALTY LARRY got stranded topside on the rolling wooden Azores Starlink surface barge after missing dive-hatch lock by 9 seconds. The audio mixer AUTOMATICALLY inserts the real 1.8-second hydrophone delay and bandpass EQ before every LARRY turn, so NEVER write "(delay)", "(beep)", "(ping)", or "(pause)" in dialogue!
- FRESH SURFACE-BARGE LARRY ANGLE FOR THIS EPISODE: Tonight Larry is salty about ${larryGrievance}.
- NEVER mention Low Earth Orbit, Station NIX-1, Quindar beeps, or the old SS Omarchy cruise ship! ALWAYS say NixFM.com (never radio.nixfred.com)!
- COMPARTMENT: ${mod.name} (${mod.vibe}). Prop: ${ep.submarineProp}.
- LIVE PATROL CLOCK: ${clock.phaseLabel} | Zone: ${clock.sector.name} (-${clock.depthFeet.toLocaleString()} ft, ${clock.pressurePsi.toLocaleString()} PSI, ${clock.waterTempC}C seawater) | ${clock.liveCityShoutout}.
- ACTIVE ARC (${ep.arcTitle}, Ch. ${ep.arcChapter}/50): ${arc.summary}
- GIMMICK: ${ep.gimmickCue}
${includeFred ? `\n${SUB_FRED_PERSONA_BLOCK}` : ''}
${newsBrief ? `\nLIVE TECH STORY TO WEAVE IN (mention clicking the artwork on screen to open ${newsBriefDomain || newsBrief.sourceLabel}):\n- Story: "${newsBrief.title}" (${newsBriefDomain || newsBrief.sourceLabel})\n- URL: ${newsBrief.sourceUrl}\n${newsBrief.facts.slice(0, 3).map((f) => `  * ${f}`).join('\n')}` : ''}
${recentCb ? `\nRECENT SUBMARINE CALLBACKS:\n${recentCb}` : ''}

CAST ON MIC (${slots.length} VOICES - EVERY PERSON BELOW SPEAKS AT LEAST 2-3 TIMES; ONLY THESE TAGS ALLOWED):
${slots.map((s) => `- ${s.tag}: ${s.name} (${s.role})${s.diveHelmet ? ' [INSIDE FLOODED SEA-CHEST IN DIVE HELMET - mixer applies EQ automatically]' : ''}${s.hydrophoneLarry ? ' [SURFACE BARGE HYDROPHONE - mixer inserts 1.8s acoustic delay + EQ automatically; never write stage directions]' : ''}`).join('\n')}

FORMAT RULES:
- Open Turn 1 naturally from aboard NIX Deep One naming ${clock.sector.name} and ${mod.name}.
- Write ${turnRange} punchy spoken turns (18 to 44 words per turn, zero stage directions in parentheses/asterisks, zero em-dashes, zero markdown).
- Start every turn ONLY with one of: ${slots.map((s) => `${s.tag}:`).join(', ')}.
- Weave in the practical engineering takeaway: "${ep.teachingTakeaway}".
- Close tossing cleanly back to NixFM.com!`;

    const user = `EPISODE ${ep.code}: ${ep.title}
COMPARTMENT: ${mod.name}
PREMISE: ${ep.premise}
HOOK: ${ep.openingHook}
Write the complete spoken script now!`;

    const raw = await deps.ollamaChat(system, user, 1900, { temperature: 0.78 });
    const parsed = parseSubScript(raw, slots);
    if (isSubseaSfx(String(ep.gimmickSfx))) {
      renderPlan.push({ kind: 'subseaSfx', sfx: ep.gimmickSfx as SubseaSfxKind });
    }
    const presentNames = slots.map((s) => s.name);
    const partnerFor = (name: string) => slots.find((s) => s.name !== name)?.name || slots[0]!.name;
    for (const turn of parsed) {
      const guardedText = guardCruiseSpeakerIdentity(turn.text, turn.name, partnerFor(turn.name), '', presentNames);
      const cleanText = isFredVoice(turn.voice)
        ? sanitizeFredSpokenLine(cleanDisplay(guardedText))
        : cleanDisplay(guardedText);
      renderPlan.push({ kind: 'turn', turn: { ...turn, text: cleanText } });
    }
    if (renderPlan.filter((x) => x.kind === 'turn').length < 4) {
      renderPlan.push({
        kind: 'turn',
        turn: {
          speaker: slot1.speaker,
          name: slot1.name,
          voice: slot1.voice,
          text: `On the air two miles beneath ${clock.sector.region} aboard NIX Deep One at NixFM.com! We are cruising at minus ${clock.depthFeet.toLocaleString()} feet inside ${mod.name} while keeping bare-metal hex chilled by ${clock.waterTempC}-degree seawater.`,
        },
      });
      renderPlan.push({
        kind: 'turn',
        turn: {
          speaker: slot2.speaker,
          name: slot2.name,
          voice: slot2.voice,
          text: `Engineering takeaway from the trench: ${ep.teachingTakeaway} Stay locked right here at NixFM.com for nonstop abyssal builder radio!`,
        },
      });
    }

    const spokenTurns = renderPlan
      .filter((x): x is { kind: 'turn'; turn: ParsedSubTurn } => x.kind === 'turn')
      .map((x) => ({ text: x.turn.text }));
    const resolvedArtLink = resolveArtworkSourceFromScript({
      baseSourceUrl: defaultSubUrl,
      baseSourceLabel: defaultSubLabel,
      lines: spokenTurns,
      newsBrief,
      defaultUrl: defaultSubUrl,
      defaultLabel: defaultSubLabel,
    });
    sourceUrl = await verifyStorySourceUrl(resolvedArtLink.sourceUrl, defaultSubUrl);
    sourceLabel = sourceUrl === resolvedArtLink.sourceUrl ? resolvedArtLink.sourceLabel : defaultSubLabel;
    console.log(
      `[nix-deep] Building ${ep.code} [${includeFred ? '+FRED + ' : ''}${castPick.otherCount} other(s)] (${ep.format} | ${mod.id} | ${clock.sector.name}): ${ep.title}`,
    );
  }

  try {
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

    const artPromise = deps.artEngine
      .generateSegmentArt(
        {
          segmentId: id,
          title,
          subtitle,
          topicSummary: artPrompt,
          sourceUrl,
          kind: 'sub',
        },
        deps.ollamaChat,
      )
      .catch(() => null);

    const TURN_GAP_SEC = 0.34;
    const HYDROPHONE_DELAY_SEC = 1.45;
    const gapWav = join(workDir, 'gap.wav');
    const hasGapWav =
      (
        await deps.runCmd([
          'ffmpeg', '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
          '-t', String(TURN_GAP_SEC),
          '-c:a', 'pcm_s16le',
          gapWav,
        ])
      ).code === 0;

    const hydroDelayWav = join(workDir, 'hydro-delay.wav');
    const hasHydroDelayWav =
      (
        await deps.runCmd([
          'ffmpeg', '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'anoisesrc=color=brown:amplitude=0.0022:r=44100',
          '-t', String(HYDROPHONE_DELAY_SEC),
          '-af', 'highpass=f=240,lowpass=f=1800,afade=t=in:st=0:d=0.10,afade=t=out:st=1.30:d=0.15,aformat=sample_fmts=s16:channel_layouts=stereo',
          hydroDelayWav,
        ])
      ).code === 0;

    const sonarPingWav = join(workDir, 'hydro-ping.wav');
    const sonarPingDur = await renderSubseaSfxWav('SONAR_PING', sonarPingWav, deps.runCmd);

    const wavPieces: string[] = [];
    const timeline: TranscriptLine[] = [];
    let cursorSec = 0;

    for (let i = 0; i < renderPlan.length; i++) {
      const it = renderPlan[i]!;
      if (it.kind === 'subseaSfx') {
        const sfxWav = join(workDir, `ssub-${String(i).padStart(2, '0')}.wav`);
        const d = await renderSubseaSfxWav(it.sfx, sfxWav, deps.runCmd);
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
            '-af', 'loudnorm=I=-18.5:TP=-2.5:LRA=8,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
            normSfx,
          ]);
          if (r.code === 0) {
            wavPieces.push(normSfx);
            cursorSec += d;
          }
        }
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
        const baseEq = it.turn.hydrophoneLarry
          ? `${HYDROPHONE_LARRY_AF},${pan}`
          : it.turn.diveHelmet
            ? `${DIVE_HELMET_AF},${pan}`
            : getHostBoothEqFilter(it.turn.voice, pan);
        // Fine-tuned per-turn broadcast loudness lock: -16.8 LUFS for narrowband Hydrophone/Dive
        // voices and -16.2 LUFS for full-band studio voices so Fred, Stuart, and Larry land dead-even!
        const turnTargetLufs = it.turn.hydrophoneLarry || it.turn.diveHelmet ? -16.8 : -16.2;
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
        if (it.turn.hydrophoneLarry && wavPieces.length > 0 && hasHydroDelayWav) {
          wavPieces.push(hydroDelayWav);
          cursorSec += HYDROPHONE_DELAY_SEC;
        }
        if (it.turn.hydrophoneLarry && sonarPingDur > 0.05) {
          wavPieces.push(sonarPingWav);
          cursorSec += sonarPingDur;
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
      }
    }

    if (wavPieces.length === 0) {
      throw new Error(`No audio pieces rendered for NIX-DEEP 1 ${ep.code}`);
    }

    const concatList = join(workDir, 'concat.txt');
    await writeFile(concatList, wavPieces.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const outMp3 = join(outDir, `${id}.mp3`);
    const stagedMp3 = join(workDir, `${id}.mp3`);
    const enc = await deps.runCmd([
      'ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concatList,
      '-af', 'loudnorm=I=-16.0:TP=-1.5:LRA=9,apad=pad_dur=0.95',
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
      stagedMp3,
    ]);
    if (enc.code !== 0) {
      throw new Error(`NIX-DEEP 1 ffmpeg master failed for ${ep.code}: ${enc.stderr.slice(-240)}`);
    }
    const finalDur = await deps.probeDuration(stagedMp3);
    if (!(finalDur > 2)) throw new Error(`NIX-DEEP 1 ${ep.code} unreadable duration ${finalDur}`);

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

    let savedLib = false;
    if (ep.saveToLibrary && deps.autoSaveToLibrary) {
      savedLib = await deps.autoSaveToLibrary(id).catch(() => false);
      if (savedLib) {
        console.log(`[nix-deep] Auto-saved ${ep.code} (${id}) to Broadcast Library (/library)!`);
      }
    }

    await scheduler.recordCompleted(ep.id, savedLib, humanHostsUsed);
    if (deps.fredCrewScheduler) {
      if (includeFred) {
        await deps.fredCrewScheduler.recordAppearance('sub', `${ep.code}: ${title}`);
      } else {
        await deps.fredCrewScheduler.recordOtherSegment();
      }
    }

    console.log(`[nix-deep] READY ${ep.code} (${finalDur.toFixed(1)}s, lib=${savedLib}) -> ${outMp3}`);
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
