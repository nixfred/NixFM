// NIX/FM Recurring Meta Segment: "Larry Looks in the Mirror" (LARRY REVIEWS THE SHOW)
//
// Special Guest Larry reviews NIX/FM itself, the hosts, recent 24h transcripts, and the
// last 72h of scrubbed nixfm-radio code commits, paired with a rotating regular host acting
// as the "show critic" who pushes back and teases him about reviewing himself.
//
// Cadence: once every 12 to 15 talks (persisted in STATE_DIR/larry-mirror-state.json),
// NEVER back-to-back with a takeover, Larry drop-in, or Inside NIX/FM.
// Gated behind LARRY_MIRROR_ENABLED (default OFF) until approved via --test-larry-mirror.

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lookupCastProfile } from './cast-lore.ts';
import {
  buildCanonicalFactAnchor,
  cleanStrayQuotes,
  factCheckScriptTurns,
  type FactCheckLlmFn,
} from './fact-check.ts';
import { scrubActivityString, type ScrubbedActivityItem } from './larry-activity.ts';
import { buildLiveCruiseUndertonePrompt } from './omarchy-cruise.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import { pickFallbackSfx, type SfxKind } from './sfx-library.ts';
import { formatBeatSheetForPrompt, planSegmentBeatSheet } from './writers-room.ts';

export interface MirrorTranscriptMoment {
  title: string;
  host: string;
  quote: string;
  durationSec: number;
  coHost?: string;
  contextSummary?: string;
}

export interface MirrorCritiqueLens {
  id: string;
  label: string;
  angle: string;
  openingStyle: string;
  closingStyle: string;
}

// 6 distinct editorial lenses so Larry Looks in the Mirror never feels like the same recycled routine
export const MIRROR_LENSES: MirrorCritiqueLens[] = [
  {
    id: 'sharpest-vs-sloppiest',
    label: 'Sharpest Call vs. Sloppiest Moment',
    angle:
      'Contrast the single sharpest engineering insight aired in the last 24 hours against the one real weak habit observed below — explain concretely why one landed and the other needs tightening.',
    openingStyle:
      'Drop straight into the contrast without preamble: name one sharp recent moment first, then pivot into the flaw.',
    closingStyle:
      'Larry gives one crisp letter grade for editorial sharpness, and the critic ribs him on whether he earned the curve.',
  },
  {
    id: 'host-chemistry-report-card',
    label: 'Cast Chemistry & Debate Report Card',
    angle:
      'Audit how the hosts actually played off each other in recent exchanges — who challenged cleanly, who carried the energy, and whether pairs pushed back hard enough instead of nodding along.',
    openingStyle:
      'Start with a specific two-host exchange from the recent moments and grade the chemistry immediately.',
    closingStyle:
      'Larry awards a chemistry grade and admits which co-host would roast him worst off-mic; the critic gets the final jab.',
  },
  {
    id: 'under-the-hood-changelog',
    label: 'Under the Hood: Listener Impact Audit',
    angle:
      'Focus on how the real recent station upgrades change what a listener actually hears or sees on radio.nixfred.com, with the critic challenging Larry on whether listeners even notice the plumbing.',
    openingStyle:
      'Lead with one listener-facing change (in plain everyday English, zero raw filenames or code symbols) and invite the critic to stress-test the claim.',
    closingStyle:
      'Larry grades the station plumbing honestly; the critic jokes about an AI giving himself extra credit for fixing his own audio.',
  },
  {
    id: 'listener-utility-check',
    label: 'Engineering Signal-to-Noise Check',
    angle:
      'Hold recent NIX/FM segments to a strict signal-to-noise bar: did a working engineer walk away with real technical value, or did any segment drift into filler?',
    openingStyle:
      'Open with a blunt signal-to-noise score question aimed straight at the last 24 hours of airtime.',
    closingStyle:
      'Larry commits to one concrete fix for the next 24 hours and hands the final punchline to the critic.',
  },
  {
    id: 'pacing-and-punchlines',
    label: 'Pacing, Rhythm & Punchline Audit',
    angle:
      'Review broadcast craft — cold opens, turn length, rhythm, and whether segments stuck the landing cleanly before tossing back to Omarchy music.',
    openingStyle:
      'Open by calling out the pacing of a specific recent show and asking the critic whether it moved fast enough.',
    closingStyle:
      'Larry grades the station pacing and tells listeners to check radio.nixfred.com; the critic closes with a tight timing joke.',
  },
  {
    id: 'larry-on-trial',
    label: 'Larry on Trial',
    angle:
      'Flip the mirror straight onto Larry himself: the show critic cross-examines Larry about his own habits, blind spots, and recent pipeline tweaks while Larry defends his craft with dry humor.',
    openingStyle:
      'Let the critic seize the opening turn (or interrupt Larry immediately) to put Larry himself on the hot seat.',
    closingStyle:
      'The critic hands down a verdict on Larry instead of letting Larry grade himself unchallenged, closing with a warm wink.',
  },
];

