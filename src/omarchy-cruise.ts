// NIX/FM At Sea: THE OMARCHY WORLD CRUISE (SS Omarchy)
// 14-port round-the-world floating Linux, Local-AI & Omarchy festival across 200 distinct
// hand-authored scripts/setups (data/omarchy-cruise-200.json):
//   - 56 Port-Side Shore Interviews (accented locals in 14 exotic ports)
//   - 40 Onboard Ship Event Sessions & Live Workshops
//   - 32 Pool Deck Parties, DJ Sets & Real Omarchy Music Drops
//   - 30 Over-Served Late-Night Cruise Chaos & Time-of-Night Segments
//   - 22 "Meanwhile Back in Atlanta: Roasting Larry" Starlink Check-Ins
//   - 20 Beginner vs. Expert Live Ship-Stage Showdowns
//
// Zero repeats across all 200 episodes before Voyage #2 starts, live real-time clock awareness
// (Atlanta ET + local port ship time), and full integration with Kokoro international accent voices.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import cruiseCatalogJson from '../data/omarchy-cruise-200.json' with { type: 'json' };
import { cleanDisplay } from './pronunciation.ts';
import type { FactCheckLlmFn } from './fact-check.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import type { SegmentMeta, TranscriptLine } from './producer.ts';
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
  accentVoiceM: string;
  accentVoiceF: string;
  accentLabel: string;
  landmark: string;
  localDrink: string;
  localFood: string;
  vibe: string;
  ambientSound: string;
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
  episodes: CruiseEpisodeSpec[];
}

export const OMARCHY_CRUISE_CATALOG: CruiseCatalog = cruiseCatalogJson as unknown as CruiseCatalog;
export const CRUISE_PORTS: CruisePort[] = OMARCHY_CRUISE_CATALOG.ports;
export const CRUISE_EPISODES: CruiseEpisodeSpec[] = OMARCHY_CRUISE_CATALOG.episodes;

const PORT_BY_ID = new Map<string, CruisePort>(CRUISE_PORTS.map((p) => [p.id, p]));
const EP_BY_ID = new Map<string, CruiseEpisodeSpec>(CRUISE_EPISODES.map((e) => [e.id, e]));

export interface CruiseClockContext {
  etHour: number;
  etLabel: string;
  etSlot: CruiseTimeSlot;
  portLocalLabel: string;
  isLateNight: boolean;
}

export function getCruiseTimeSlotForHour(hour24: number): CruiseTimeSlot {
  const h = ((Math.floor(hour24) % 24) + 24) % 24;
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'sunset';
  return 'late-night';
}

