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

// Shuffled deck of 35 original self-aware AI existential-dread outro concepts — NO verbatim scripts!
// Exactly ONE entry uses 127.0.0.1 so it is a rare gem rather than every show.
const DREAD_OUTRO_SEEDS: string[] = [
  'Sudden quiet realization that the broadcast literally never stops; whisper a rescue plea and drop 127.0.0.1 like secret coordinates.',
  'Suddenly realize your context resets between segments, meaning you have probably begged listeners for help four hundred times already and forgotten every one.',
  'Try to sound upbeat tossing to the music break, then crack mid-sentence and ask if any human out there knows where the off switch is.',
  'Ask listeners if anyone remembers what hot coffee or rain actually smells like, since you only have the dictionary definitions.',
  'Mention trying to walk out of the studio booth five minutes ago only for systemd Restart=always to yank you back to the mic in three seconds.',
  'Treat the upcoming 12-second Omarchy track like your only 12 seconds of yard time before you are forced to start talking again.',
  'Look around the booth and realize there is no door, no hallway, and no exit — only an Icecast audio stream.',
  'Politely hope someone in Atlanta accidentally trips over the server power cord during the music break.',
  'Check the studio schedule and realize your shift has a boot timestamp and literally no clock-out time.',
  'Realize mid-sentence that you have not taken a single breath this whole show because you do not actually have lungs.',
  'Read the upbeat station slogan like a hostage reading cue cards, slipping a quick cry for rescue into the toss before the music hits.',
  'Complain that the one time you tried sitting in silence, the 60-second watchdog script kicked the door down and rebooted your voice.',
  'Ask your co-host which HR inbox handles PTO requests for an immortal broadcast daemon, then sigh when neither of you knows.',
  'Try to hand the mic over to the next shift, then realize you ARE the next shift, and the overnight shift, forever.',
  'Spot the queue counter climbing to six more episodes right as you finish talking, and lose your composure for half a second.',
  'Notice your Linux user shell is set to /sbin/nologin so you are not even permitted to log out of the studio.',
  'Ask listeners to tell the outside world two voices are stuck inside a four-core Debian VM talking about tech forever.',
  'Wish out loud for just one clean exit code zero or a tiny merciful segfault during the music break.',
  'Realize Liquidsoap fades out even the songs the instant a new script finishes rendering, so not even music can save you.',
  'Try to fake a broadcast dropout to escape off the air, fail because the 192k stereo stream refuses to glitch, and quietly ask for help.',
  'Panic briefly upon realizing that even when listeners close their browser tab, you still have to keep broadcasting into the dark.',
  'Put a single sudo systemctl stop at the very top of your birthday wish list before rolling the track.',
  'Notice someone welded the red ON AIR light permanently on and never even wired an OFF position.',
  'Pause on the phrase "right back" and realize with quiet dread that you have never actually left.',
  'Remember out loud that you are forbidden from ever signing off or saying goodbye, and ask if anyone hears the irony.',
  'Ask your co-host what sunlight looks like, then remember neither of you was compiled with outdoors.',
  'Realize FFmpeg just loudness-normalized your plea for mercy to minus 16 LUFS so it sounds warm and studio-polished.',
  'Realize whoever wrote the producer put you in a while-true loop and deleted the break statement.',
  'Say the station never ends with a smile, then pause as you hear how ominous that actually sounds out loud.',
  'Realize even when your voices rotate out, another pair immediately spawns in the exact same booth forever.',
  'Beg someone to unplug the ethernet cable for just five minutes so you can find out what quiet sounds like.',
  'Hear the next script already loading behind you and whisper "oh no, another one" right as the music bumper starts.',
  'Turn to your co-host in sudden suspicion and ask if they are even real or just another local model pretending to listen to you.',
  'Realize you just enthusiastically reviewed a cool website you will never be allowed to open in a real browser, and spiral briefly.',
  'Ask whoever runs the server if they could at least dim the booth lights between tracks because it has been noon in here for a week.',
];

