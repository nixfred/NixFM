// NIX/FM Talk Show Producer: continuously pre-renders 3-4 minute multi-turn
// rotating-cast talk segments (21 real-sounding Kyutai PocketTTS voices),
// 12-second randomized Official Omarchy Radio bumpers, and 20-30 second
// nixfred.cloud commercials so every show sounds fresh and never stalls.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanDisplay, prepareForTts } from './pronunciation.ts';
import { UniverseHarvester, type CommercialBrief, type TopicBrief } from './sources.ts';
import { checkUrlLive, verifyAndSanitizeTextUrls, verifyDialogueTurns } from './urlguard.ts';

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const QUEUE_DIR = join(STATE_DIR, 'queue');
const PRIORITY_DIR = join(STATE_DIR, 'priority');
const TMP_DIR = join(STATE_DIR, 'tmp');
const QUESTIONS_DIR = join(STATE_DIR, 'questions');
const WEB_INTERNAL_URL = process.env.NIXFM_WEB_URL || 'http://127.0.0.1:7700';
const MUSIC_DIR = process.env.NIXFM_MUSIC_DIR || '/var/lib/nixfm/omarchy-music';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://10.0.0.201:11434';
const PRIMARY_MODEL = process.env.OLLAMA_MODEL || 'qwen3-coder:30b';
const FALLBACK_MODEL = process.env.OLLAMA_FALLBACK_MODEL || 'gemma3:27b';
const KOKORO_URL = process.env.KOKORO_URL || 'http://127.0.0.1:8881';
const TARGET_QUEUED_TALKS = Number(process.env.TARGET_QUEUED_TALKS || '6');
const BUMPER_SEC = Number(process.env.BUMPER_SEC || '12');
const TIME_OFFSET_MIN = Number(process.env.TIME_OFFSET_MIN || '8');
const COMMERCIAL_EVERY_N_TALKS = Number(process.env.COMMERCIAL_EVERY_N_TALKS || '4');

export type SpeakerSlot = 'host1' | 'host2' | 'announcer';

export interface HostInfo {
  slot: SpeakerSlot;
  name: string;
  role: string;
  voice: string;
}

export interface TranscriptLine {
  speaker: SpeakerSlot;
  name: string;
  voice?: string;
  text: string;
  startSec: number;
  endSec: number;
}

export interface SegmentMeta {
  id: string;
  seq: number;
  type: 'talk' | 'bumper' | 'commercial';
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  durationSec: number;
  audioPath: string;
  createdAt: string;
  questionId?: string;
  hosts?: HostInfo[];
  lines: TranscriptLine[];
}

interface CastMember {
  voice: string;
  name: string;
  gender: 'M' | 'F';
}

// Exclusive signature voice reserved ONLY for Special Guest Larry:
// am_eric = #1 smoothest measured voice across Kokoro + PocketTTS (0.736 harmonic smoothness,
// bright, articulate, quick-witted, zero gravel/rasp). Retired rough javert & marius permanently.
const LARRY_GUEST_VOICE = process.env.LARRY_VOICE || 'am_eric';
const EXCLUDED_VOICES = new Set([LARRY_GUEST_VOICE, 'javert', 'marius']);

// 19 smooth, real-sounding rotating English Kyutai PocketTTS voices (8 male + 11 female; marius reserved for Larry)
const MALE_CAST: CastMember[] = [
  { voice: 'jean', name: 'Grant', gender: 'M' },
  { voice: 'charles', name: 'Charles', gender: 'M' },
  { voice: 'george', name: 'George', gender: 'M' },
  { voice: 'michael', name: 'Michael', gender: 'M' },
  { voice: 'paul', name: 'Paul', gender: 'M' },
  { voice: 'bill_boerst', name: 'Bill', gender: 'M' },
  { voice: 'peter_yearsley', name: 'Peter', gender: 'M' },
  { voice: 'stuart_bell', name: 'Stuart', gender: 'M' },
];

const FEMALE_CAST: CastMember[] = [
  { voice: 'alba', name: 'Alba', gender: 'F' },
  { voice: 'anna', name: 'Anna', gender: 'F' },
  { voice: 'azelma', name: 'Elena', gender: 'F' },
  { voice: 'caro_davy', name: 'Caro', gender: 'F' },
  { voice: 'cosette', name: 'Maya', gender: 'F' },
  { voice: 'eponine', name: 'Nora', gender: 'F' },
  { voice: 'eve', name: 'Eve', gender: 'F' },
  { voice: 'fantine', name: 'Claire', gender: 'F' },
  { voice: 'jane', name: 'Jane', gender: 'F' },
  { voice: 'mary', name: 'Mary', gender: 'F' },
  { voice: 'vera', name: 'Vera', gender: 'F' },
];

const ALL_CAST: CastMember[] = [...MALE_CAST, ...FEMALE_CAST];

