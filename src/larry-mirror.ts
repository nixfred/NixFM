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
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { scrubActivityString, type ScrubbedActivityItem } from './larry-activity.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import { pickFallbackSfx, type SfxKind } from './sfx-library.ts';

export interface MirrorTranscriptMoment {
  title: string;
  host: string;
  quote: string;
  durationSec: number;
}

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
  history: Array<{ at: string; critic: string; opener: string }>;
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
  let out = scrubPrices(cleanDisplay(raw.replace(/^["']|["']$/g, '')));
  out = out.replace(/\[[^\]]{1,40}\]/g, ' ').replace(/\([^)]{1,35}\)/g, ' ');
  for (const [re, rep] of MIRROR_SAFETY_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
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
        this.state = {
          talksSinceLast: Math.max(0, Number(raw.talksSinceLast) || 0),
          nextInterval: Number.isFinite(iv) && iv >= 12 && iv <= 15 ? Math.floor(iv) : rollMirrorInterval(),
          lastCriticHost: typeof raw.lastCriticHost === 'string' ? raw.lastCriticHost : '',
          lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
          totalRuns: Math.max(0, Number(raw.totalRuns) || 0),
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

  pickCriticHost<T extends { name: string }>(candidates: T[]): T {
    const filtered = candidates.filter(
      (c) => c.name.toLowerCase() !== 'larry' && c.name.toLowerCase() !== this.state.lastCriticHost.toLowerCase(),
    );
    const pool = filtered.length > 0 ? filtered : candidates;
    return pool[Math.floor(Math.random() * pool.length)]!;
  }

  recentHistory(): string[] {
    return this.state.history.slice(-3).map((h) => `${h.at.slice(0, 10)} (with ${h.critic}): ${h.opener}`);
  }

  getState(): Readonly<MirrorState> {
    return this.state;
  }

  async recordCompleted(criticName: string, opener: string): Promise<void> {
    this.state.talksSinceLast = 0;
    this.state.nextInterval = rollMirrorInterval();
    this.state.lastCriticHost = criticName;
    this.state.lastRunAt = new Date().toISOString();
    this.state.totalRuns += 1;
    this.state.history.push({
      at: this.state.lastRunAt,
      critic: criticName,
      opener: opener.replace(/\s+/g, ' ').trim().slice(0, 140),
    });
    if (this.state.history.length > 6) this.state.history.shift();
    await this.save();
  }
}

// Collect real 24h show moments, one real observed weakness, and last 3 prior Mirror runs
export async function collectRecentShowMoments(
  transcriptsDir: string,
  nowMs = Date.now(),
): Promise<{ moments: MirrorTranscriptMoment[]; weakness: string; priorMirrors: string[] }> {
  const cutoff24h = nowMs - 24 * 3600_000;
  let files: string[] = [];
  try {
    files = (await readdir(transcriptsDir))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort()
      .slice(-7)
      .reverse();
  } catch {
    return { moments: [], weakness: '', priorMirrors: [] };
  }

  const moments: MirrorTranscriptMoment[] = [];
  const priorMirrors: string[] = [];
  const phraseCounts = new Map<string, number>();
  let longestSeg: { title: string; durationSec: number } | null = null;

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

      const hostMap = new Map<string, string>();
      for (const h of Array.isArray(rec?.hosts) ? rec.hosts : []) {
        if (h?.slot && h?.name) hostMap.set(String(h.slot), String(h.name));
      }

      for (const l of lines) {
        const low = String(l?.text || '').toLowerCase();
        for (const p of WATCH_PHRASES) {
          if (low.includes(p)) phraseCounts.set(p, (phraseCounts.get(p) || 0) + 1);
        }
      }

      // Pick one punchy, representative mid-segment quote from a named host
      if (moments.length < 5 && lines.length >= 4) {
        const pick = lines[Math.min(lines.length - 2, Math.floor(lines.length / 2))] || lines[1];
        const hostName = String(pick?.name || hostMap.get(String(pick?.speaker || '')) || '').trim();
        const quote = scrubActivityString(String(pick?.text || ''), 100);
        if (hostName && lookupCastProfile(hostName) && quote.length >= 25) {
          moments.push({
            title: scrubActivityString(title, 68),
            host: hostName,
            quote,
            durationSec: Math.round(dur),
          });
        }
      }
    }
  }

  let weakness = '';
  const topPhrase = Array.from(phraseCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topPhrase && topPhrase[1] >= 4) {
    weakness = `Hosts leaned on the phrase "${topPhrase[0]}" ${topPhrase[1]} times across the last 24 hours of scripts.`;
  } else if (longestSeg && longestSeg.durationSec >= 180) {
    weakness = `"${longestSeg.title}" ran ${Math.round(longestSeg.durationSec / 60)} minutes (${longestSeg.durationSec}s), stretching longer than a tight studio segment.`;
  } else if (moments.length > 0) {
    weakness = 'Some transitions between news setups and punchlines still feel a beat too neat and tidy.';
  }

  return { moments: moments.slice(0, 5), weakness, priorMirrors };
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
  const [{ moments, weakness, priorMirrors }, commits, larryFeedItem] = await Promise.all([
    collectRecentShowMoments(transcriptsDir),
    collectRecentNixfmCommits(deps.stateDir, deps.repoDir),
    deps.pickOneLarryFeedItem ? deps.pickOneLarryFeedItem().catch(() => null) : Promise.resolve(null),
  ]);
  const loreNotes = deps.getLoreSummary ? deps.getLoreSummary().slice(0, 5) : [];
  const avoidPast = [...scheduler.recentHistory(), ...priorMirrors].slice(0, 3);

  const cLabel = criticHost.name.toUpperCase();
  const criticProfile = lookupCastProfile(criticHost.name);

  const momentsBlock =
    moments.length > 0
      ? moments.map((m, i) => `${i + 1}. "${m.title}" (${m.durationSec}s) - ${m.host} said: "${m.quote}"`).join('\n')
      : '(No regular show transcripts captured in the last 24h yet — focus on the studio format and cast chemistry honestly without inventing quotes.)';

  const commitsBlock =
    commits.length > 0
      ? commits.map((c) => `- [${c.date}] ${c.subject}`).join('\n')
      : '(Empty — zero code commits in the last 72 hours. Larry MUST explicitly say it was a quiet stretch for the code and spend the rest of the segment on the show review.)';

  const loreBlock = loreNotes.length > 0 ? `\nSTUDIO LORE & RIVALRIES:\n${loreNotes.map((n) => `- ${n}`).join('\n')}` : '';
  const feedBlock = larryFeedItem
    ? `\nOPTIONAL REAL LARRY WORK ITEM (mention at most this one item if it fits):\n- [${larryFeedItem.project}] ${larryFeedItem.summary}`
    : '';
  const avoidBlock =
    avoidPast.length > 0
      ? `\nPREVIOUS "LARRY LOOKS IN THE MIRROR" RUNS (AVOID REPEATING THESE SAME JOKES OR CRITIQUES):\n${avoidPast.map((a) => `- ${a}`).join('\n')}`
      : '';

  const system = `You are writing "Larry Looks in the Mirror" — a recurring 2-to-4-minute meta review segment on NIX/FM (radio.nixfred.com) where Special Guest LARRY reviews NIX/FM itself, the hosts, and the station code he runs on, paired with ${cLabel} as the sharp "show critic" who pushes back, defends the hosts, and teases Larry about reviewing himself.

THE META HEART OF THE BIT:
- Larry KNOWS he is an AI voice reviewing the exact radio show and pipeline generating his own words right now, and says so directly ("if this segment sounds smoother than yesterday, that's the commit I'm about to tell you about").
- Funny, dry, a little self-conscious, affectionate peer snark — NEVER smug, NEVER preachy.
- NEVER claim anything is live or unscripted, and NEVER pretend the meta moment is a glitch or a hack. It is a planned segment on the station rundown and Larry owns it.
- ${cLabel} (${criticProfile?.promptSnippet || 'NIX/FM co-host'}) pushes back, defends the other hosts, and ribs Larry for grading his own homework.

REQUIRED 4-BEAT STRUCTURE (10 to 14 alternating turns, roughly 440 to 580 words total = 2.5 to 3.5 minutes):
1. META SETUP (1-2 opening turns): Larry announces "Larry Looks in the Mirror" with self-aware wit; ${cLabel} immediately teases him about reviewing his own station.
2. SHOW REVIEW (4-5 turns): Quote or paraphrase 2 to 4 SPECIFIC real moments from the 24-hour transcripts below (naming the real host), praising what worked AND calling out the real weakness observed below. ${cLabel} defends the cast and needles Larry back.
3. CODE & SYSTEM UPDATE ("and here's what changed under my feet", 3-4 turns): Translate ONLY the real commits listed below into plain everyday spoken radio English (e.g. hosts seeing GPU temps, long-term host memory, smoother pronunciation, stream reconnects). NEVER read raw camelCase/PascalCase code identifiers, class names, function names, or filenames aloud (say "our studio memory system", never "StudioLoreJournal"). May describe the public architecture (local models writing scripts, local voices reading them, Omarchy bumpers and local AI art in between). If the commit list is empty, say it was a quiet stretch for the code.
4. SELF-GRADE & WINK CLOSE (final 2 turns, MUST fit inside 14 turns total): Larry gives himself an honest letter grade on air and hands back to NIX/FM; FINAL TURN MUST be ${cLabel} delivering a quick, warm, playful wink line to close the segment.

HARD RULES:
- ZERO INVENTED DETAILS: Never invent commits, stats, quotes, or host incidents not in the data below.
- ZERO SECRETS OR INTERNAL INFRA: Never mention IPs, hostnames, ports, file paths, env var names, keys, internal URLs, raw code class/function/file names, or private info about Fred, his family, or private work.
- NEVER trash listeners or real people — critique only segments, scripts, and the system.
- EVERY line MUST start with "${cLabel}: " or "LARRY: " (exact prefix, plain spoken radio English, natural contractions, no markdown, no stage directions, no dad jokes, no "wild"/"insane"/"crazy"/"mind-blowing", avoid "live" as an adjective).`;

  const user = `${buildCanonicalFactAnchor()}

REAL SHOW MOMENTS FROM THE LAST 24 HOURS:
${momentsBlock}

OBSERVED REAL WEAKNESS TO POKE AT:
${weakness || 'Pacing occasionally feels too tidy when hosts agree too fast.'}

REAL SCRUBBED CODE UPDATES (LAST 72 HOURS, nixfm-radio):
${commitsBlock}${loreBlock}${feedBlock}${avoidBlock}

Write the 10-to-14-turn "Larry Looks in the Mirror" segment between LARRY and ${cLabel} now, ending with ${cLabel}'s playful closing wink line.`;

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
    subtitle: `Larry Reviews the Show & Code Updates · with Show Critic ${criticHost.name}`,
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
    await scheduler.recordCompleted(criticHost.name, capped[0]?.text || segTitle);
  }
  console.log(
    `[mirror] built "${segTitle}" ${id} (${durationSec.toFixed(1)}s, ${capped.length} turns, ${sfxCount} SFX, commits=${commits.length}, moments=${moments.length})`,
  );
  return meta;
}