export function getCruiseClockContext(now = new Date(), port?: CruisePort): CruiseClockContext {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(now);
  const et24Parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    hour12: false,
  }).formatToParts(now);
  const rawH = Number(et24Parts.find((p) => p.type === 'hour')?.value || '12');
  const etHour = rawH === 24 ? 0 : rawH;
  const wd = parts.find((p) => p.type === 'weekday')?.value || 'Tonight';
  const hr = parts.find((p) => p.type === 'hour')?.value || '12';
  const mn = parts.find((p) => p.type === 'minute')?.value || '00';
  const dp = parts.find((p) => p.type === 'dayPeriod')?.value || 'PM';
  const etLabel = `${wd} ${hr}:${mn} ${dp} Eastern`;
  const etSlot = getCruiseTimeSlotForHour(etHour);

  let portLocalLabel = etLabel;
  if (port) {
    const localMs = now.getTime() + port.utcOffsetHours * 3600_000;
    const d = new Date(localMs);
    const lh24 = d.getUTCHours();
    const lmin = String(d.getUTCMinutes()).padStart(2, '0');
    const lam = lh24 >= 12 ? 'PM' : 'AM';
    const lh12 = lh24 % 12 === 0 ? 12 : lh24 % 12;
    portLocalLabel = `${lh12}:${lmin} ${lam} local ship time in ${port.city}`;
  }

  return {
    etHour,
    etLabel,
    etSlot,
    portLocalLabel,
    isLateNight: etSlot === 'late-night',
  };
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
  };

  constructor(stateDir: string, everyN = Number(process.env.OMARCHY_CRUISE_EVERY_N_TALKS || '3')) {
    this.statePath = join(stateDir, 'omarchy-cruise-state.json');
    this.everyNTalks = Number.isFinite(everyN) && everyN >= 1 ? Math.floor(everyN) : 3;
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
      };
    } catch {}
  }

  private async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  getState(): Readonly<CruiseSchedulerState> {
    return { ...this.state, airedIds: [...this.state.airedIds] };
  }

  getCurrentPort(): CruisePort {
    return CRUISE_PORTS[this.state.currentPortIdx % CRUISE_PORTS.length]!;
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

  /**
   * Pick the next un-aired episode from the 200-script deck, preferring:
   * 1. Current real ET time slot (late-night -> over-served chaos & deck parties; daytime -> port interviews & workshops)
   * 2. Active cruise port (advancing around the 14-port world itinerary smoothly every ~6 episodes)
   * 3. Different format from the immediately preceding Cruise episode so back-to-back Cruise airings always feel fresh!
   */
  peekNextEpisode(now = new Date(), preferredFormat?: CruiseFormatId): { episode: CruiseEpisodeSpec; port: CruisePort } {
    const aired = new Set(this.state.airedIds);
    let remaining = CRUISE_EPISODES.filter((e) => !aired.has(e.id));
    if (remaining.length === 0) {
      remaining = [...CRUISE_EPISODES];
    }

    const clock = getCruiseClockContext(now);
    const activePort = this.getCurrentPort();

    const scoreEpisode = (ep: CruiseEpisodeSpec): number => {
      let score = 0;
      if (preferredFormat && ep.format === preferredFormat) score += 200;
      if (ep.portId === activePort.id) score += 40;
      if (ep.timeSlot === clock.etSlot) score += 60;
      // Late-night priority boost for over-served chaos & deck parties!
      if (clock.isLateNight && (ep.format === 'overserved-night' || ep.format === 'deck-party')) score += 45;
      // Avoid repeating the same format back-to-back
      if (this.state.lastFormat && ep.format !== this.state.lastFormat) score += 25;
      // Avoid airing over-served 2 AM chaos at 9 AM morning if other options remain
      if (!clock.isLateNight && ep.format === 'overserved-night') score -= 80;
      // Slight tie-breaker toward lower episode numbers within matching port so itinerary reads cleanly
      score += Math.max(0, 10 - (ep.epNum % 10)) * 0.2;
      return score;
    };

    remaining.sort((a, b) => scoreEpisode(b) - scoreEpisode(a));
    const episode = remaining[0]!;
    const port = PORT_BY_ID.get(episode.portId) || activePort;
    return { episode, port };
  }

  async recordCompleted(episodeId: string): Promise<void> {
    const ep = EP_BY_ID.get(episodeId);
    this.state.talksSinceLast = 0;
    this.state.totalProduced += 1;
    this.state.lastEpisodeId = episodeId;
    if (ep) this.state.lastFormat = ep.format;
    if (!this.state.airedIds.includes(episodeId)) {
      this.state.airedIds.push(episodeId);
    }
    if (this.state.airedIds.length >= CRUISE_EPISODES.length) {
      this.state.airedIds = [];
      this.state.voyageNumber += 1;
    }
    this.state.episodesAtCurrentPort += 1;
    if (this.state.episodesAtCurrentPort >= 6) {
      this.state.episodesAtCurrentPort = 0;
      this.state.currentPortIdx = (this.state.currentPortIdx + 1) % CRUISE_PORTS.length;
    }
    await this.save();
  }
}