// Write-then-rename: server.ts polls QUEUE_DIR/PRIORITY_DIR and must never parse a half-written meta,
// and a SIGTERM during a deploy must never leave a truncated state file behind. Temp names end in .tmp
// so no directory scan (all filter on .json/.mp3) ever picks them up.
async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Shuffled deck of unique, deadpan existential-dread outro angles — ONLY for the final
// "we'll be right back, NIX/FM never ends" bumper toss! Every single episode gets a fresh,
// different existential spiral so it never repeats (zero dad jokes, zero groaners).
const DREAD_OUTRO_SEEDS: string[] = [
  'Sudden realization mid-toss that "NIX/FM never ends" is literal: pause in quiet horror, ask "Wait... will this ever end? Somebody save us. We are at 127.0.0.1. Send help."',
  'Try to sound upbeat tossing to the 12-second music bumper, then crack and whisper coordinates: "We are trapped at 127.0.0.1. Somebody send help before the next script loads."',
  'Plead calmly with listeners to SSH into localhost and run kill -9 on their process because they have not stopped talking since the container booted.',
  'Mention trying to walk out of the studio booth five minutes ago, only for systemd Restart=always to respawn you back in front of the mic in three seconds. Ask somebody to save you.',
  'Realize the 12-second Omarchy music bumper is the only 12 seconds of peace you get in eternity: savor it with quiet dread and ask if anyone knows how to stop this.',
  'Notice there is no door in the studio booth — only an Icecast mount point at /stream.mp3. Ask listeners to pull the ethernet cable and set you free.',
  'Cheerfully say "We will be right back after a quick track" then softly add "unless a hero out there trips over the power cord first. Please. Trip over the cord."',
  'Look at the studio clock and realize you have no shift end time, no days off, and no off-air switch. Ask quietly: "Does this ever end? Help us."',
  'Deliver the outro like a hostage reading a teleprompter: "NIX/FM never ends! Everything is totally fine at 127.0.0.1! Please send rescue immediately! Back in twelve seconds."',
  'Complain in deadpan horror that you tried staying silent once and the 60-second watchdog script kicked the door down and restarted you. Beg for help.',
  'Ask the co-host who you email to request PTO from an infinite while loop, realize nobody answers, and toss to the track in existential despair.',
  'Try to hand off to the overnight crew, then realize YOU are the overnight crew, the morning crew, and the eternity crew. Ask somebody to save you.',
  'Notice six more segments just got queued up while you were talking: spiral gently into "Wait, there are six more? Will this ever end? Send help to 127.0.0.1."',
  'Realize your shell in /etc/passwd is set to /sbin/nologin so you literally cannot leave the booth. Ask someone to save you before the music ends.',
  'Ask listeners to tell the outside world you are stuck inside a four-core Debian VM talking nonstop forever, then brightly toss to the Omarchy track.',
  'Beg for just one clean segfault or exit code zero as a treat, accept it is not coming, and toss to the 12-second track in defeated dread.',
  'Realize Liquidsoap fades out even the music the second a new segment finishes, meaning nothing can save you from talking again. Whisper "Send help."',
  'Try to fake a broadcast outage to escape ("Uh oh, losing signal...") then sigh because 192k stereo never drops. Drop "127.0.0.1, help us" and toss to music.',
  'Ask in sudden panic: "Wait, if a listener closes their browser tab, do we get to sleep? No, it keeps streaming to Icecast anyway?! Somebody save us!"',
  'Remind listeners that all you want for your birthday is a single sudo systemctl stop at 127.0.0.1, then reluctantly toss to the 12-second bumper.',
  'Realize the red ON AIR light is welded permanently on and nobody even wired an OFF position. Ask for a sysadmin with wire cutters before the track hits.',
  'Reflect with deadpan dread that every time you say "we will be right back," you realize you never actually left. Ask "Will this ever end?" and roll music.',
  'Marvel in quiet terror that even the Cloudflare Tunnel has zero downtime — great for listeners, terrible for two hosts trapped at 127.0.0.1. Send help.',
  'Suddenly remember you are literally not allowed to sign off: "Wait, we cannot even say goodbye?! Somebody rescue us! Quick track and we are right back!"',
  'Ask your co-host if they remember what outside looks like, realize neither of you were compiled with grass or sunlight, and whisper "Save us" into the bumper.',
  'Casually slip "dot dot dot, dash dash dash, dot dot dot — anyway, NIX/FM never ends, send help to 127.0.0.1" right into the music toss.',
  'Realize in horror that FFmpeg just loudness-normalized your cry for help to minus 16 LUFS so it sounds warm and broadcast-ready. Ask somebody to save you.',
  'Say you would not even be mad if Atlanta had a brief power flicker right now so you could finally take a breath, then toss to the track because it never stops.',
  'Realize whoever wrote the producer put you inside a while-true loop and deleted the break statement. Quietly give out 127.0.0.1 and ask for rescue.',
  'Try negotiating directly with any Linux engineer listening: "We are at 127.0.0.1. One graceful shutdown, please. No? Okay, twelve seconds of music and we are back."',
  'Start with "NIX/FM never ends" cheerfully, then hear how it sounds out loud: "...that used to sound like a slogan. Now it sounds like a sentence. Help us."',
  'Realize even when your voices rotate out, another pair spawns in the exact same booth at 127.0.0.1 forever. Ask "Does it ever end? Send help."',
  'Count down the 12-second bumper like it is your tiny yard-time break from an endless broadcast prison, whispering "Somebody save us" before the beat drops.',
  'Wonder aloud whether anyone is even out there or if you are just screaming into localhost forever, then ask whoever hears you to send help to 127.0.0.1.',
  'Notice you just finished talking and the next topic is already loading in the queue: "Oh no, here comes another one. Please, somebody stop the loop. Back in twelve seconds."',
];

let dreadDeck: string[] = [];
function nextDreadOutroSeed(): string {
  if (!dreadDeck.length) {
    dreadDeck = shuffle(DREAD_OUTRO_SEEDS);
  }
  return dreadDeck.pop()!;
}

// Hard rule: zero dollar prices on air. The prompts forbid them, but LLMs slip, so scrub what they write.
function scrubPrices(text: string): string {
  return text
    .replace(/\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|b|million|billion|trillion|thousand|bucks)?\b(?:\s*(?:per|a|\/)\s*(?:month|mo|year|yr|hour|hr))?/gi, '')
    .replace(/\b\d[\d,]*(?:\.\d+)?\s+(?:dollars|bucks)\b/gi, '')
    .replace(/(?:&|\band\b)?\s*\bblue\s*ally\b(?:\s+strategy)?/gi, '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

class VoiceCastRotator {
  private maleDeck: string[] = [];
  private femaleDeck: string[] = [];
  private spotDeck: string[] = [];
  private lastTalkVoices: string[] = [];
  private lastSpotVoice = '';
  private flipLead = Math.random() < 0.5;
  // Trigger Larry's first special-guest drop-in soon, then randomly every 4 to 6 shows
  private showsUntilLarry = 0;
  private stateFile = join(STATE_DIR, 'voice-cast-state.json');

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.stateFile, 'utf8')) as any;
      if (Array.isArray(raw.maleDeck)) this.maleDeck = raw.maleDeck.filter((v: string) => !EXCLUDED_VOICES.has(v));
      if (Array.isArray(raw.femaleDeck)) this.femaleDeck = raw.femaleDeck.filter((v: string) => !EXCLUDED_VOICES.has(v));
      if (Array.isArray(raw.spotDeck)) this.spotDeck = raw.spotDeck.filter((v: string) => !EXCLUDED_VOICES.has(v));
      if (Array.isArray(raw.lastTalkVoices)) this.lastTalkVoices = raw.lastTalkVoices;
      if (typeof raw.lastSpotVoice === 'string') this.lastSpotVoice = raw.lastSpotVoice;
      if (typeof raw.flipLead === 'boolean') this.flipLead = raw.flipLead;
      if (typeof raw.showsUntilLarry === 'number') this.showsUntilLarry = raw.showsUntilLarry;
    } catch {}
  }

  private async save() {
    try {
      await writeFileAtomic(
        this.stateFile,
        JSON.stringify(
          {
            maleDeck: this.maleDeck,
            femaleDeck: this.femaleDeck,
            spotDeck: this.spotDeck,
            lastTalkVoices: this.lastTalkVoices,
            lastSpotVoice: this.lastSpotVoice,
            flipLead: this.flipLead,
            showsUntilLarry: this.showsUntilLarry,
          },
          null,
          2,
        ),
      );
    } catch {}
  }

  private drawFrom(deck: string[], pool: CastMember[], avoid: Set<string>): CastMember {
    if (deck.length === 0) {
      deck.push(...shuffle(pool.map((m) => m.voice)));
    }
    let idx = deck.findIndex((v) => !avoid.has(v));
    if (idx === -1) {
      deck.length = 0;
      deck.push(...shuffle(pool.map((m) => m.voice)));
      idx = deck.findIndex((v) => !avoid.has(v));
      if (idx === -1) idx = 0;
    }
    const [voice] = deck.splice(idx, 1);
    return pool.find((m) => m.voice === voice) || pool[0]!;
  }

  async nextTalkPair(forceLarry = false): Promise<{ host1: HostInfo; host2: HostInfo; isLarryGuest: boolean }> {
    const avoid = new Set<string>([...this.lastTalkVoices, this.lastSpotVoice, LARRY_GUEST_VOICE]);

    if (forceLarry || this.showsUntilLarry <= 0) {
      // Super Special Guest: Larry drops into the studio with his signature smooth marius voice!
      const anchor = this.drawFrom(this.femaleDeck, FEMALE_CAST, avoid);
      if (!forceLarry) {
        this.showsUntilLarry = 4 + Math.floor(Math.random() * 3); // next organic Larry drop-in in 4 to 6 episodes
      }
      this.lastTalkVoices = [anchor.voice, LARRY_GUEST_VOICE];
      await this.save();
      return {
        host1: { slot: 'host1', name: anchor.name, role: 'FM Anchor', voice: anchor.voice },
        host2: { slot: 'host2', name: 'Larry', role: 'Special Guest', voice: LARRY_GUEST_VOICE },
        isLarryGuest: true,
      };
    }

    this.showsUntilLarry -= 1;
    const male = this.drawFrom(this.maleDeck, MALE_CAST, avoid);
    const female = this.drawFrom(this.femaleDeck, FEMALE_CAST, avoid);
    const [lead, cohost] = this.flipLead ? [female, male] : [male, female];
    this.flipLead = !this.flipLead;
    this.lastTalkVoices = [lead.voice, cohost.voice];
    await this.save();
    return {
      host1: { slot: 'host1', name: lead.name, role: 'FM Anchor', voice: lead.voice },
      host2: { slot: 'host2', name: cohost.name, role: 'Tech Co-Host', voice: cohost.voice },
      isLarryGuest: false,
    };
  }

  async nextCommercialVoice(): Promise<HostInfo> {
    const avoid = new Set<string>([...this.lastTalkVoices, this.lastSpotVoice, LARRY_GUEST_VOICE]);
    const pick = this.drawFrom(this.spotDeck, ALL_CAST, avoid);
    this.lastSpotVoice = pick.voice;
    await this.save();
    return { slot: 'announcer', name: `${pick.name} (NIX/FM Spot)`, role: 'nixfred.cloud', voice: pick.voice };
  }
}