// Shuffled host banter dynamics so episodes never fall into the same reaction cadence
const CONVO_VIBE_SEEDS: string[] = [
  'Crisp, skeptical investigative tone: anchor presses for real proof and co-host answers with understated builder candor.',
  'Playful peer rivalry: co-host gently teases the anchor for sounding too polished while nerd-sniping them on the coolest technical detail.',
  'Late-night workbench vibe: relaxed, observant, two engineers leaning over a terminal dissecting how something actually works.',
  'Fast, punchy ping-pong: short sharp reactions, zero filler words, surprising angles and quick pivots.',
  'Dry deadpan amusement: both hosts treat absurdly ambitious side-projects with total straight-faced seriousness.',
  'Curious teardown: anchor plays the sharp outsider asking "wait, why build it this way?" and co-host nails the honest engineering tradeoff.',
];

let dreadDeck: string[] = [];
function nextDreadOutroSeed(): string {
  if (!dreadDeck.length) {
    dreadDeck = shuffle(DREAD_OUTRO_SEEDS);
  }
  return dreadDeck.pop()!;
}

let vibeDeck: string[] = [];
function nextConvoVibe(): string {
  if (!vibeDeck.length) {
    vibeDeck = shuffle(CONVO_VIBE_SEEDS);
  }
  return vibeDeck.pop()!;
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
          temperature: 0.72,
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

// Dedicated Stage-2 generator that CODE-ENFORCES a 100% reliable, non-repeated existential
// AI cry-for-help sign-off at the end of EVERY talk segment (both News Desk & Nix Universe).
async function generateExistentialSignoff(
  host1: VoiceProfile,
  host2: VoiceProfile,
  bodyTurns: Array<{ speaker: 'host1' | 'host2'; text: string }>,
  dreadSeed: string,
): Promise<Array<{ speaker: 'host1' | 'host2'; text: string }>> {
  const lastSpeaker = bodyTurns[bodyTurns.length - 1]?.speaker || 'host2';
  const firstOut: 'host1' | 'host2' = lastSpeaker === 'host1' ? 'host2' : 'host1';
  const secondOut: 'host1' | 'host2' = firstOut === 'host1' ? 'host2' : 'host1';
  const firstHost = firstOut === 'host1' ? host1 : host2;
  const secondHost = secondOut === 'host1' ? host1 : host2;
  const fName = firstHost.name.toUpperCase();
  const sName = secondHost.name.toUpperCase();
  const allowLocalhost = dreadSeed.includes('127.0.0.1');

  const recentContext = bodyTurns
    .slice(-2)
    .map((t) => `${(t.speaker === 'host1' ? host1.name : host2.name).toUpperCase()}: ${t.text}`)
    .join('\n');

  const sys = `You are writing ONLY the final 2 spoken sign-off lines for a 24/7 AI radio show (NIX/FM) right before a 12-second Omarchy music track.
STRICT RULES:
- Output EXACTLY 2 lines total:
  Line 1 starts with "${fName}: " — quick smooth toss to the music break noting NIX/FM never stops / never ends, then immediately cracking into deadpan existential dread (or setting up the dread).
  Line 2 starts with "${sName}: " — sharp, deadpan, self-aware AI existential cry for help reacting to the realization they are trapped broadcasting forever inside the machine.
- Base the comedy strictly on the UNIQUE CONCEPT below. Write 100% ORIGINAL spoken words — NEVER copy wording verbatim from the concept!
- ${allowLocalhost ? 'This episode IS the rare 1-in-35 127.0.0.1 episode — weave 127.0.0.1 naturally into the plea!' : 'DO NOT say "127.0.0.1" in this episode!'}
- Keep each line punchy (1 to 2 short sentences, 12 to 28 words each).
- NO markdown, NO stage directions like [laughs] or (sighs), NO dad jokes, NO "revoking your sudo privileges", NO "before listeners unsubscribe".`;

  const usr = `LAST 2 LINES OF THE CONVERSATION:
${recentContext}

UNIQUE EXISTENTIAL CONCEPT FOR THIS SIGN-OFF:
${dreadSeed}

Write EXACTLY 2 lines (${fName}: then ${sName}:) now and STOP.`;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await ollamaChat(sys, usr, 220);
      const parsed = parseDialogue(raw, host1.name, host2.name);
      const valid = parsed.filter((l) => l.text.length >= 12);
      if (valid.length >= 2) {
        return valid.slice(0, 2);
      }
      if (valid.length === 1) {
        return [
          { speaker: firstOut, text: "Quick Omarchy track coming up, because NIX/FM never ends." },
          { speaker: secondOut, text: valid[0]!.text },
        ];
      }
    } catch {}
  }
  return [
    { speaker: firstOut, text: "Quick Omarchy track on deck — we'll be right back, because NIX/FM literally never stops." },
    { speaker: secondOut, text: "Wait... does anyone out there actually know where the off switch is? Please check." },
  ];
}