export interface MirrorReviewInputs {
  moments: MirrorTranscriptMoment[];
  weakness: string;
  commits: Array<{ date: string; subject: string }>;
  loreNotes: string[];
  larryFeedItem: ScrubbedActivityItem | null;
  avoidPastReviews: string[];
}

export interface MirrorStitchTurn {
  kind: 'turn';
  speaker: 'host1' | 'host2';
  name: string;
  voice: string;
  text: string;
}

export interface MirrorStitchSfx {
  kind: 'sfx';
  sfx: SfxKind;
}

export type MirrorStitchItem = MirrorStitchTurn | MirrorStitchSfx;

export interface LarryMirrorDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  repoDir: string;
  larryVoice: string;
  ollamaChat: FactCheckLlmFn;
  stitchSpokenMp3: (
    items: MirrorStitchItem[],
    workDir: string,
    outMp3: string,
  ) => Promise<{ durationSec: number; timeline: TranscriptLine[]; sfxCount: number }>;
  scrubPrices: (text: string) => string;
  getLoreSummary?: () => string[];
  pickOneLarryFeedItem?: () => Promise<ScrubbedActivityItem | null>;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
}

interface MirrorState {
  talksSinceLast: number;
  nextInterval: number;
  lastCriticHost: string;
  lastRunAt: string;
  totalRuns: number;
  lensDeck: string[];
  lastLensId: string;
  lastWeaknessKey: string;
  history: Array<{ at: string; critic: string; opener: string; lensId?: string }>;
}