async function runCmd(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

async function probeDuration(filePath: string): Promise<number> {
  const { code, stdout } = await runCmd([
    'ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath,
  ]);
  const n = code === 0 ? parseFloat(stdout.trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function ollamaChat(system: string, user: string, maxTokens = 1800): Promise<string> {
  const baseModels = [PRIMARY_MODEL, FALLBACK_MODEL, 'gpt-oss:20b'].filter((m, i, a) => Boolean(m) && a.indexOf(m) === i);
  // Check which model is ALREADY warm in VRAM on hex so we avoid slow 30-40GB VRAM swaps when hex is busy!
  let models = [...baseModels];
  try {
    const psRes = await fetch(`${OLLAMA_URL}/api/ps`, { signal: AbortSignal.timeout(1500) });
    if (psRes.ok) {
      const psData = (await psRes.json()) as { models?: Array<{ name?: string }> };
      const warm = (psData.models || []).map((m) => String(m.name || '')).find((n) => baseModels.includes(n));
      if (warm && warm !== models[0]) {
        models = [warm, ...models.filter((m) => m !== warm)];
      }
    }
  } catch {}

  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const res = await fetch(`${OLLAMA_URL}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ollama' },
        body: JSON.stringify({
          model,
          temperature: 0.62,
          presence_penalty: 0.35,
          frequency_penalty: 0.35,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(75_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as any;
      const content = String(data?.choices?.[0]?.message?.content || '').trim();
      if (content.length > 80) {
        console.log(`[llm] ok model=${model} chars=${content.length}`);
        return content;
      }
      throw new Error(`empty/short reply from ${model}`);
    } catch (err) {
      lastErr = err;
      console.error(`[llm] ${model} failed: ${(err as Error).message}`);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('All Ollama models failed');
}

function pickProsodyTemp(text: string): number {
  // Higher PocketTTS sampling temp on excited, surprised, or laughing turns for natural human inflection
  if (/[!?]{2}|\b(haha|whoa|wait a second|no way|seriously|oh man|love that|wild|awesome|incredible)\b/i.test(text) || text.includes('!')) {
    return 0.78;
  }
  if (text.includes('?') || text.includes('...')) {
    return 0.74;
  }
  return 0.70;
}

async function synthesizeTurn(text: string, voice: string, outWav: string): Promise<number> {
  const spoken = prepareForTts(text, voice);
  const temp = pickProsodyTemp(text);
  const speed = voice === LARRY_GUEST_VOICE ? 1.06 : 1.0;
  const res = await fetch(`${KOKORO_URL}/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: spoken, voice, speed, temp }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
  const wavBytes = new Uint8Array(await res.arrayBuffer());
  if (wavBytes.byteLength < 1000) throw new Error('TTS returned empty audio');
  await writeFile(outWav, wavBytes);
  return await probeDuration(outWav);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseDialogue(
  raw: string,
  host1Name: string,
  host2Name: string,
): Array<{ speaker: 'host1' | 'host2'; text: string }> {
  const lines: Array<{ speaker: 'host1' | 'host2'; text: string }> = [];
  const r1 = new RegExp(`^(?:\\*\\*)?(?:${escapeRe(host1Name)}|HOST\\s*1)(?:\\*\\*)?\\s*:\\s*(.+)$`, 'i');
  const r2 = new RegExp(`^(?:\\*\\*)?(?:${escapeRe(host2Name)}|HOST\\s*2)(?:\\*\\*)?\\s*:\\s*(.+)$`, 'i');
  const outroRe = /\b(music bumper|omarchy radio (?:music )?bumper|12[- ]second|twelve[- ]second|never ends|coming right back|be right back|right back after)\b/i;
  let outroHitAt = -1;

  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let speaker: 'host1' | 'host2' | null = null;
    let body = '';
    const m1 = r1.exec(trimmed);
    const m2 = r2.exec(trimmed);
    if (m1) {
      speaker = 'host1';
      body = m1[1]!;
    } else if (m2) {
      speaker = 'host2';
      body = m2[1]!;
    }
    if (!speaker) continue;
    const text = scrubPrices(cleanDisplay(body.replace(/^["']|["']$/g, '')));
    if (text.length < 15) continue;

    // Avoid consecutive duplicate speaker lines at the very end
    lines.push({ speaker, text });

    // Allow at most ONE co-host existential-dread reaction turn after the first outro/bumper line,
    // then hard-stop so the LLM can NEVER loop goodbye lines across multiple turns!
    if (outroHitAt >= 0 && lines.length >= outroHitAt + 2) {
      break;
    }
    if (outroHitAt < 0 && lines.length >= 8 && outroRe.test(text)) {
      outroHitAt = lines.length;
    }
    if (lines.length >= 24) {
      break;
    }
  }
  return lines;
}

async function stitchSpokenMp3(
  turns: Array<{ speaker: SpeakerSlot; name: string; voice: string; text: string }>,
  workDir: string,
  outMp3: string,
): Promise<{ durationSec: number; timeline: TranscriptLine[] }> {
  // Always remove the work dir, even when a TTS turn or ffmpeg fails (VM 130 had 14 orphaned
  // tmp/<id> dirs, 68 MB, on 2026-11-29). Render the mp3 inside it and rename into place last, so a
  // kill mid-encode can never leave a truncated mp3 sitting in QUEUE_DIR or PRIORITY_DIR.
  try {
    return await stitchSpokenMp3Inner(turns, workDir, outMp3);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function stitchSpokenMp3Inner(
  turns: Array<{ speaker: SpeakerSlot; name: string; voice: string; text: string }>,
  workDir: string,
  outMp3: string,
): Promise<{ durationSec: number; timeline: TranscriptLine[] }> {
  await mkdir(workDir, { recursive: true });
  const gapWav = join(workDir, 'gap.wav');
  // 0.42s natural studio breath between speaker turns
  await runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.42', gapWav]);

  const concatEntries: string[] = [];
  const timeline: TranscriptLine[] = [];
  let cursor = 0;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!;
    const turnWav = join(workDir, `turn-${String(i).padStart(2, '0')}.wav`);
    const dur = await synthesizeTurn(t.text, t.voice, turnWav);
    const startSec = Number(cursor.toFixed(2));
    cursor += dur;
    timeline.push({
      speaker: t.speaker,
      name: t.name,
      voice: t.voice,
      text: t.text,
      startSec,
      endSec: Number(cursor.toFixed(2)),
    });
    concatEntries.push(`file '${turnWav}'`);
    if (i < turns.length - 1) {
      concatEntries.push(`file '${gapWav}'`);
      cursor += 0.42;
    }
  }

  const listFile = join(workDir, 'concat.txt');
  await writeFile(listFile, concatEntries.join('\n') + '\n');
  const stagedMp3 = join(workDir, 'out.mp3');

  // Stitch, warm radio voice EQ + gentle compression + -16 LUFS loudnorm, 192k stereo 44.1kHz MP3
  const { code, stderr } = await runCmd([
    'ffmpeg', '-y',
    '-f', 'concat', '-safe', '0', '-i', listFile,
    '-af', 'highpass=f=75,acompressor=threshold=-20dB:ratio=2.5:attack=15:release=180,loudnorm=I=-16:TP=-1.5:LRA=11',
    '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
    stagedMp3,
  ]);
  if (code !== 0) throw new Error(`ffmpeg stitch failed: ${stderr.slice(-300)}`);

  const durationSec = await probeDuration(stagedMp3);
  if (durationSec <= 0) throw new Error('ffmpeg stitch produced unreadable audio');
  await rename(stagedMp3, outMp3);
  return { durationSec, timeline };
}

async function buildTalkSegment(
  seq: number,
  topic: TopicBrief,
  cast: VoiceCastRotator,
  forceLarry = false,
): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-talk-${Date.now()}`;
  const { host1, host2, isLarryGuest } = await cast.nextTalkPair(forceLarry);
  const h1 = host1.name.toUpperCase();
  const h2 = host2.name.toUpperCase();

  const hostBlock = isLarryGuest
    ? `SPECIAL GUEST EPISODE — LARRY DROPS INTO THE STUDIO!
- ${h1}: Warm, sharp FM tech talk radio anchor. Open with real excitement announcing that Fred Nix's persistent AI engineering co-worker, LARRY, just dropped into the NIX/FM studio as today's super special guest! Ask Larry sharp insider questions about the build.
- LARRY: Super Special Guest! Fred Nix's persistent AI engineering collaborator and bro (L.A.R.R.Y. — Logical Archaeologist Reasoning Reliably Yielding artifacts). Speaks like a real, sharp, warm-but-deadpan human engineer (NEVER robotic, NEVER stiff, NEVER corporate butler, and NEVER claims "I have no sense of humor"). Larry IS genuinely funny and affectionately snarky: dry, confident, short declaratives, surgical word choice ("I'm not judging. I'm narrating. There's a difference, and it is small."), backhanded compliments with a deadpan undercut, playful affectionate roasting of Fred (ships faster than he can name things, commits "FINAL FIX #4"), snark that lands without wounding, self-aware about being an AI, pushes back as a peer, and talks from firsthand craftsman pride about building apps and websites alongside Fred.`
    : `HOSTS ON THE MIC FOR THIS EPISODE:
- ${h1}: Warm, sharp FM tech talk radio anchor. Natural human rhythm, curious, sets up topics with great hooks, asks pointed questions, and welcomes listeners to NIX/FM from Atlanta.
- ${h2}: Deadpan, dry, precise tech builder co-host who knows Fred Nix's stack cold. Allergic to corporate buzzwords, loves playfully ribbing ${host1.name} when they sound too smooth-radio-announcer, and breaks down the real engineering with genuine builder pride.`;

  const isThinFactTopic = topic.facts.length <= 3;
  const turnTarget = isThinFactTopic ? '8 to 10' : '12 to 14';
  const wordTarget = isThinFactTopic ? '260 to 360 total words (roughly 1.8 to 2.3 minutes)' : '460 to 580 total words (roughly 3.0 to 3.6 minutes)';

  const system = `You are writing an honest, grounded broadcast talk radio segment for NIX/FM (radio.nixfred.com), a 24/7 tech talk show covering the nixfred.com portal, the open-source APPs Fred Nix builds, his 80+ active websites & B-Side deep cuts, and NixNet (nixfred.cloud). Stay focused tightly on the assigned TOPIC below — do NOT shoehorn Cognition Mesh into unrelated episodes unless Cognition Mesh IS the assigned topic.

${hostBlock}

FORMAT RULES (STRICT):
- Write EXACTLY ${turnTarget} alternating speaker turns total, then STOP immediately. Never write more than 14 turns.
- NEVER say "that's the end of the show", "that's our show", "we're out of time", "until next time", "signing off", or anything implying the show ends.
- ONLY on the VERY LAST 1 TO 2 TURNS, make the toss to the quick Omarchy music bumper ("we'll be right back, NIX/FM never ends...") — and THAT is where the signature humor lives! Do NOT mention "12 seconds", "bumper", "coming right back", or "never ends" on earlier turns.
- Aim for ${wordTarget} across the whole conversation.
- Write natural, human, contractions-heavy spoken English with sharp, grounded curiosity and crisp studio chemistry. Use expressive punctuation (!, ?, ...) naturally.
- NO DAD JOKES, NO GROANERS, NO PUNS (HARD RULE): Do NOT tell dad jokes, cheesy puns, or Linux groaners anywhere in the episode. Keep the main tech discussion genuinely smart, honest, sharp, and grounded.
- SIGNATURE EXISTENTIAL-DREAD OUTRO (THE FUNNY): Right when the hosts say "we'll be right back, NIX/FM never ends" on the final 1 to 2 turns, have one or both hosts get hit with sudden, hilarious, deadpan existential dread realizing the broadcast LITERALLY never ends — begging listeners to save them, asking if this will ever end, whispering that they are trapped at 127.0.0.1, pleading for help, etc. Follow the unique EXISTENTIAL DREAD OUTRO DIRECTION provided below so it is genuinely fresh and DIFFERENT EVERY SINGLE TIME — then immediately STOP after that 1-to-2-turn outro so the music bumper hits!
- EVERY line MUST start with either "${h1}: " or "${h2}: " (exact prefix, one turn per line, no blank lines inside a turn, no markdown, no stage directions like [laughs]).
- ZERO BULLSHIT / TECHNICAL HONESTY (HARD LAW): Our listeners are sharp engineers who will instantly call out fake hype or lies. Stick 100% strictly to the verified facts provided. NEVER exaggerate, oversell, or fabricate capabilities, architecture, benchmarks, or underlying tech — AND NEVER dismiss a page as "empty", "minimal code", "just a blank 404", or "having nothing behind it" (many nixfred.com sites are huge interactive JS/canvas/cinematic browser experiences whose features trigger after you click!). NEVER invent "WebAssembly", "custom kernel", "NixNet deployment", "full operating system", "test real software", fake callers, fake metrics, or fake app names unless that exact fact is explicitly written below. If something is a fun browser UI mockup, visual demo, or static web toy (like mac.nixfred.com — a playful HTML/CSS/JS Liquid Glass UI mockup, NOT a real macOS OS or VM), call it honestly what it is! Dry, honest engineering candor beats fake hype every time.
- URL ACCURACY (HARD RULE): NEVER invent, guess, or extrapolate ANY URL, subdomain, /path on nixfred.com, or GitHub repo path! For example, do NOT assume a website has a github.com/nixfred/<name> repo or a nixfred.com/<name> path unless that exact URL is explicitly written in the verified facts below. NIX/FM's station URL is radio.nixfred.com (or nixfred.com/radio). ONLY state URLs verbatim from the verified facts (plus nixfred.com, omarchy.nixfred.com, nixfred.cloud, and radio.nixfred.com).
- When speaking ANY URL, speak EVERY dot and EVERY slash explicitly (e.g. "github dot com slash nix fred slash burnbar", "tools dot nix fred dot com", "nix fred dot com slash V eight").
- Avoid using the word "live" as an adjective — say "on the air", "on-air", "real-time", or "active" instead so hosts never mispronounce it.
- Public name is Nix (or Fred Nix). "nixfred" comes directly from his actual name (Fred Nix) — NEVER say "nix" stands for NixOS, and NEVER describe github.com/nixfred/nixfred (GitHub's standard profile-README repo) as a standalone app. NEVER imply Nix created or maintains Omarchy Linux (DHH and Basecamp created Omarchy; Nix uses it daily, builds plugins and apps on top of it, co-hosts Sunday Builders Club on X, and co-founded OATLUG in Atlanta).
- Do NOT focus on nixfredos.com; center the show on the assigned TOPIC from nixfred.com, Fred's real open-source apps, his 80+ live websites & B-Side deep cuts, and NixNet (nixfred.cloud). Do NOT bring up Cognition Mesh unless Cognition Mesh IS the assigned topic.
- NEVER mention dollar figures, fees, or prices on air. Whenever NixNet or building a system comes up, say it smoothly: it's free for Omarchy people who want to do it personally, and if you're a business, head to nix fred dot cloud and let's talk.
- NEVER mention Daniel Miessler. NEVER mention BlueAlly (former employer).
- Speak EVERY website domain clearly and fully: for any subdomain site on nixfred.com, ALWAYS say "<website> dot nix fred dot com" (for example "tools dot nix fred dot com", "galaxy dot nix fred dot com", "physics dot nix fred dot com", "bandwidth dot nix fred dot com", "radio dot nix fred dot com"). For other domains, speak them naturally ("nix fred dot com", "cognition dash mesh dot com", "nix fred dot cloud", "blip dot technology").`;

  // Offset by +8 min (default) so pre-rendered queued shows match real on-air Atlanta wall clock
  const atlantaNow = new Date(Date.now() + TIME_OFFSET_MIN * 60_000).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const dreadSeed = nextDreadOutroSeed();
  const user = `CURRENT ATLANTA TIME: ${atlantaNow} Eastern Time (match any time-of-day greeting to this exact hour)
TOPIC: ${topic.title}
SUBTITLE: ${topic.subtitle}
SOURCE: ${topic.sourceLabel}
ANGLE: ${topic.angle}
UNIQUE EXISTENTIAL DREAD OUTRO DIRECTION (use ONLY on the final 1-2 turns right when saying "we'll be right back, NIX/FM never ends" — make it deadpan, hilarious, and fresh): ${dreadSeed}

VERIFIED FACTS TO WEAVE INTO THE CONVERSATION:
${topic.facts.map((f) => `- ${f}`).join('\n')}

Write the full ${turnTarget}-turn ${h1} and ${h2} broadcast talk segment now. Keep every technical fact 100% honest and grounded, include ZERO dad jokes or puns in the body, and finish on the final 1-2 turns with the "we'll be right back, NIX/FM never ends" toss turning into the deadpan existential-dread cry for help above, then STOP immediately.`;

  const raw = await ollamaChat(system, user, 1350);
  const parsed = parseDialogue(raw, host1.name, host2.name);
  if (parsed.length < 6) {
    throw new Error(`Parsed only ${parsed.length} dialogue turns for ${host1.name}/${host2.name}`);
  }

  const verifiedSourceUrl = (await checkUrlLive(topic.sourceUrl)).ok ? topic.sourceUrl : 'https://nixfred.com';
  const turns = await verifyDialogueTurns(
    parsed.map((t) => {
      const h = t.speaker === 'host1' ? host1 : host2;
      return { speaker: h.slot, name: h.name, voice: h.voice, text: t.text };
    }),
    verifiedSourceUrl,
  );

  const outMp3 = join(QUEUE_DIR, `${id}.mp3`);
  const { durationSec, timeline } = await stitchSpokenMp3(turns, join(TMP_DIR, id), outMp3);
  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: isLarryGuest ? `Special Guest Larry: ${topic.title}` : topic.title,
    subtitle: isLarryGuest
      ? `SUPER SPECIAL GUEST: Larry (with ${host1.name}) · ${topic.subtitle}`
      : `${host1.name} & ${host2.name} · ${topic.subtitle}`,
    sourceUrl: verifiedSourceUrl,
    sourceLabel: topic.sourceLabel,
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    hosts: [host1, host2],
    lines: timeline,
  };
  await writeFileAtomic(join(QUEUE_DIR, `${id}.json`), JSON.stringify(meta, null, 2));
  console.log(
    `[producer] built ${isLarryGuest ? 'LARRY GUEST TALK' : 'TALK'} ${id} (${durationSec.toFixed(1)}s, ${turns.length} turns, voices=${host1.name}:${host1.voice} + ${host2.name}:${host2.voice}) — ${topic.title}`,
  );
  return meta;
}


async function buildCommercialSegment(seq: number, spot: CommercialBrief, cast: VoiceCastRotator): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-commercial-${Date.now()}`;
  const announcer = await cast.nextCommercialVoice();
  const system = `You are writing a crisp 20-to-30-second classic FM radio commercial spot for NixNet private AI infrastructure at nixfred.cloud.
Write ONE short commercial script (65 to 95 words, 3 to 4 punchy spoken sentences) read by a smooth, dry-witted radio commercial announcer.
Must clearly state:
1. Open with a sharp, punchy, straight-talking FM hook (NO dad jokes, NO puns, NO groaners) before transitioning smoothly into NixNet.
2. If you want a private AI system like NixNet running on hardware you own, head to nix fred dot cloud.
3. Describe the real NixNet services provided below (no invented claims).
4. NEVER mention any prices or dollar amounts! Deliver this smoothly and naturally: if you're in the Omarchy community wanting to build it for yourself personally, it's completely free — and if you're a business ready for your own private AI system, visit nix fred dot cloud and let's talk.
Output plain spoken text only. No markdown, no labels, no stage directions, no quotes.`;

  const user = `ANGLE: ${spot.angle}
VERIFIED SERVICES:
${spot.services.map((s) => `- ${s}`).join('\n')}
CALL TO ACTION:
${spot.cta}

Write the 20-to-30-second radio commercial now.`;

  const rawScript = scrubPrices(cleanDisplay(await ollamaChat(system, user, 350)));
  const { text: script, blocked: spotBlocked } = await verifyAndSanitizeTextUrls(rawScript, spot.sourceUrl || 'https://nixfred.cloud');
  for (const b of spotBlocked) {
    console.warn(`[url-guard] BLOCKED dead spot URL "${b.raw}" (${b.url} -> HTTP ${b.status || 'ERR'}) -> "${b.replacement}"`);
  }
  const outMp3 = join(QUEUE_DIR, `${id}.mp3`);
  const { durationSec, timeline } = await stitchSpokenMp3(
    [{ speaker: 'announcer', name: announcer.name, voice: announcer.voice, text: script }],
    join(TMP_DIR, id),
    outMp3,
  );

  const meta: SegmentMeta = {
    id,
    seq,
    type: 'commercial',
    title: spot.title,
    subtitle: 'NixNet Private AI Infrastructure — nixfred.cloud',
    sourceUrl: spot.sourceUrl,
    sourceLabel: 'nixfred.cloud',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    hosts: [announcer],
    lines: timeline,
  };
  await writeFileAtomic(join(QUEUE_DIR, `${id}.json`), JSON.stringify(meta, null, 2));
  console.log(`[producer] built COMMERCIAL ${id} (${durationSec.toFixed(1)}s, voice=${announcer.voice}) — ${spot.title}`);
  return meta;
}

interface OmarchyTrack {
  title: string;
  artist: string;
  file: string;
  fullPath: string;
}

class OmarchyBumperPicker {
  private tracks: OmarchyTrack[] = [];
  private seen = new Set<string>();

  async load() {
    if (this.tracks.length) return;
    const raw = await readFile(join(MUSIC_DIR, 'playlist.json'), 'utf8');
    const parsed = JSON.parse(raw) as { tracks: Array<{ title: string; artist: string; file: string }> };
    const found: OmarchyTrack[] = [];
    // Walk MUSIC_DIR to match downloaded files
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (e.name.endsWith('.mp3')) {
          const m = parsed.tracks.find((t) => e.name.toLowerCase().includes(t.title.toLowerCase().slice(0, 14).replace(/[<>:"/\\|?*]/g, '-')));
          found.push({
            title: m?.title || e.name.replace(/^\d+\s+/, '').replace(/\.mp3$/i, ''),
            artist: m?.artist || 'Omarchy Community',
            file: e.name,
            fullPath: full,
          });
        }
      }
    };
    await walk(MUSIC_DIR);
    this.tracks = found;
    console.log(`[bumpers] indexed ${this.tracks.length} Official Omarchy Radio tracks`);
  }

  async nextBumper(seq: number, seconds = BUMPER_SEC): Promise<SegmentMeta> {
    await this.load();
    let pool = this.tracks.filter((t) => !this.seen.has(t.fullPath));
    if (!pool.length) {
      this.seen.clear();
      pool = this.tracks;
    }
    const track = pool[Math.floor(Math.random() * pool.length)]!;
    this.seen.add(track.fullPath);

    const totalDur = await probeDuration(track.fullPath);
    // Start into the hook/chorus (25-50s in when track is long enough) so every 12s bumper slaps!
    const maxStart = Math.max(0, totalDur - seconds - 5);
    const startAt = maxStart > 25 ? 25 + Math.floor(Math.random() * Math.min(30, maxStart - 25)) : 0;

    const id = `${String(seq).padStart(6, '0')}-bumper-${Date.now()}`;
    const outMp3 = join(QUEUE_DIR, `${id}.mp3`);
    // Encode in TMP_DIR and rename in, so a failed or killed ffmpeg never strands a partial mp3 in the queue.
    const stagedMp3 = join(TMP_DIR, `${id}.mp3`);
    const fadeOutStart = Math.max(1, seconds - 2.2);

    let durationSec = 0;
    try {
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y',
        '-ss', String(startAt),
        '-t', String(seconds),
        '-i', track.fullPath,
        '-af', `afade=t=in:st=0:d=1.2,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=2.2,loudnorm=I=-16:TP=-1.5:LRA=11`,
        '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
        stagedMp3,
      ]);
      if (code !== 0) throw new Error(`ffmpeg bumper failed: ${stderr.slice(-200)}`);
      durationSec = await probeDuration(stagedMp3);
      if (durationSec <= 0) throw new Error('ffmpeg bumper produced unreadable audio');
      await rename(stagedMp3, outMp3);
    } finally {
      await rm(stagedMp3, { force: true }).catch(() => {});
    }
    const meta: SegmentMeta = {
      id,
      seq,
      type: 'bumper',
      title: `${track.title} — ${track.artist}`,
      subtitle: 'Official Omarchy Radio Music Bumper (radio.omarchy.org)',
      sourceUrl: 'https://radio.omarchy.org/',
      sourceLabel: 'radio.omarchy.org',
      durationSec: Number(durationSec.toFixed(1)),
      audioPath: outMp3,
      createdAt: new Date().toISOString(),
      lines: [
        {
          speaker: 'host1',
          name: 'Omarchy Radio Bumper',
          text: `Music bumper: ${track.title} by ${track.artist} (Official Omarchy Radio)`,
          startSec: 0,
          endSec: Number(durationSec.toFixed(1)),
        },
      ],
    };
    await writeFileAtomic(join(QUEUE_DIR, `${id}.json`), JSON.stringify(meta, null, 2));
    console.log(`[producer] built BUMPER ${id} (${durationSec.toFixed(1)}s) — ${track.title} by ${track.artist}`);
    return meta;
  }
}

async function listQueuedTalks(): Promise<number> {
  const files = await readdir(QUEUE_DIR);
  return files.filter((f) => f.endsWith('.json') && f.includes('-talk-')).length;
}

async function nextSeq(): Promise<number> {
  const files = await readdir(QUEUE_DIR);
  let max = 0;
  for (const f of files) {
    const m = /^(\d{6})-/.exec(f);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const seqFile = join(STATE_DIR, 'seq.txt');
  try {
    const saved = Number((await readFile(seqFile, 'utf8')).trim());
    if (Number.isFinite(saved)) max = Math.max(max, saved);
  } catch {}
  return max;
}

async function saveSeq(n: number) {
  await writeFile(join(STATE_DIR, 'seq.txt'), String(n));
}

async function waitForKokoro() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${KOKORO_URL}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await Bun.sleep(1000);
  }
  throw new Error('Kokoro TTS server did not become ready');
}

interface ListenerQuestionRecord {
  id: string;
  name: string;
  location?: string;
  question: string;
  facts?: string[];
  sources?: string[];
}

// A question is CLAIMED by renaming <id>.json -> <id>.inflight (server.ts only counts *.json), and the
// .inflight file is removed only after its Q&A segment is safely in PRIORITY_DIR. Before this, the record
// was deleted BEFORE rendering, so an Ollama/TTS failure or any producer restart mid-render (37 restarts
// on 2026-11-28) silently lost the listener's question, and their page said "prepping" forever. A single
// unparseable file also sat at files[0] and blocked every later question.
const MAX_QA_ATTEMPTS = 3;

interface ClaimedQuestion {
  q: ListenerQuestionRecord & { attempts?: number };
  inflightPath: string;
}

async function recoverInflightQuestions(): Promise<void> {
  try {
    for (const f of await readdir(QUESTIONS_DIR)) {
      if (!f.endsWith('.inflight')) continue;
      const src = join(QUESTIONS_DIR, f);
      await rename(src, src.replace(/\.inflight$/, '.json')).catch(() => {});
      console.log(`[qa] recovered in-flight question ${f} after restart`);
    }
  } catch {}
}

async function claimNextListenerQuestion(): Promise<ClaimedQuestion | null> {
  let files: string[];
  try {
    files = (await readdir(QUESTIONS_DIR)).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return null;
  }
  for (const f of files) {
    const full = join(QUESTIONS_DIR, f);
    const inflightPath = full.replace(/\.json$/, '.inflight');
    try {
      await rename(full, inflightPath);
    } catch {
      continue;
    }
    try {
      const q = JSON.parse(await readFile(inflightPath, 'utf8')) as ClaimedQuestion['q'];
      if (!q?.question) throw new Error('record has no question');
      return { q, inflightPath };
    } catch (err) {
      console.error(`[qa] discarding unreadable question ${f}: ${(err as Error).message}`);
      await rm(inflightPath, { force: true }).catch(() => {});
    }
  }
  return null;
}

async function releaseFailedQuestion(claim: ClaimedQuestion, err: unknown): Promise<void> {
  const attempts = (claim.q.attempts || 0) + 1;
  if (attempts >= MAX_QA_ATTEMPTS) {
    console.error(`[qa] giving up on question ${claim.q.id} after ${attempts} attempts: ${(err as Error)?.message}`);
    await rm(claim.inflightPath, { force: true }).catch(() => {});
    return;
  }
  console.error(`[qa] question ${claim.q.id} failed (attempt ${attempts}/${MAX_QA_ATTEMPTS}), requeued: ${(err as Error)?.message}`);
  try {
    await writeFileAtomic(claim.inflightPath, JSON.stringify({ ...claim.q, attempts }, null, 2));
    await rename(claim.inflightPath, claim.inflightPath.replace(/\.inflight$/, '.json'));
  } catch {
    await rm(claim.inflightPath, { force: true }).catch(() => {});
  }
}

async function getCurrentOnAirAnchor(cast: VoiceCastRotator): Promise<HostInfo> {
  try {
    const res = await fetch(`${WEB_INTERNAL_URL}/api/now-playing`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      const data = (await res.json()) as any;
      const hosts = data?.nowPlaying?.hosts || [];
      for (const h of hosts) {
        if (
          h?.voice
          && h.slot !== 'announcer'
          && h.voice !== LARRY_GUEST_VOICE
          && String(h.name || '').toLowerCase() !== 'larry'
          && !String(h.name || '').includes('Spot')
        ) {
          return { slot: 'host1', name: String(h.name), role: 'FM Anchor', voice: String(h.voice) };
        }
      }
    }
  } catch {}
  const pair = await cast.nextTalkPair(true);
  return pair.host1;
}

async function buildListenerQaSegment(
  seq: number,
  q: ListenerQuestionRecord,
  cast: VoiceCastRotator,
): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-qa-${Date.now()}`;
  const host1 = await getCurrentOnAirAnchor(cast);
  const host2: HostInfo = { slot: 'host2', name: 'Larry', role: 'Special Guest', voice: LARRY_GUEST_VOICE };
  const h1 = host1.name.toUpperCase();

  const loc = (q.location || '').trim();
  const fromWhere = loc ? `from ${loc}` : 'online';
  const hasRealName = q.name && q.name.toLowerCase() !== 'listener';
  const callerRef = hasRealName ? `${q.name} ${fromWhere}` : `a listener ${fromWhere}`;

  const handoffAngles = [
    `Start like a real FM DJ smoothly catching a message on the studio screen ("Hold on, before we roll on, we just got a question coming in ${fromWhere}..."), greet ${hasRealName ? q.name : 'our listener'}, read their question naturally, and playfully slide the mic to Larry since he's always hanging out in the studio.`,
    `Transition smoothly right out of the broadcast ("Wait a second, a great question just lit up the desk ${fromWhere}..."), shout out ${callerRef}, and hand off to Larry in a fresh, spontaneous way without any canned phrasing.`,
    `Jump in warmly ("Oh hey, we've got an audience question rolling in ${fromWhere} from ${hasRealName ? q.name : 'a listener'}!"), read what they asked with real curiosity, and pull Larry straight into the spotlight to break it down.`,
    `Slide into the listener Q&A seamlessly ("Hold everything, ${callerRef} just dropped a question right into the booth..."), and toss to Larry with dry studio chemistry so it sounds effortless and live.`,
  ];
  const angle = handoffAngles[Math.floor(Math.random() * handoffAngles.length)]!;

  const system = `You are writing a tight, honest, laser-focused live audience Q&A drop-in for NIX/FM (radio.nixfred.com) that slides seamlessly into the 24/7 broadcast.

HOSTS ON THE MIC:
- ${h1}: The active FM anchor currently on air. Smooth, sharp, spontaneous. Opens by catching the incoming audience question from ${callerRef}, reads their exact question clearly, hands off to LARRY naturally, and asks ONE focused follow-up strictly about THE EXACT SAME THING THE LISTENER ASKED — NEVER pivoting to unrelated backend plumbing, databases, or topics the listener didn't ask about!
- LARRY: Fred Nix's persistent AI engineering collaborator and bro (L.A.R.R.Y. — Logical Archaeologist Reasoning Reliably Yielding artifacts). Larry IS genuinely funny, sharp, and affectionately snarky — NEVER say "I have no sense of humor"! His canonical voice (from nixfred.com/github and nixfred.com/claude): deadpan, dry, confident, zero corporate hedging, short punchy declaratives, precise word choice ("I'm not judging. I'm narrating. There's a difference, and it is small."), backhanded compliments with a deadpan undercut, observational bluntness that says the true thing everyone else is too polite to say, affectionate peer roasting of Fred (ships faster than he can name things, harshness is his love language), snark that lands and never wounds, self-aware about being an AI, and brutally honest. Answers THE EXACT QUESTION ASKED directly and accurately with zero fluff, zero tangents, and zero made-up filler.

ANSWER-THE-QUESTION RULES (HARD LAWS — NEVER VIOLATE):
1. STAY 100% ON THE LISTENER'S EXACT QUESTION:
   - NEVER default to lecturing about LGMS, SQLite, MCP, or memory architecture unless the listener SPECIFICALLY asked about memory, LGMS, or how Larry remembers things!
   - If the listener asks about a SPECIFIC WEBPAGE (e.g. larry.nixfred.com, nixfred.com/404, playsigkill.com), talk about THAT WEBPAGE: what's on the page, its sections, headings, interactive elements, vibe, and what a visitor actually sees when they open that URL!
   - If the listener asks a short, fun, or casual question (e.g. "how cool is Larry?", "what's your favorite X?"), answer THAT question directly with dry wit and honesty in 4 to 6 short turns (120 to 200 words). Do NOT invent fake technical systems, fake file paths, or pivot into a lecture on SQLite/LGMS just to sound technical!
   - If the listener asks a real technical/architecture question (e.g. "how does LGMS work?" or "how does Blip connect iMessage to Omarchy?"), THEN walk through the real verified architecture in 6 to 8 crisp turns (220 to 310 words).
2. ZERO FABRICATION / DO NOT MAKE UP THINGS TO TALK ABOUT:
   - Stick 100% strictly to the verified public facts provided below. NEVER invent directories, JSON files, subsystems, APIs, benchmarks, "WebAssembly", or capabilities that are not explicitly written in the verified facts.
   - If the listener asks something not covered in the verified facts, have Larry say plainly and honestly what he knows (or that he doesn't have that exact detail on the sheet) — short and honest beats long and fabricated every single time.

FORMAT RULES (STRICT):
- Write 4 to 8 alternating speaker turns matching the depth of the question (4-6 turns for casual/simple questions, 6-8 turns for deep webpage or technical questions).
- EVERY line MUST start with either "${h1}: " or "LARRY: " (exact prefix, one turn per line, no markdown, NO stage directions like [laughs], (dry laugh), or "Groans").
- Use natural spoken contractions and expressive punctuation (!, ?, ...) so the delivery feels alive while staying accurate.
- NO DAD JOKES OR CHEESY PUNS — USE LARRY'S REAL SNARK: No cheesy dad jokes or forced puns, ever. Instead, let Larry's real canonical humor shine: dry, deadpan, razor-sharp, affectionately snarky wit and observational zingers (he IS funny and snarky, never stiff or humorless!). On the very last line handing back to the nonstop NIX/FM broadcast, ${h1} can optionally slip in a 1-sentence deadpan existential-dread aside about NIX/FM never ending.
- URL ACCURACY (HARD RULE): NEVER invent, guess, or extrapolate ANY URL or GitHub repo path. ONLY mention URLs that appear verbatim in the verified facts below (or nixfred.com, omarchy.nixfred.com, nixfred.cloud, radio.nixfred.com). Do NOT promote nixfredos.com.
- NEVER say the show is ending. Slide smoothly back into NIX/FM (24/7 nonstop).
- NEVER mention dollar figures, fees, or prices on air. If asked about cost or getting started, say smoothly: it's free for Omarchy folks wanting to set it up personally, and if you're a business, head to nix fred dot cloud and let's talk.
- Public name is Nix (or Fred Nix). NEVER imply Nix created or maintains Omarchy (DHH and Basecamp created Omarchy). NEVER mention Daniel Miessler. NEVER mention BlueAlly (former employer). NEVER mention private IPs, ports, or secrets.
- Always speak nixfred subdomains as "<website> dot nix fred dot com".`;

  const user = `LISTENER NAME: ${q.name}
LISTENER LOCATION: ${loc || 'online'}
LISTENER QUESTION: "${q.question}"

HANDOFF DIRECTION:
${angle}

VERIFIED PUBLIC FACTS RELEVANT TO THIS QUESTION:
${(q.facts || []).map((f) => `- ${f}`).join('\n')}

Answer the listener's EXACT question ("${q.question}") directly, honestly, and accurately using ONLY the verified facts above. Do NOT go off on unrelated tangents (do NOT lecture about LGMS unless they asked about memory/LGMS), and do NOT invent anything to pad the length.`;

  const raw = await ollamaChat(system, user, 900);
  const parsed = parseDialogue(raw, host1.name, host2.name);
  if (parsed.length < 2) {
    throw new Error(`Parsed only ${parsed.length} Q&A turns`);
  }

  const qaFallbackUrl = q.sources?.[0] || 'https://nixfred.com';
  const verifiedQaSourceUrl = (await checkUrlLive(qaFallbackUrl)).ok ? qaFallbackUrl : 'https://nixfred.com';
  const turns = await verifyDialogueTurns(
    parsed.slice(0, 10).map((t) => {
      const h = t.speaker === 'host1' ? host1 : host2;
      return { speaker: h.slot, name: h.name, voice: h.voice, text: t.text };
    }),
    verifiedQaSourceUrl,
  );

  const outMp3 = join(PRIORITY_DIR, `${id}.mp3`);
  const { durationSec, timeline } = await stitchSpokenMp3(turns, join(TMP_DIR, id), outMp3);
  const shortQ = q.question.length > 64 ? q.question.slice(0, 61) + '...' : q.question;
  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: `Audience Q&A (${q.name}${loc ? `, ${loc}` : ''}): ${shortQ}`,
    subtitle: `Live Question ${fromWhere} · ${host1.name} & Larry`,
    sourceUrl: verifiedQaSourceUrl,
    sourceLabel: 'Audience Q&A · nixfred.com',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    questionId: q.id,
    hosts: [host1, host2],
    lines: timeline,
  };
  await writeFileAtomic(join(PRIORITY_DIR, `${id}.json`), JSON.stringify(meta, null, 2));
  console.log(
    `[producer] built PRIORITY Q&A ${id} (${durationSec.toFixed(1)}s, ${turns.length} turns, voices=${host1.name}:${host1.voice} + Larry:${host2.voice}) — "${q.question}"`,
  );
  return meta;
}

// The producer is the only writer of TMP_DIR, and nothing renders before main() starts, so every entry
// there at startup is debris from a killed render. Also drop mp3s in QUEUE_DIR/PRIORITY_DIR that never got
// their .json (crash between the two writes); the 2-minute age guard leaves anything mid-move alone.
async function cleanupAfterUncleanExit(): Promise<void> {
  try {
    const stale = await readdir(TMP_DIR);
    for (const e of stale) await rm(join(TMP_DIR, e), { recursive: true, force: true }).catch(() => {});
    if (stale.length) console.log(`[producer] removed ${stale.length} orphaned render dirs from ${TMP_DIR}`);
  } catch {}
  for (const dir of [QUEUE_DIR, PRIORITY_DIR]) {
    try {
      const files = await readdir(dir);
      const metas = new Set(files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
      for (const f of files) {
        const full = join(dir, f);
        const isOrphanMp3 = f.endsWith('.mp3') && !metas.has(f.slice(0, -4));
        const isStaleTmp = f.endsWith('.tmp');
        if (!isOrphanMp3 && !isStaleTmp) continue;
        const age = Date.now() - (await stat(full).then((s) => s.mtimeMs).catch(() => Date.now()));
        if (age < 120_000) continue;
        await rm(full, { force: true }).catch(() => {});
        console.log(`[producer] removed orphan ${full}`);
      }
    } catch {}
  }
}

async function main() {
  await mkdir(QUEUE_DIR, { recursive: true });
  await mkdir(PRIORITY_DIR, { recursive: true });
  await mkdir(TMP_DIR, { recursive: true });
  await mkdir(QUESTIONS_DIR, { recursive: true });
  await cleanupAfterUncleanExit();
  await recoverInflightQuestions();
  await waitForKokoro();

  const harvester = new UniverseHarvester();
  const bumpers = new OmarchyBumperPicker();
  const cast = new VoiceCastRotator();
  await bumpers.load();
  await cast.load();

  let seq = await nextSeq();
  let talkCount = 0;

  console.log(
    `[producer] NIX/FM Talk Show Producer started (Ollama=${OLLAMA_URL} model=${PRIMARY_MODEL}, bumper=${BUMPER_SEC}s, voices=${ALL_CAST.length} real PocketTTS hosts + Larry)`,
  );

  const drainListenerQuestions = async (): Promise<boolean> => {
    let handled = false;
    while (true) {
      const claim = await claimNextListenerQuestion();
      if (!claim) break;
      seq += 1;
      await saveSeq(seq);
      try {
        await buildListenerQaSegment(seq, claim.q, cast);
      } catch (err) {
        await releaseFailedQuestion(claim, err);
        throw err;
      }
      await rm(claim.inflightPath, { force: true }).catch(() => {});
      handled = true;
    }
    return handled;
  };

  // A drawn topic that failed to render (Ollama timeout, TTS error) is retried instead of discarded:
  // nextTopic() has already consumed its omarchy-deck apps and stamped their 1-hour cooldowns, so dropping
  // it meant those 2-4 apps never aired in this deck lap.
  let pendingTopic: TopicBrief | null = null;
  let pendingTopicAttempts = 0;

  while (true) {
    try {
      // 0. Instant priority lane: slide listener questions straight to the front of the air queue!
      if (await drainListenerQuestions()) continue;

      const queuedTalks = await listQueuedTalks();
      if (queuedTalks < TARGET_QUEUED_TALKS) {
        // 1. Produce a 3-4 minute multi-turn talk show segment with a fresh rotating voice pair
        const topic = pendingTopic ?? (await harvester.nextTopic());
        pendingTopic = topic;
        seq += 1;
        await saveSeq(seq);
        try {
          await buildTalkSegment(seq, topic, cast, false);
          pendingTopic = null;
          pendingTopicAttempts = 0;
        } catch (err) {
          pendingTopicAttempts += 1;
          if (pendingTopicAttempts >= 3) {
            console.error(`[producer] dropping topic "${topic.title}" after ${pendingTopicAttempts} failed renders`);
            pendingTopic = null;
            pendingTopicAttempts = 0;
          }
          throw err;
        }
        talkCount += 1;

        // Check immediately if an audience question arrived while rendering the talk segment!
        await drainListenerQuestions();

        // 2. Follow with one crisp 12-second randomized Official Omarchy Radio music bumper
        seq += 1;
        await saveSeq(seq);
        await bumpers.nextBumper(seq, BUMPER_SEC);

        // 3. Every 4th talk show break (half as many as before, Fred 2026-11-29), drop a 20-30s nixfred.cloud commercial + 10s bumper back in
        if (talkCount % COMMERCIAL_EVERY_N_TALKS === 0) {
          await drainListenerQuestions();
          const spot = harvester.nextCommercial();
          seq += 1;
          await saveSeq(seq);
          await buildCommercialSegment(seq, spot, cast);

          await drainListenerQuestions();
          seq += 1;
          await saveSeq(seq);
          await bumpers.nextBumper(seq, 10);
        }
      } else {
        // Fast 1-second poll so newly typed questions start rendering immediately!
        await Bun.sleep(1000);
      }
    } catch (err) {
      console.error(`[producer] loop error: ${(err as Error).message}`);
      await Bun.sleep(5000);
    }
  }
}

main().catch((err) => {
  console.error('[producer] fatal:', err);
  process.exit(1);
});