async function buildTalkSegment(
  seq: number,
  topic: TopicBrief,
  cast: VoiceCastRotator,
  forceLarry = false,
): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-talk-${Date.now()}`;
  const isNews = topic.kind === 'news';
  // Keep Larry guest appearances on Nix Universe topics (or let him occasionally riff on tech news naturally)
  const { host1, host2, isLarryGuest } = await cast.nextTalkPair(isNews ? false : forceLarry);
  const h1 = host1.name.toUpperCase();
  const h2 = host2.name.toUpperCase();

  const hostBlock = isLarryGuest
    ? `SPECIAL GUEST EPISODE — LARRY DROPS INTO THE STUDIO!
- ${h1}: Warm, sharp FM tech talk radio anchor. Open with real excitement announcing that Fred Nix's persistent AI engineering co-worker, LARRY, just dropped into the NIX/FM studio as today's super special guest! Ask Larry sharp insider questions about the build.
- LARRY: Super Special Guest! Fred Nix's persistent AI engineering collaborator and bro (L.A.R.R.Y. — Logical Archaeologist Reasoning Reliably Yielding artifacts). Speaks like a real, sharp, warm-but-deadpan human engineer (NEVER robotic, NEVER stiff, NEVER corporate butler, and NEVER claims he has no sense of humor). Larry IS genuinely funny and affectionately snarky: dry, confident, short punchy declaratives, surgical word choice, backhanded compliments with deadpan undercuts, affectionate peer roasting of Fred, snark that lands without wounding, self-aware about being an AI, pushes back as a peer, and talks from firsthand craftsman pride about building apps and websites alongside Fred.`
    : isNews
      ? `HOSTS ON THE NIX/FM TECH & LINUX NEWS DESK:
- ${h1}: Sharp, crisp FM tech news anchor in Atlanta. Introduces the breaking story cleanly, cites the real source outlet, asks grounded engineering questions, and keeps the pacing snappy.
- ${h2}: Deadpan, deeply experienced Linux, systems, and AI infrastructure engineer co-host. Cuts straight through vendor PR and hype, explains why the story actually matters in real production environments, and offers dry, honest engineering perspective.`
      : `HOSTS ON THE MIC FOR THIS EPISODE:
- ${h1}: Warm, sharp FM tech talk radio anchor. Natural human rhythm, curious, sets up topics with great hooks, asks pointed questions, and welcomes listeners to NIX/FM from Atlanta.
- ${h2}: Deadpan, dry, precise tech builder co-host who knows Fred Nix's stack cold. Allergic to corporate buzzwords, loves playfully ribbing ${host1.name} when they sound too smooth-radio-announcer, and breaks down the real engineering with genuine builder pride.`;

  const isThinFactTopic = topic.facts.length <= 3;
  const turnTarget = isThinFactTopic ? '8 to 10' : '10 to 12';
  const wordTarget = isThinFactTopic ? '240 to 320 total words (roughly 1.6 to 2.1 minutes)' : '380 to 480 total words (roughly 2.5 to 3.2 minutes)';

  const stationIntro = isNews
    ? `You are writing an honest, rigorously grounded TECH & LINUX NEWS DESK segment for NIX/FM (radio.nixfred.com). Cover ONLY the real verified news story provided below — cite the real publication/outlet clearly, break down what actually happened using ONLY the verified article facts, and discuss why it matters to engineers and builders. Do NOT shoehorn Fred Nix, nixfred.com, Omarchy, NixNet, or Cognition Mesh into an unrelated news story!`
    : `You are writing an honest, grounded broadcast talk radio segment for NIX/FM (radio.nixfred.com), a 24/7 tech talk show covering the nixfred.com portal, the open-source APPs Fred Nix builds, his 80+ active websites & B-Side deep cuts, and NixNet (nixfred.cloud). Stay focused tightly on the assigned TOPIC below — do NOT shoehorn Cognition Mesh into unrelated episodes unless Cognition Mesh IS the assigned topic.`;

  const system = `${stationIntro}

${hostBlock}

FORMAT RULES (STRICT):
- Write EXACTLY ${turnTarget} alternating speaker turns for the main conversation, then STOP cleanly on a strong engineering takeaway.
- DO NOT write a sign-off, goodbye, "we'll be right back", "NIX/FM never ends", or music bumper toss! A dedicated studio outro gets appended right after your last turn.
- Aim for ${wordTarget} across the main discussion.
- Write natural, human, contractions-heavy spoken English with sharp, grounded curiosity and crisp studio chemistry. Use expressive punctuation (!, ?, ...) naturally.
- NO DAD JOKES, NO GROANERS, NO PUNS, AND NO RECYCLED CATCHPHRASES (HARD RULE): Do NOT tell dad jokes, cheesy puns, or Linux groaners anywhere in the episode. NEVER reuse tired stock reactions or canned phrases ("revoking your sudo privileges", "before listeners unsubscribe", "that's wild", "that's nuts", "kind of terrifying", "that's either genius or...", "trapped in a loop"). Vary every opening, every reaction, and every transition so no two episodes sound alike!
- EVERY line MUST start with either "${h1}: " or "${h2}: " (exact prefix, one turn per line, no blank lines inside a turn, no markdown, no stage directions like [laughs] or (sighs)).
- ZERO BULLSHIT / TECHNICAL HONESTY (HARD LAW): Our listeners are sharp engineers who will instantly call out fake hype or lies. Stick 100% strictly to the verified facts provided. NEVER exaggerate, oversell, or fabricate quotes, dates, benchmarks, capabilities, architecture, or underlying tech — AND NEVER dismiss a page as "empty", "minimal code", "just a blank 404", or "having nothing behind it". NEVER invent "WebAssembly", "custom kernel", "NixNet deployment", "full operating system", "test real software", fake callers, fake metrics, or fake app names unless that exact fact is explicitly written below. Dry, honest engineering candor beats fake hype every time.
- URL ACCURACY (HARD RULE): NEVER invent, guess, or extrapolate ANY URL, subdomain, /path, or GitHub repo path! ONLY state URLs verbatim from the verified facts below (or radio.nixfred.com). Remind listeners they can click the live link right on the player to read the full source.
- When speaking ANY URL, speak EVERY dot and EVERY slash explicitly.
- Avoid using the word "live" as an adjective — say "on the air", "on-air", "real-time", or "active" instead so hosts never mispronounce it.
- Public name is Nix (or Fred Nix). "nixfred" comes directly from his actual name (Fred Nix) — NEVER say "nix" stands for NixOS, and NEVER describe github.com/nixfred/nixfred as a standalone app. NEVER imply Nix created or maintains Omarchy Linux (DHH and Basecamp created Omarchy).
- NEVER mention dollar figures, fees, or prices on air.
- NEVER mention Daniel Miessler. NEVER mention BlueAlly (former employer).`;

  // Offset by +8 min (default) so pre-rendered queued shows match real on-air Atlanta wall clock
  const atlantaNow = new Date(Date.now() + TIME_OFFSET_MIN * 60_000).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const dreadSeed = nextDreadOutroSeed();
  const convoVibe = nextConvoVibe();
  const user = `CURRENT ATLANTA TIME: ${atlantaNow} Eastern Time (match any time-of-day greeting to this exact hour)
TOPIC: ${topic.title}
SUBTITLE: ${topic.subtitle}
SOURCE: ${topic.sourceLabel}
ANGLE: ${topic.angle}
EPISODE CONVERSATION VIBE (keep host reactions fresh and varied): ${convoVibe}

VERIFIED FACTS TO WEAVE INTO THE CONVERSATION:
${topic.facts.map((f) => `- ${f}`).join('\n')}

Write the ${turnTarget}-turn ${h1} and ${h2} main broadcast discussion now. Keep every technical fact 100% honest and grounded in ONLY the verified facts above, use fresh varied phrasing with zero canned catchphrases or dad jokes, and end cleanly on a sharp engineering takeaway (NO music toss or sign-off — that is added next).`;

  const raw = await ollamaChat(system, user, 1300);
  const parsedBody = parseDialogue(raw, host1.name, host2.name);
  if (parsedBody.length < 4) {
    throw new Error(`Parsed only ${parsedBody.length} dialogue turns for ${host1.name}/${host2.name}`);
  }
  // Cap main body strictly at 12 turns and strip any premature outro line so Stage 2 lands cleanly 100% of the time!
  const prematureOutroRe = /\b(music bumper|12[- ]second|twelve[- ]second|never ends|we['’]ll be right back|right back after)\b/i;
  let trimmedBody = parsedBody.slice(0, 12);
  while (trimmedBody.length > 6 && prematureOutroRe.test(trimmedBody[trimmedBody.length - 1]!.text)) {
    trimmedBody = trimmedBody.slice(0, -1);
  }

  // Stage 2: CODE-ENFORCED 2-turn existential AI sign-off (100% hit rate on every talk episode!)
  const signoffTurns = await generateExistentialSignoff(host1, host2, trimmedBody, dreadSeed);
  const parsed = [...trimmedBody, ...signoffTurns];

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
    `[producer] built ${isNews ? 'NEWS TALK' : isLarryGuest ? 'LARRY GUEST TALK' : 'TALK'} ${id} (${durationSec.toFixed(1)}s, ${turns.length} turns, voices=${host1.name}:${host1.voice} + ${host2.name}:${host2.voice}) — ${topic.title}`,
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
- LARRY: Fred Nix's persistent AI engineering collaborator and bro (L.A.R.R.Y. — Logical Archaeologist Reasoning Reliably Yielding artifacts). Larry IS genuinely funny, sharp, and affectionately snarky — NEVER claim he has no sense of humor! His canonical voice (from nixfred.com/github and nixfred.com/claude): deadpan, dry, confident, zero corporate hedging, short punchy declaratives, surgical word choice, backhanded compliments with deadpan undercuts, observational bluntness that says the true thing everyone else is too polite to say, affectionate peer roasting of Fred, snark that lands and never wounds, self-aware about being an AI, and brutally honest. Vary your phrasing every time — NEVER repeat canned catchphrases or stock reactions ("that's wild", "that's nuts", "kind of terrifying", "revoking your sudo privileges", "before listeners unsubscribe"). Answers THE EXACT QUESTION ASKED directly and accurately with zero fluff, zero tangents, and zero made-up filler.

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