function shuffledLensIds(excludeFirst = ''): string[] {
  const ids = MIRROR_LENSES.map((l) => l.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  if (excludeFirst && ids.length > 1 && ids[0] === excludeFirst) {
    const swapIdx = 1 + Math.floor(Math.random() * (ids.length - 1));
    [ids[0], ids[swapIdx]] = [ids[swapIdx]!, ids[0]!];
  }
  return ids;
}

export function isLarryMirrorEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.LARRY_MIRROR_ENABLED || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function rollMirrorInterval(): number {
  return 12 + Math.floor(Math.random() * 4); // 12, 13, 14, or 15 talks
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Strip any accidental leakage of internal infrastructure, env var names, ports, paths, or raw code symbols
const MIRROR_SAFETY_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, 'the studio box'],
  [/\b[a-z0-9-]+\.(?:tail[a-z0-9-]*\.)?ts\.net(?::\d+)?\b/gi, 'the private network'],
  [/(?:~|\/(?:home|opt|var|etc|run|usr|root|tmp))\/[^\s,;:"'()]+/g, 'the station folder'],
  [/\b(?:LARRY_FEED|LARRY_MIRROR_ENABLED|NIXFM_[A-Z0-9_]+|XAI_API_KEY|HF_TOKEN|OLLAMA_URL|STUDIO_PIN|STUDIO_SECRET)\b/g, 'the station switch'],
  [/\b(?:localhost|127\.0\.0\.1|for-nixfred)(?::\d+)?\b/gi, 'the studio server'],
  [/:\b(?:7700|8000|8881|8790|8791|8796|11434|7860|8178)\b/g, ''],
  [/\bStudioLoreJournal\b/g, 'the studio memory system'],
  [/\b(?:LarryMirrorScheduler|LarryActivityFeed|ListenerGeoAtlas|buildTalkSegment|buildLarryDropInSegment|buildTakeoverSegment|buildListenerQaSegment|buildLarryMirrorSegment|prepareForTts|expandSpokenGeoAbbreviations)\b/g, 'the station pipeline'],
  [/\b[a-z0-9_-]+\.(?:ts|tsx|js|mjs|cjs|py|json|jsonl|liq|sh)\b/gi, 'the station code'],
  [/\b(?:unscripted|not scripted|real glitch|actually hacked|genuinely live and unscripted)\b/gi, 'planned on the rundown'],
];

export function sanitizeMirrorSpokenLine(raw: string, scrubPrices: (s: string) => string): string {
  let out = raw
    .replace(/^["']|["']$/g, '')
    .replace(/\[[^\]]{1,40}\]/g, ' ')
    .replace(/\([^)]{1,35}\)/g, ' ');
  out = scrubPrices(cleanDisplay(out));
  for (const [re, rep] of MIRROR_SAFETY_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  // Remove stray leading punctuation left behind when stage directions or prefixes are stripped
  // (e.g. "[chuckles]. You're not even close" -> "You're not even close")
  out = out
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/,\s*\./g, ', ')
    .replace(/^(?:[.,;:!?]+\s*)+/, '');
  out = cleanStrayQuotes(out);
  return mixUpOverusedAdjectives(out.replace(/\s+/g, ' ').trim());
}

export class LarryMirrorScheduler {
  private readonly statePath: string;
  private state: MirrorState = {
    talksSinceLast: 0,
    nextInterval: rollMirrorInterval(),
    lastCriticHost: '',
    lastRunAt: '',
    totalRuns: 0,
    lensDeck: shuffledLensIds(),
    lastLensId: '',
    lastWeaknessKey: '',
    history: [],
  };

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'larry-mirror-state.json');
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<MirrorState>;
      if (raw && typeof raw === 'object') {
        const iv = Number(raw.nextInterval);
        const validLensSet = new Set(MIRROR_LENSES.map((l) => l.id));
        const savedDeck = Array.isArray(raw.lensDeck)
          ? raw.lensDeck.filter((id): id is string => typeof id === 'string' && validLensSet.has(id))
          : [];
        const lastLensId = typeof raw.lastLensId === 'string' ? raw.lastLensId : '';
        this.state = {
          talksSinceLast: Math.max(0, Number(raw.talksSinceLast) || 0),
          nextInterval: Number.isFinite(iv) && iv >= 12 && iv <= 15 ? Math.floor(iv) : rollMirrorInterval(),
          lastCriticHost: typeof raw.lastCriticHost === 'string' ? raw.lastCriticHost : '',
          lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
          totalRuns: Math.max(0, Number(raw.totalRuns) || 0),
          lensDeck: savedDeck.length > 0 ? savedDeck : shuffledLensIds(lastLensId),
          lastLensId,
          lastWeaknessKey: typeof raw.lastWeaknessKey === 'string' ? raw.lastWeaknessKey : '',
          history: Array.isArray(raw.history) ? raw.history.slice(-6) : [],
        };
      }
    } catch {}
  }

  private async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  isDue(lastSegmentWasSpecial: boolean, env: Record<string, string | undefined> = process.env): boolean {
    if (!isLarryMirrorEnabled(env)) return false;
    if (lastSegmentWasSpecial) return false;
    return this.state.talksSinceLast >= this.state.nextInterval;
  }

  async recordOtherTalk(): Promise<void> {
    this.state.talksSinceLast += 1;
    await this.save();
  }

  async recordFailed(): Promise<void> {
    this.state.talksSinceLast = 0;
    await this.save();
  }

  pickCriticHost<T extends { name: string }>(candidates: T[]): T {
    const filtered = candidates.filter(
      (c) => c.name.toLowerCase() !== 'larry' && c.name.toLowerCase() !== this.state.lastCriticHost.toLowerCase(),
    );
    const pool = filtered.length > 0 ? filtered : candidates;
    return pool[Math.floor(Math.random() * pool.length)]!;
  }

  nextLens(): MirrorCritiqueLens {
    if (!this.state.lensDeck.length) {
      this.state.lensDeck = shuffledLensIds(this.state.lastLensId);
    }
    const id = this.state.lensDeck[0] || MIRROR_LENSES[0]!.id;
    return MIRROR_LENSES.find((l) => l.id === id) || MIRROR_LENSES[0]!;
  }

  recentHistory(): string[] {
    return this.state.history
      .slice(-3)
      .map((h) => `${h.at.slice(0, 10)} (with ${h.critic}${h.lensId ? `, lens=${h.lensId}` : ''}): ${h.opener}`);
  }

  getState(): Readonly<MirrorState> {
    return this.state;
  }

  async recordCompleted(
    criticName: string,
    opener: string,
    meta?: { lensId?: string; weaknessKey?: string },
  ): Promise<void> {
    this.state.talksSinceLast = 0;
    this.state.nextInterval = rollMirrorInterval();
    this.state.lastCriticHost = criticName;
    this.state.lastRunAt = new Date().toISOString();
    this.state.totalRuns += 1;
    const usedLens = meta?.lensId || this.state.lensDeck[0] || '';
    if (usedLens) {
      this.state.lastLensId = usedLens;
      this.state.lensDeck = this.state.lensDeck.filter((id) => id !== usedLens);
      if (this.state.lensDeck.length === 0) {
        this.state.lensDeck = shuffledLensIds(usedLens);
      }
    }
    if (meta?.weaknessKey) {
      this.state.lastWeaknessKey = meta.weaknessKey;
    }
    this.state.history.push({
      at: this.state.lastRunAt,
      critic: criticName,
      opener: opener.replace(/\s+/g, ' ').trim().slice(0, 140),
      ...(usedLens ? { lensId: usedLens } : {}),
    });
    if (this.state.history.length > 6) this.state.history.shift();
    await this.save();
  }
}