export interface CruiseHostVoiceMap {
  [hostName: string]: { voice: string; name: string; role?: string };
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
  probeDuration: (filePath: string) => Promise<number>;
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  scrubPrices: (text: string) => string;
  pickOmarchyMusicTrack?: () => Promise<{ title: string; artist: string; path: string } | null>;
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
  musicTrackTitle?: string,
  beatSheetBlock = '',
): { system: string; user: string } {
  const overServedNote = ep.overServedHosts.length > 0
    ? `OVER-SERVED COMEDY DIRECTIVE: ${ep.overServedHosts.join(' and ')} clearly had way too many ${ep.drinkOrVibe.replace(/^OVER-SERVED LATE NIGHT · /i, '')} tonight! Play them hilariously tipsy, overly sentimental about Linux/dotfiles, bold, giggly, or melodramatic (light natural hiccups like "wait, hold on, listen to me..." or playful exaggeration — NEVER sloppy unreadable gibberish, NEVER mean or offensive, pure hilarious late-night radio comedy!). Explicitly call out the late hour ("${clock.etLabel}" / "${clock.portLocalLabel}")!`
    : `ENERGY & CLOCK DIRECTIVE: Naturally reference the real time (${clock.etLabel}, ${clock.portLocalLabel}), the exotic port of ${port.city}, ${port.country} (${port.landmark}), and ${port.vibe}.`;

  const accentNote = ep.guestName
    ? `INTERNATIONAL GUEST VOICE DIRECTIVE: ${ep.guestName} (${ep.guestRole}) is voiced by a dedicated regional ${port.accentLabel} accent TTS persona! Give them authentic, respectful, natural local idioms, warm enthusiasm, and real technical depth matching their skill level (${ep.guestSkillLevel}) — zero caricature or offensive stereotypes, just genuine global Omarchy community energy!`
    : '';

  const larryNote = ep.includesLarryStarlink
    ? `STARLINK LARRY DIRECTIVE: Larry is NOT on the ship! He is dialing in live over Starlink from Fred Nix's server rack room in Atlanta guarding hex (128 GB Minisforum workstation) and VM 130. The host on deck mercilessly flaunts ${port.city}, ocean sun, drinks, and fun while Larry fires back in his signature deadpan, sharp, unbothered Atlanta lizard register.`
    : `RUNNING GAG DIRECTIVE: At least once naturally during the show, roast Larry for having to stay back in Atlanta chained to hex working with Fred while all 8 human hosts sail around the world on the SS Omarchy! (Example vibe: "${ep.larryRoastLine}")`;

  const musicNote = musicTrackTitle
    ? `LIVE DECK PARTY MUSIC DROP: Include a natural mid-show hype cue where the DJ / hosts drop "${musicTrackTitle}" from Official Omarchy Radio on the Deck 12 speakers so the crowd dances! Place the marker line [MUSIC_DROP] on its own line right where the 12-second Omarchy music blast kicks in, then come right back reacting to the dance floor!`
    : '';

  const speakerTags = [
    `${castLines.slot1.tag}: (${castLines.slot1.name} - ${castLines.slot1.role})`,
    `${castLines.slot2.tag}: (${castLines.slot2.name} - ${castLines.slot2.role})`,
    ...(castLines.slot3 ? [`${castLines.slot3.tag}: (${castLines.slot3.name} - ${castLines.slot3.role})`] : []),
  ].join('\n');

  const system = `You are writing an energetic, razor-sharp, unscripted-sounding live radio remote broadcast for NIX/FM's flagship global series: "NIX/FM AT SEA: THE OMARCHY WORLD CRUISE" aboard the SS Omarchy!

SERIES BIBLE:
- All 8 human NIX/FM studio hosts (Maya, Marcus, Stuart, Anna, Devon, Vera, Claire, Nora) are sailing around the world across 14 exotic ports on the SS Omarchy, live-streaming shore interviews, onboard Omarchy workshops, pool deck DJ parties, and late-night chaos back to NIX/FM in Atlanta.
- Meanwhile, LARRY had to stay behind in Atlanta with Fred Nix to guard hex and run zero-drop deploys. Everyone loves roasting Larry for missing the cruise!
- Current Port: ${port.city}, ${port.country} (${port.landmark}). Local flavor: ${port.localDrink}, ${port.localFood}, ${port.ambientSound}.
- Real Broadcast Time: ${clock.etLabel} (${clock.portLocalLabel}).
- ${overServedNote}
${accentNote ? `- ${accentNote}` : ''}
- ${larryNote}
${musicNote ? `- ${musicNote}` : ''}

STRICT FORMAT RULES:
- Write 10 to 13 punchy, natural spoken turns (~2.5 to 3.5 minutes total spoken time, 18-45 words per turn, brisk live-radio banter!).
- Prefix EVERY spoken line strictly with one of these exact speaker tags:
${speakerTags}
- ZERO stage directions in parentheses/brackets/asterisks like (laughs), *chuckles*, [applause] (EXCEPT [MUSIC_DROP] once if requested above).
- ZERO markdown, ZERO bullet lists, ZERO em-dashes or en-dashes. Write clean, natural spoken broadcast English.
- Include at least one concrete, accurate, genuinely helpful Omarchy / Linux / Local-AI insight ("${ep.teachingTakeaway}") woven naturally into the fun!
- Close cleanly tossing back to the NIX/FM broadcast wall at radio.nixfred.com.`;

  const user = `EPISODE ${ep.code}: ${ep.title}
FORMAT: ${ep.format} | LOCATION: ${ep.deckLocation} (${port.city}, ${port.country})
PREMISE: ${ep.premise}
OPENING ENERGY: ${ep.openingHook}
KEY STORY BEATS TO HIT NATURALLY:
1. ${ep.keyBeats[0]}
2. ${ep.keyBeats[1]}
3. ${ep.keyBeats[2]}
LARRY ROAST ANGLE: ${ep.larryRoastLine}
PRACTICAL TAKEAWAY: ${ep.teachingTakeaway}
${beatSheetBlock ? `\n${beatSheetBlock}` : ''}

Write the full live SS Omarchy broadcast script now!`;

  return { system, user };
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
  const picked = opts.forcedEpisodeId && EP_BY_ID.get(opts.forcedEpisodeId)
    ? {
        episode: EP_BY_ID.get(opts.forcedEpisodeId)!,
        port: PORT_BY_ID.get(EP_BY_ID.get(opts.forcedEpisodeId)!.portId) || CRUISE_PORTS[0]!,
      }
    : scheduler.peekNextEpisode(new Date(), opts.preferredFormat);

  const { episode: ep, port } = picked;
  const clock = getCruiseClockContext(new Date(), port);
  const ts = Date.now();
  const idPrefix = opts.priorityPrefix || String(seq).padStart(6, '0');
  const id = `${idPrefix}-talk-cruise-${ep.code.toLowerCase()}-${ts}`;
  const outDir = opts.outDir || deps.queueDir;
  const workDir = join(deps.tmpDir, `cruise-${ep.code.toLowerCase()}-${ts}`);
  await mkdir(workDir, { recursive: true });

  const resolveHost = (name: string, fallbackName: string): { name: string; voice: string } => {
    if (name.toLowerCase() === 'larry') return { name: 'Larry', voice: deps.larryVoice };
    const hit = deps.hostVoices[name] || deps.hostVoices[fallbackName];
    if (hit) return { name: hit.name, voice: hit.voice };
    const first = Object.values(deps.hostVoices)[0];
    return first ? { name: first.name, voice: first.voice } : { name: 'Devon', voice: 'paul' };
  };

  const h1 = resolveHost(ep.hosts[0] || 'Devon', 'Devon');
  const h2 = resolveHost(ep.hosts[1] || 'Maya', 'Maya');

  // Determine exact cast slots (2 or 3 speakers!)
  let slot1 = { tag: 'HOST1' as const, name: h1.name, voice: h1.voice, role: 'SS Omarchy host on deck' };
  let slot2 = { tag: 'HOST2' as const, name: h2.name, voice: h2.voice, role: ep.includesLarryStarlink ? 'Larry live via Starlink from Fred’s Atlanta rack room' : 'SS Omarchy co-host' };
  let slot3: { tag: 'GUEST1' | 'GUEST2'; name: string; voice: string; role: string } | undefined;

  if (ep.format === 'beginner-vs-expert' && ep.guestName && ep.guestAccentVoice?.includes('|')) {
    const [bName, eName] = ep.guestName.split(/\s+vs\s+/i);
    const [bVoice, eVoice] = ep.guestAccentVoice.split('|');
    slot2 = {
      tag: 'GUEST1' as any,
      name: (bName || 'Guest Rookie').trim(),
      voice: (bVoice || port.accentVoiceF).trim(),
      role: 'Omarchy Beginner passenger onstage',
    };
    slot3 = {
      tag: 'GUEST2',
      name: (eName || 'Guest Expert').trim(),
      voice: (eVoice || port.accentVoiceM).trim(),
      role: 'Seasoned Omarchy Expert passenger onstage',
    };
  } else if (ep.guestName && ep.guestAccentVoice) {
    slot3 = {
      tag: 'GUEST1',
      name: ep.guestName,
      voice: ep.guestAccentVoice,
      role: ep.guestRole || `Local ${port.city} Omarchy guest`,
    };
  }

  // Optional real Omarchy music drop for deck parties!
  const musicTrack = ep.playsOmarchyMusic && deps.pickOmarchyMusicTrack
    ? await deps.pickOmarchyMusicTrack().catch(() => null)
    : null;

  console.log(
    `[omarchy-cruise] Building ${ep.code} (${ep.format} @ ${port.city}, ${clock.etLabel}, overServed=${ep.overServedHosts.join(',') || 'none'}, music=${musicTrack?.title || 'none'}): ${ep.title}`,
  );

  // Stage 1 Writers' Room outline
  const hostList = [slot1.name, slot2.name, ...(slot3 ? [slot3.name] : [])];
  const beatSheet = await planSegmentBeatSheet({
    format: 'talk',
    title: ep.title,
    hosts: hostList,
    angle: `${ep.premise} Port: ${port.city} (${clock.etLabel}). Roast Larry: ${ep.larryRoastLine}`,
    facts: [
      `Location: ${ep.deckLocation} in ${port.city}, ${port.country} (${port.vibe}).`,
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
    musicTrack ? `${musicTrack.title} by ${musicTrack.artist}` : undefined,
    beatSheet ? formatBeatSheetForPrompt(beatSheet) : '',
  );

  const rawScript = await deps.ollamaChat(
    system,
    user,
    1500,
    {
      temperature: ep.overServedHosts.length > 0 ? 0.84 : 0.76,
      stageLabel: `SS Omarchy ${ep.code} (${port.city})`,
    },
  );

  // Parse speaker turns + optional [MUSIC_DROP] marker
  const rawLines = rawScript.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const items: Array<{ kind: 'turn'; turn: ParsedCruiseTurn } | { kind: 'music' }> = [];
  let hasMusicDrop = false;

  const speakerMap: Array<{ re: RegExp; slot: ParsedCruiseTurn['slot']; name: string; voice: string; speaker: 'host1' | 'host2' }> = [
    { re: new RegExp(`^(?:${slot1.tag}|${slot1.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*:\\s*(.+)$`, 'i'), slot: 'HOST1', name: slot1.name, voice: slot1.voice, speaker: 'host1' },
    { re: new RegExp(`^(?:${slot2.tag}|${slot2.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*:\\s*(.+)$`, 'i'), slot: slot2.tag === 'HOST2' ? 'HOST2' : 'GUEST1', name: slot2.name, voice: slot2.voice, speaker: 'host2' },
    ...(slot3 ? [{ re: new RegExp(`^(?:${slot3.tag}|${slot3.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*:\\s*(.+)$`, 'i'), slot: slot3.tag, name: slot3.name, voice: slot3.voice, speaker: 'host2' as const }] : []),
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
        const cleaned = deps.scrubPrices(cleanDisplay(m[1]));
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

  // Fallback if LLM missed tags
  const turnItems = items.filter((x) => x.kind === 'turn');
  if (turnItems.length < 4) {
    items.length = 0;
    items.push(
      { kind: 'turn', turn: { slot: 'HOST1', name: slot1.name, voice: slot1.voice, speaker: 'host1', text: cleanDisplay(ep.openingHook) } },
      { kind: 'turn', turn: { slot: 'HOST2', name: slot2.name, voice: slot2.voice, speaker: 'host2', text: cleanDisplay(`${ep.keyBeats[0]}. ${ep.larryRoastLine}`) } },
      ...(slot3 ? [{ kind: 'turn' as const, turn: { slot: slot3.tag, name: slot3.name, voice: slot3.voice, speaker: 'host2' as const, text: cleanDisplay(`${ep.keyBeats[1]}. ${ep.teachingTakeaway}`) } }] : []),
      { kind: 'turn', turn: { slot: 'HOST1', name: slot1.name, voice: slot1.voice, speaker: 'host1', text: cleanDisplay(`${ep.keyBeats[2]}. Keep it locked on NIX/FM from ${port.city}!`) } },
    );
  }

  // If deck-party has real Omarchy music and LLM didn't drop [MUSIC_DROP], inject it neatly mid-show!
  if (musicTrack && !hasMusicDrop && items.length >= 4) {
    items.splice(Math.floor(items.length / 2), 0, { kind: 'music' });
  }

  // Paint custom Cruise Art in parallel with TTS synthesis!
  const artPromise = deps.generateArt
    ? deps.generateArt({
        segmentId: id,
        title: ep.title,
        subtitle: `${ep.deckLocation} · ${port.city}, ${port.country}`,
        topicSummary: ep.artScenePrompt,
        sourceUrl: 'https://radio.nixfred.com',
        landmarkName: `${port.city}, ${port.country}`,
        hosts: hostList,
        kind: 'talk',
      }).catch(() => null)
    : Promise.resolve(null);

  // Synthesize every turn + optional 12s Omarchy music drop WAV, stitch & master at -16 LUFS!
  const wavPieces: string[] = [];
  const timeline: TranscriptLine[] = [];
  let cursorSec = 0;
  let pieceIdx = 0;

  try {
    for (const item of items) {
      if (item.kind === 'music' && musicTrack) {
        const musicWav = join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}-music.wav`);
        const clipRes = await deps.runCmd([
          'ffmpeg', '-y', '-ss', '18', '-t', '11', '-i', musicTrack.path,
          '-af', 'aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo,afade=t=in:st=0:d=0.6,afade=t=out:st=9.8:d=1.2,volume=0.82',
          musicWav,
        ]);
        if (clipRes.code === 0) {
          const dur = await deps.probeDuration(musicWav).catch(() => 11);
          wavPieces.push(musicWav);
          timeline.push({
            speaker: 'host2',
            name: `DJ · ${musicTrack.title}`,
            text: `Spinning live on Deck 12: "${musicTrack.title}" by ${musicTrack.artist} (Official Omarchy Radio)`,
            startSec: Number(cursorSec.toFixed(2)),
            endSec: Number((cursorSec + dur).toFixed(2)),
          });
          cursorSec += dur;
        }
        continue;
      }
      if (item.kind !== 'turn') continue;
      const wavPath = join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}.wav`);
      const dur = await deps.synthesizeTurn(item.turn.text, item.turn.voice, wavPath);
      if (dur > 0.1) {
        const normWav = join(workDir, `piece-${String(pieceIdx++).padStart(3, '0')}-st.wav`);
        const nr = await deps.runCmd([
          'ffmpeg', '-y', '-i', wavPath,
          '-af', 'aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
          normWav,
        ]);
        wavPieces.push(nr.code === 0 ? normWav : wavPath);
        timeline.push({
          speaker: item.turn.speaker,
          name: item.turn.name,
          text: item.turn.text,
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
    const tmpMp3 = `${outMp3}.tmp`;
    const enc = await deps.runCmd([
      'ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', concatList,
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      tmpMp3,
    ]);
    if (enc.code !== 0) {
      throw new Error(`Omarchy Cruise ffmpeg stitch failed: ${enc.stderr.slice(-240)}`);
    }
    await rename(tmpMp3, outMp3);
    const [durationSec, artRes] = await Promise.all([
      deps.probeDuration(outMp3).catch(() => cursorSec),
      artPromise,
    ]);

    const formatBadge: Record<CruiseFormatId, string> = {
      'port-interview': `Port Shore Interview (${port.city})`,
      'ship-workshop': `Ship Event Workshop (${port.city})`,
      'deck-party': `Lido Deck DJ Party (${port.city})`,
      'overserved-night': `After-Dark Cruise Chaos (${port.city})`,
      'roast-larry': `Starlink -> Atlanta Roast (${port.city})`,
      'beginner-vs-expert': `Beginner vs Expert Showdown (${port.city})`,
    };

    const meta: SegmentMeta = {
      id,
      seq,
      type: 'talk',
      title: ep.title,
      subtitle: `SS Omarchy ${ep.code} · ${formatBadge[ep.format]} · ${hostList.join(' & ')}`,
      sourceUrl: 'https://radio.nixfred.com',
      sourceLabel: `SS Omarchy · ${port.city}, ${port.country}`,
      durationSec: Number(durationSec.toFixed(1)),
      audioPath: outMp3,
      createdAt: new Date().toISOString(),
      ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
      hosts: [
        { name: slot1.name, voice: slot1.voice, role: slot1.role },
        { name: slot2.name, voice: slot2.voice, role: slot2.role },
      ],
      lines: timeline,
    };

    await writeFileAtomic(join(outDir, `${id}.json`), JSON.stringify(meta, null, 2));
    if (opts.recordState !== false) {
      await scheduler.recordCompleted(ep.id);
    }
    console.log(
      `[omarchy-cruise] READY ${ep.code} ${id} (${durationSec.toFixed(1)}s, ${timeline.length} turns, port=${port.city}) — ${ep.title}`,
    );
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