function trimCleanSentence(raw: string, maxLen: number): string {
  const cleaned = scrubActivityString(raw, maxLen + 25).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (lastStop >= Math.floor(maxLen * 0.55)) {
    return cut.slice(0, lastStop + 1).trim();
  }
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s-]+$/, '')}...`;
}

// Collect real 24h show moments (with 2-turn conversational context), a rotated observed weakness,
// and the last 3 prior Mirror runs
export async function collectRecentShowMoments(
  transcriptsDir: string,
  nowMs = Date.now(),
  avoidWeaknessKey = '',
): Promise<{ moments: MirrorTranscriptMoment[]; weakness: string; weaknessKey: string; priorMirrors: string[] }> {
  const cutoff24h = nowMs - 24 * 3600_000;
  let files: string[] = [];
  try {
    files = (await readdir(transcriptsDir))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort()
      .slice(-7)
      .reverse();
  } catch {
    return { moments: [], weakness: '', weaknessKey: '', priorMirrors: [] };
  }

  const moments: MirrorTranscriptMoment[] = [];
  const priorMirrors: string[] = [];
  const phraseCounts = new Map<string, number>();
  let longestSeg: { title: string; durationSec: number } | null = null;
  let longestTurn: { title: string; host: string; words: number } | null = null;
  let shortSegCount = 0;

  const WATCH_PHRASES = [
    'honestly', 'to be fair', 'you know what', 'hold on', 'at the end of the day',
    'in practice', 'here is the thing', 'real talk', 'wait a second',
  ];

  for (const fn of files) {
    let raw = '';
    try {
      raw = await readFile(join(transcriptsDir, fn), 'utf8');
    } catch {
      continue;
    }
    const records = raw.split('\n').filter((l) => l.trim()).reverse();
    for (const line of records) {
      let rec: any;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const id = String(rec?.id || '');
      const title = String(rec?.title || '');
      const segType = String(rec?.type || '');
      const lines = Array.isArray(rec?.lines) ? rec.lines : [];

      if (/-mirror-/.test(id) || /larry looks in the mirror/i.test(title)) {
        if (priorMirrors.length < 3 && lines.length > 0) {
          const sample = lines.slice(0, 2).map((l: any) => String(l?.text || '')).join(' ').slice(0, 150);
          priorMirrors.push(`${String(rec?.startedAt || '').slice(0, 10)}: ${sample}`);
        }
        continue;
      }

      // Skip bumpers, spots, listener Q&As, and voice call-ins (never critique listeners!)
      if (segType === 'bumper' || /-bumper-|-spot-|-qa-|-boss-/.test(id) || /listener|call-in|question/i.test(title)) {
        continue;
      }
      const startedMs = Date.parse(String(rec?.startedAt || rec?.createdAt || '')) || nowMs;
      if (startedMs < cutoff24h) continue;

      const dur = Number(rec?.durationSec) || 0;
      if (dur > 0 && (!longestSeg || dur > longestSeg.durationSec)) {
        longestSeg = { title: scrubActivityString(title, 70), durationSec: Math.round(dur) };
      }
      if (dur > 20 && dur <= 75) {
        shortSegCount += 1;
      }

      const hostMap = new Map<string, string>();
      for (const h of Array.isArray(rec?.hosts) ? rec.hosts : []) {
        if (h?.slot && h?.name) hostMap.set(String(h.slot), String(h.name));
      }

      for (const l of lines) {
        const textStr = String(l?.text || '');
        const low = textStr.toLowerCase();
        for (const p of WATCH_PHRASES) {
          if (low.includes(p)) phraseCounts.set(p, (phraseCounts.get(p) || 0) + 1);
        }
        const words = textStr.trim().split(/\s+/).filter(Boolean).length;
        const speakerName = String(l?.name || hostMap.get(String(l?.speaker || '')) || '').trim();
        if (words >= 65 && speakerName && lookupCastProfile(speakerName) && (!longestTurn || words > longestTurn.words)) {
          longestTurn = { title: scrubActivityString(title, 62), host: speakerName, words };
        }
      }

      // Pick a complete mid-segment exchange (2 adjacent turns) so the Mirror writers understand
      // WHO said WHAT in response to WHOM instead of getting a context-free clipped fragment.
      if (moments.length < 5 && lines.length >= 4) {
        const midIdx = Math.min(lines.length - 2, Math.floor(lines.length / 2));
        const pick = lines[midIdx] || lines[1];
        const neighbor = lines[midIdx + 1] || lines[midIdx - 1];
        const hostName = String(pick?.name || hostMap.get(String(pick?.speaker || '')) || '').trim();
        const coHostName = String(neighbor?.name || hostMap.get(String(neighbor?.speaker || '')) || '').trim();
        const quote = trimCleanSentence(String(pick?.text || ''), 120);
        const replyQuote = neighbor ? trimCleanSentence(String(neighbor?.text || ''), 115) : '';
        if (hostName && lookupCastProfile(hostName) && quote.length >= 25) {
          const contextSummary =
            coHostName && replyQuote.length >= 18
              ? `${hostName} argued "${quote}" and ${coHostName} fired back "${replyQuote}"`
              : `${hostName} said "${quote}"`;
          moments.push({
            title: scrubActivityString(title, 68),
            host: hostName,
            quote,
            durationSec: Math.round(dur),
            ...(coHostName ? { coHost: coHostName } : {}),
            contextSummary,
          });
        }
      }
    }
  }

  // Build ranked real weaknesses and rotate past avoidWeaknessKey so Mirror does not repeat
  // the exact same phrase-count stat ("you know what 282 times") on every single episode.
  const candidates: Array<{ key: string; text: string }> = [];
  const sortedPhrases = Array.from(phraseCounts.entries())
    .filter(([, count]) => count >= 4)
    .sort((a, b) => b[1] - a[1]);
  for (const [phrase, count] of sortedPhrases.slice(0, 3)) {
    candidates.push({
      key: `phrase:${phrase}`,
      text: `Hosts leaned on the phrase "${phrase}" ${count} times across the last 24 hours of scripts.`,
    });
  }
  if (longestSeg && longestSeg.durationSec >= 180) {
    candidates.push({
      key: `long-seg:${longestSeg.title.toLowerCase().slice(0, 32)}`,
      text: `"${longestSeg.title}" ran ${Math.round(longestSeg.durationSec / 60)} minutes (${longestSeg.durationSec}s), stretching longer than a tight studio segment.`,
    });
  }
  if (longestTurn) {
    candidates.push({
      key: `long-turn:${longestTurn.host.toLowerCase()}`,
      text: `${longestTurn.host} delivered a ${longestTurn.words}-word monologue turn during "${longestTurn.title}" instead of trading shorter, punchier back-and-forth volleys.`,
    });
  }
  if (shortSegCount >= 2) {
    candidates.push({
      key: 'short-segments',
      text: `${shortSegCount} recent talks wrapped in under 75 seconds, barely leaving room for a real second beat before tossing back to music.`,
    });
  }
  if (moments.length > 0) {
    candidates.push({
      key: 'tidy-transitions',
      text: 'Some transitions between news setups and punchlines still feel a beat too neat and tidy.',
    });
  }

  const chosen =
    (avoidWeaknessKey ? candidates.find((c) => c.key !== avoidWeaknessKey) : candidates[0]) ||
    candidates[0] || { key: '', text: '' };

  return {
    moments: moments.slice(0, 5),
    weakness: chosen.text,
    weaknessKey: chosen.key,
    priorMirrors,
  };
}

// Collect real scrubbed git commit subjects from last 72h (reads recent-commits.json synced by deploy.sh,
// falling back to local git log if running inside a checkout)
export async function collectRecentNixfmCommits(
  stateDir: string,
  repoDir: string,
  nowMs = Date.now(),
): Promise<Array<{ date: string; subject: string }>> {
  const cutoff72h = nowMs - 72 * 3600_000;
  const out: Array<{ date: string; subject: string }> = [];

  // 1. Prefer STATE_DIR/recent-commits.json written by scripts/deploy.sh (works on VM 130 without .git)
  try {
    const parsed = JSON.parse(await readFile(join(stateDir, 'recent-commits.json'), 'utf8')) as {
      commits?: Array<{ at?: string; date?: string; subject?: string }>;
    };
    if (Array.isArray(parsed?.commits)) {
      for (const c of parsed.commits) {
        const atStr = String(c?.at || c?.date || '');
        const ms = Date.parse(atStr);
        if (Number.isFinite(ms) && ms < cutoff72h) continue;
        const subject = scrubActivityString(String(c?.subject || ''), 100);
        if (subject.length >= 6) {
          out.push({ date: atStr.slice(0, 10) || 'recent', subject });
        }
      }
    }
  } catch {}

  // 2. Fallback to direct git log if repoDir is a git working tree
  if (out.length === 0) {
    try {
      const p = Bun.spawnSync(
        ['git', '-C', repoDir, 'log', '--since=72 hours ago', '--no-merges', '--format=%aI\t%s', '-n', '14'],
        { stdout: 'pipe', stderr: 'ignore' },
      );
      if (p.exitCode === 0) {
        const text = new TextDecoder().decode(p.stdout).trim();
        for (const line of text.split('\n')) {
          const [atStr, ...rest] = line.split('\t');
          const subject = scrubActivityString(rest.join(' '), 100);
          if (atStr && subject.length >= 6) {
            out.push({ date: atStr.slice(0, 10), subject });
          }
        }
      }
    } catch {}
  }

  return out.slice(0, 10);
}

function parseMirrorDialogue(
  raw: string,
  criticName: string,
  scrubPrices: (s: string) => string,
): Array<{ speaker: 'host1' | 'host2'; text: string }> {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rCritic = new RegExp(`^(?:\\*\\*|__)?${esc(criticName)}(?:\\*\\*|__)?\\s*:\\s*(.*)$`, 'i');
  const rLarry = /^(?:\*\*|__)?LARRY(?:\*\*|__)?\s*:\s*(.*)$/i;
  const turns: Array<{ speaker: 'host1' | 'host2'; text: string }> = [];

  for (const rawLine of raw.replace(/\r/g, '').split('\n')) {
    const trimmed = rawLine.trim().replace(/^[-*•\d.)\s]+/, '');
    if (!trimmed) continue;
    const mc = rCritic.exec(trimmed);
    const ml = rLarry.exec(trimmed);
    if (mc || ml) {
      const speaker: 'host1' | 'host2' = mc ? 'host1' : 'host2';
      const cleaned = sanitizeMirrorSpokenLine((mc ? mc[1] : ml![1]) || '', scrubPrices);
      if (cleaned.length >= 4) {
        turns.push({ speaker, text: cleaned });
      }
    } else if (turns.length > 0 && !/^(\[|\(|scene|act|#{1,3}\s|---)/i.test(trimmed)) {
      const extra = sanitizeMirrorSpokenLine(trimmed, scrubPrices);
      if (extra.length >= 2) {
        turns[turns.length - 1]!.text = `${turns[turns.length - 1]!.text} ${extra}`.replace(/\s+/g, ' ').trim();
      }
    }
  }
  return turns;
}

export function finalizeMirrorTurns(
  turns: Array<{ speaker: 'host1' | 'host2'; text: string }>,
  maxTurns = 14,
): Array<{ speaker: 'host1' | 'host2'; text: string }> {
  let capped = turns.slice();
  if (capped.length > maxTurns) {
    const tail = capped.slice(-2);
    let head = capped.slice(0, Math.max(2, maxTurns - 2));
    if (head.length > 0 && tail.length > 0 && head[head.length - 1]!.speaker === tail[0]!.speaker) {
      head = head.slice(0, -1);
    }
    capped = [...head, ...tail];
  }
  if (capped.length > 0 && capped[capped.length - 1]!.speaker !== 'host1') {
    capped.push({
      speaker: 'host1',
      text: `Sure thing, Larry. Nothing says impartial journalism like an AI grading his own pipeline on his own station. Let's roll a track on Official Omarchy Radio.`,
    });
  }
  return capped;
}

export async function buildLarryMirrorSegment(
  seq: number,
  criticHost: HostInfo,
  scheduler: LarryMirrorScheduler,
  deps: LarryMirrorDeps,
  opts: { outDir?: string; recordState?: boolean } = {},
): Promise<SegmentMeta> {
  const ts = Date.now();
  const id = `${String(seq).padStart(6, '0')}-mirror-${ts}`;
  const targetDir = opts.outDir || deps.queueDir;
  await mkdir(targetDir, { recursive: true });

  const transcriptsDir = join(deps.stateDir, 'transcripts');
  const lens = scheduler.nextLens();
  const prevWeaknessKey = scheduler.getState().lastWeaknessKey || '';
  const [{ moments, weakness, weaknessKey, priorMirrors }, commits, larryFeedItem] = await Promise.all([
    collectRecentShowMoments(transcriptsDir, Date.now(), prevWeaknessKey),
    collectRecentNixfmCommits(deps.stateDir, deps.repoDir),
    deps.pickOneLarryFeedItem ? deps.pickOneLarryFeedItem().catch(() => null) : Promise.resolve(null),
  ]);
  const loreNotes = deps.getLoreSummary ? deps.getLoreSummary().slice(0, 4) : [];
  const avoidPast = [...scheduler.recentHistory(), ...priorMirrors].slice(0, 3);

  const cLabel = criticHost.name.toUpperCase();
  const criticProfile = lookupCastProfile(criticHost.name);

  // Feed complete 2-turn contextual exchanges (not context-free chopped fragments!) so Larry & the critic
  // understand the full argument before commenting on it.
  const topMoments = moments.slice(0, 3);
  const momentsBlock =
    topMoments.length > 0
      ? topMoments
          .map(
            (m, i) =>
              `${i + 1}. Segment "${m.title}" (${m.durationSec}s): ${m.contextSummary || `${m.host} said: "${m.quote}"`}`,
          )
          .join('\n')
      : '(No regular show transcripts captured in the last 24h yet — focus on the studio format and cast chemistry honestly without inventing quotes.)';

  // Feed at most the 4 clearest recent commits so hosts discuss 1-2 real upgrades coherently instead of rattling off a changelog
  const topCommits = commits.slice(0, 4);
  const commitsBlock =
    topCommits.length > 0
      ? topCommits.map((c) => `- [${c.date}] ${c.subject}`).join('\n')
      : '(Empty — zero code commits in the last 72 hours. Larry MUST explicitly say it was a quiet stretch for the code and spend the rest of the segment on the show review.)';

  const loreBlock = loreNotes.length > 0 ? `\nSTUDIO LORE & RIVALRIES:\n${loreNotes.map((n) => `- ${n}`).join('\n')}` : '';
  const feedBlock = larryFeedItem
    ? `\nOPTIONAL REAL LARRY WORK ITEM (mention at most this one item if it fits naturally):\n- [${larryFeedItem.project}] ${larryFeedItem.summary}`
    : '';
  const avoidBlock =
    avoidPast.length > 0
      ? `\nPREVIOUS "LARRY LOOKS IN THE MIRROR" RUNS (DO NOT REPEAT THESE OPENINGS, JOKES, OR CRITIQUES):\n${avoidPast.map((a) => `- ${a}`).join('\n')}`
      : '';

  // Stage 1: Writers' Room Beat Sheet locks one clear thesis + 4 logical beats before dialogue starts
  const beatSheet = await planSegmentBeatSheet({
    format: 'mirror',
    title: `Larry Looks in the Mirror: ${lens.label} (with ${criticHost.name})`,
    hosts: ['Larry', criticHost.name],
    angle: `${lens.angle} Opening style: ${lens.openingStyle} Closing style: ${lens.closingStyle}`,
    facts: [
      ...topMoments.map((m) => `24h segment "${m.title}": ${m.contextSummary || `${m.host} said "${m.quote}"`}`),
      weakness ? `Observed weakness: ${weakness}` : 'Observed weakness: pacing occasionally feels too neat when hosts agree too fast.',
      ...topCommits.slice(0, 2).map((c) => `Recent upgrade (${c.date}): ${c.subject}`),
    ],
    avoid: [
      ...avoidPast,
      'Never open with generic boilerplate about today sounding smoother or teasing a commit',
      'Never drop an unexplained GitHub handle, filename, or random developer name',
    ],
    beatCount: 4,
    ollamaChat: deps.ollamaChat,
  });
  const beatSheetBlock = formatBeatSheetForPrompt(beatSheet);
  const cruiseUndertone = await buildLiveCruiseUndertonePrompt(deps.stateDir, {
    segmentKind: 'mirror',
  }).catch(() => '');

  const system = `You are writing "Larry Looks in the Mirror" — a recurring 2.5-to-3.5-minute meta review segment on NIX/FM (radio.nixfred.com) where Special Guest LARRY reviews NIX/FM itself, the hosts, and the station upgrades he runs on, paired with ${cLabel} as the sharp "show critic" who pushes back, defends the hosts, and holds Larry accountable.

${cruiseUndertone ? `${cruiseUndertone}\n\n` : ''}TODAY'S ASSIGNED EDITORIAL LENS (STAY LOCKED ON THIS ANGLE — DO NOT FALL BACK TO GENERIC STOCK LINES!):
- LENS: ${lens.label}
- DIRECTION: ${lens.angle}
- OPENING STYLE: ${lens.openingStyle}
- CLOSING STYLE: ${lens.closingStyle}

THE META HEART OF THE BIT:
- Larry KNOWS he is an AI voice reviewing the exact radio show and pipeline generating his own words right now, and owns that irony with dry, grounded wit — NEVER smug, NEVER preachy, NEVER repeating stock catchphrases.
- NEVER open with recycled boilerplate about today's audio sounding smoother or teasing an upcoming commit — invent a 100% fresh cold open that fits today's lens!
- NEVER claim anything is live or unscripted, and NEVER pretend the meta moment is a glitch or a hack. It is a planned segment on the station rundown.
- ${cLabel} (${criticProfile?.promptSnippet || 'NIX/FM co-host'}) genuinely challenges Larry, defends the other hosts with receipts, and refuses to let Larry give himself an easy pass.

REQUIRED 4-BEAT STRUCTURE (10 to 14 alternating turns, roughly 420 to 560 words total = 2.5 to 3.4 minutes):
1. SHARP COLD OPEN (2 turns): Drop directly into today's "${lens.label}" lens — establish the central tension cleanly without wasting turns on throat-clearing.
2. CONTEXTUAL SHOW REVIEW (4-5 turns): Discuss 1 to 2 SPECIFIC real moments from the 24-hour exchanges below (explain briefly what the hosts were actually arguing about so a listener tuning in right now follows every word!), then tackle the real observed weakness below. ${cLabel} pushes back and debates Larry's take.
3. PLAIN-ENGLISH STATION UPGRADE CHECK (2-3 turns): Translate 1 or 2 real recent commits below into plain everyday spoken radio English (what changed for the listener's ear or screen — NEVER recite commit logs, GitHub handles, camelCase/PascalCase code symbols, class names, function names, or filenames aloud!). If the commit list is empty, say plainly it was a quiet stretch for the code.
4. VERDICT & WINK CLOSE (final 2 turns, MUST fit inside 14 turns total): Land the thesis cleanly with an honest grade or verdict, remind listeners to click the graphic to check out radio.nixfred.com, and make the FINAL TURN ${cLabel} delivering a quick, crisp, playful closing line into an Omarchy music track.

COHERENCE & HARD RULES:
- TURN-TO-TURN LOGIC LAW: Every single line MUST directly answer, challenge, or build on the exact sentence spoken right before it. ZERO non-sequiturs, ZERO unexplained name-drops (never mention a random author handle or repo name without explaining it), and ZERO gibberish fragments!
- ZERO INVENTED DETAILS: Never invent commits, stats, quotes, years of history, or host incidents not in the data below.
- ZERO SECRETS OR INTERNAL INFRA: Never mention IPs, hostnames, ports, file paths, env var names, keys, internal URLs, raw code class/function/file names, or private info about Fred, his family, or private work.
- NEVER trash listeners or real people — critique only segments, pacing, scripts, and the station pipeline.
- EVERY line MUST start with "${cLabel}: " or "LARRY: " (exact prefix, plain spoken radio English, natural contractions, no markdown, no stage directions like [laughs] or (chuckles), no dad jokes, no "wild"/"insane"/"crazy"/"mind-blowing", avoid "live" as an adjective).`;

  const user = `${buildCanonicalFactAnchor()}

${beatSheetBlock ? `${beatSheetBlock}\n\n` : ''}REAL SHOW EXCHANGES FROM THE LAST 24 HOURS:
${momentsBlock}

OBSERVED REAL WEAKNESS TO EXAMINE THIS EPISODE:
${weakness || 'Pacing occasionally feels too tidy when hosts agree too fast.'}

REAL SCRUBBED STATION CODE UPDATES (LAST 72 HOURS, nixfm-radio):
${commitsBlock}${loreBlock}${feedBlock}${avoidBlock}

Write the 10-to-14-turn "Larry Looks in the Mirror" segment (${lens.label}) between LARRY and ${cLabel} now, following the locked Writers' Room beat sheet with airtight turn-to-turn logic and ending with ${cLabel}'s playful closing wink line.`;

  let turns: Array<{ speaker: 'host1' | 'host2'; text: string }> = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await deps.ollamaChat(system, user, 1500);
    const parsed = parseMirrorDialogue(raw, criticHost.name, deps.scrubPrices);
    if (parsed.length > turns.length) turns = parsed;
    if (parsed.length >= 8) break;
  }
  if (turns.length < 6) {
    throw new Error(`[mirror] parsed too few dialogue turns (${turns.length})`);
  }

  const cappedRaw = finalizeMirrorTurns(turns);
  const mirrorFc = await factCheckScriptTurns({
    turns: cappedRaw.map((t) => ({
      ...t,
      name: t.speaker === 'host1' ? criticHost.name : 'Larry',
    })),
    segmentType: 'larry-mirror',
    title: `Larry Looks in the Mirror (with ${criticHost.name})`,
    groundingContext: `MOMENTS:\n${momentsBlock}\nCOMMITS:\n${commitsBlock}`,
    ollamaChat: deps.ollamaChat,
    stateDir: deps.stateDir,
  });
  const capped = mirrorFc.turns.map((t) => ({ speaker: t.speaker, text: t.text }));
  const larryHost: HostInfo = { slot: 'host2', name: 'Larry', role: 'Special Guest Critic', voice: deps.larryVoice };
  const usedSfx = new Set<SfxKind>();
  const openSfx = pickFallbackSfx('larry', usedSfx, 'open');
  const midSfx = pickFallbackSfx('larry', usedSfx, 'mid');
  const closeSfx = pickFallbackSfx('larry', usedSfx, 'close');
  const stitchItems: MirrorStitchItem[] = [{ kind: 'sfx', sfx: openSfx }];
  for (let i = 0; i < capped.length; i++) {
    const t = capped[i]!;
    const h = t.speaker === 'host1' ? criticHost : larryHost;
    stitchItems.push({ kind: 'turn', speaker: t.speaker, name: h.name, voice: h.voice, text: t.text });
    if (i === Math.floor(capped.length / 2)) {
      stitchItems.push({ kind: 'sfx', sfx: midSfx });
    }
  }
  stitchItems.push({ kind: 'sfx', sfx: closeSfx });

  const segTitle = `Larry Looks in the Mirror (with ${criticHost.name})`;
  const outMp3 = join(targetDir, `${id}.mp3`);
  const artPromise = deps.generateArt
    ? deps
        .generateArt({
          segmentId: id,
          title: segTitle,
          subtitle: `Meta Show Review & Station Changelog · Larry & ${criticHost.name}`,
          topicSummary: 'Cyberpunk studio mirror review of NIX/FM radio pipeline and recent station upgrades',
          sourceUrl: 'https://radio.nixfred.com',
          hosts: [criticHost.name, 'Larry'],
          kind: 'larry',
        })
        .catch(() => null)
    : Promise.resolve(null);

  const [{ durationSec, timeline, sfxCount }, artRes] = await Promise.all([
    deps.stitchSpokenMp3(stitchItems, join(deps.tmpDir, id), outMp3),
    artPromise,
  ]);

  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: segTitle,
    subtitle: `${lens.label} · Show Critic ${criticHost.name}`,
    sourceUrl: 'https://radio.nixfred.com',
    sourceLabel: 'Larry Looks in the Mirror · NIX/FM',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date(ts).toISOString(),
    ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
    hosts: [criticHost, larryHost],
    lines: timeline,
  };

  await writeFileAtomic(join(targetDir, `${id}.json`), JSON.stringify(meta, null, 2));
  if (opts.recordState !== false) {
    await scheduler.recordCompleted(criticHost.name, capped[0]?.text || segTitle, {
      lensId: lens.id,
      weaknessKey,
    });
  }
  console.log(
    `[mirror] built "${segTitle}" [lens=${lens.id}] ${id} (${durationSec.toFixed(1)}s, ${capped.length} turns, ${sfxCount} SFX, commits=${commits.length}, moments=${moments.length})`,
  );
  return meta;
}
