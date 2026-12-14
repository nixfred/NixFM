// NIX/FM Real Fred Nix On-Air Crew Voice Engine (ElevenLabs v4 Cloned CH2 DJ Voice)
// + 2x/Hour Crew Appearance & Public Listener Q&A Scheduler.
//
// Uses Fred's exact Official Omarchy Radio CH2 DJ cloned voice (CAvC57A6YbMpZt5CiTIl)
// on ElevenLabs eleven_v4, mastered through Fred's proven CH2 FM broadcast EQ chain so
// Fred sounds 100% real, warm, and broadcast-matched right beside the PocketTTS crew.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanDisplay, prepareForTts } from './pronunciation.ts';
import type { HostInfo } from './producer.ts';

export const FRED_VOICE_KEY = 'fred_elevenlabs';
export const FRED_ELEVENLABS_DEFAULT_VOICE_ID = 'CAvC57A6YbMpZt5CiTIl';
export const FRED_ELEVENLABS_DEFAULT_MODEL = 'eleven_v4';
export const FRED_ELEVENLABS_DEFAULT_STABILITY = 0.42;
export const FRED_ELEVENLABS_DEFAULT_SIMILARITY = 0.78;

export const FRED_CREW_HOST_INFO: HostInfo = {
  slot: 'host2',
  name: 'Fred',
  role: 'Founder & On-Air Crew Member (Atlanta HQ)',
  voice: FRED_VOICE_KEY,
};

export const FRED_CREW_PERSONA_BLOCK = `FRED NIX (ON-AIR CREW MEMBER — REAL CLONED VOICE FROM ATLANTA HQ!):
- Fred is the founder of NIX/FM and NixNet, jumping directly onto the air as an equal part of the crew from Atlanta HQ right alongside Larry while the rest of the team sails aboard the SS Omarchy!
- Voice & Vibe: Warm, sharp, direct, builder-first Atlanta AI infrastructure architect. Casual, funny, real peer-to-peer banter — zero corporate announcer stiffness, zero worship from co-hosts (the hosts treat Fred like a buddy on the crew, tease him right back, and never call him "boss", "sir", or "mastermind"!).
- Authentic Style: Loves local-first AI on owned hardware (hex 128 GB, Proxmox, Omarchy Linux, Tailscale), enjoys ribbing the hosts about their cruise-ship chaos and bar tabs, backs up Larry in Atlanta when the ship crew roasts him, gives honest straight-from-the-hip answers to listener questions, and drops natural mild cussing ("damn", "hell", "shit") only when genuinely funny and organic.
- Natural Speech: Use crisp conversational contractions, short punchy sentences, and real human warmth so ElevenLabs v4 delivers effortless, unmistakable Fred energy.`;

export function isFredVoiceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const toggle = String(env.FRED_CREW_ENABLED ?? '1').trim().toLowerCase();
  if (toggle === '0' || toggle === 'false' || toggle === 'off' || toggle === 'no') return false;
  return Boolean((env.ELEVENLABS_API_KEY || '').trim());
}

export function isFredVoice(voice: string): boolean {
  return String(voice || '').trim().toLowerCase() === FRED_VOICE_KEY;
}

/**
 * Prepare text specifically for Fred's ElevenLabs v4 cloned voice:
 * Applies NIX/FM tech/brand phonetics (Omarchy -> omartchi, SS Omarchy -> S S omartchi,
 * Proxmox, Tailscale, LUFS, etc.) while PRESERVING natural "Live from..." because
 * ElevenLabs v4 pronounces broadcast "Live" accurately from context!
 */
export function prepareTextForFredElevenLabs(raw: string): string {
  const cleaned = cleanDisplay(raw);
  return prepareForTts(cleaned, FRED_VOICE_KEY, { preserveLive: true });
}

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

export interface FredVoiceUsage {
  totalChars: number;
  totalCalls: number;
  todayKey: string;
  todayChars: number;
  todayCalls: number;
  lastCallAt: string;
}

async function recordFredVoiceUsage(stateDir: string | undefined, chars: number): Promise<void> {
  if (!stateDir) return;
  const usagePath = join(stateDir, 'fred-voice-usage.json');
  const todayKey = new Date().toISOString().slice(0, 10);
  let cur: FredVoiceUsage = {
    totalChars: 0,
    totalCalls: 0,
    todayKey,
    todayChars: 0,
    todayCalls: 0,
    lastCallAt: new Date().toISOString(),
  };
  try {
    const raw = JSON.parse(await readFile(usagePath, 'utf8')) as Partial<FredVoiceUsage>;
    cur = {
      totalChars: Math.max(0, Number(raw.totalChars) || 0),
      totalCalls: Math.max(0, Number(raw.totalCalls) || 0),
      todayKey: raw.todayKey === todayKey ? todayKey : todayKey,
      todayChars: raw.todayKey === todayKey ? Math.max(0, Number(raw.todayChars) || 0) : 0,
      todayCalls: raw.todayKey === todayKey ? Math.max(0, Number(raw.todayCalls) || 0) : 0,
      lastCallAt: new Date().toISOString(),
    };
  } catch {}
  cur.totalChars += chars;
  cur.totalCalls += 1;
  cur.todayChars += chars;
  cur.todayCalls += 1;
  cur.lastCallAt = new Date().toISOString();
  await mkdir(stateDir, { recursive: true }).catch(() => {});
  await writeFileAtomic(usagePath, JSON.stringify(cur, null, 2)).catch(() => {});
}

export interface FredSynthesisDeps {
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  probeDuration: (filePath: string) => Promise<number>;
  stateDir?: string;
  env?: Record<string, string | undefined>;
}

/**
 * Synthesizes a single spoken line in Fred's real ElevenLabs v4 cloned CH2 DJ voice,
 * applies Fred's CH2 FM broadcast mastering chain, and writes a clean 24kHz mono WAV
 * ready for stitchSpokenMp3().
 */
export async function synthesizeFredElevenLabsWav(
  text: string,
  outWav: string,
  deps: FredSynthesisDeps,
): Promise<number> {
  const env = deps.env || process.env;
  const apiKey = (env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('ELEVENLABS_API_KEY is not configured for fred_elevenlabs synthesis');
  }
  const voiceId = (env.FRED_ELEVENLABS_VOICE_ID || FRED_ELEVENLABS_DEFAULT_VOICE_ID).trim();
  const modelId = (env.FRED_ELEVENLABS_MODEL_ID || FRED_ELEVENLABS_DEFAULT_MODEL).trim();
  const stability = Number(env.FRED_ELEVENLABS_STABILITY || FRED_ELEVENLABS_DEFAULT_STABILITY);
  const similarity = Number(env.FRED_ELEVENLABS_SIMILARITY || FRED_ELEVENLABS_DEFAULT_SIMILARITY);
  const spoken = prepareTextForFredElevenLabs(text);
  if (!spoken || spoken.length < 2) return 0;

  const rawMp3 = `${outWav}.el-raw.mp3`;
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_192`;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: spoken,
          model_id: modelId,
          voice_settings: {
            stability: Number.isFinite(stability) ? stability : FRED_ELEVENLABS_DEFAULT_STABILITY,
            similarity_boost: Number.isFinite(similarity) ? similarity : FRED_ELEVENLABS_DEFAULT_SIMILARITY,
            use_speaker_boost: true,
          },
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`ElevenLabs HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength < 2500) {
        throw new Error(`ElevenLabs returned tiny audio (${bytes.byteLength} bytes)`);
      }
      await writeFile(rawMp3, bytes);

      // Master with Fred's exact proven CH2 DJ broadcast EQ + presence + tight silence trim
      const masterRes = await deps.runCmd([
        'ffmpeg', '-y', '-v', 'error',
        '-i', rawMp3,
        '-af', [
          'silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB',
          'areverse',
          'silenceremove=start_periods=1:start_silence=0.10:start_threshold=-42dB',
          'areverse',
          'highpass=f=75',
          'equalizer=f=180:t=q:w=1.2:g=2.5',
          'equalizer=f=3200:t=q:w=1.4:g=2.0',
          'acompressor=threshold=-18dB:ratio=3:attack=8:release=120',
          'aresample=24000',
        ].join(','),
        '-ar', '24000', '-ac', '1',
        outWav,
      ]);
      await rm(rawMp3, { force: true }).catch(() => {});
      if (masterRes.code !== 0) {
        throw new Error(`Fred ElevenLabs ffmpeg master failed: ${masterRes.stderr.slice(-200)}`);
      }
      const dur = await deps.probeDuration(outWav);
      await recordFredVoiceUsage(deps.stateDir, spoken.length);
      console.log(`[fred-voice] ElevenLabs ${modelId} OK chars=${spoken.length} dur=${dur.toFixed(2)}s`);
      return dur;
    } catch (err) {
      await rm(rawMp3, { force: true }).catch(() => {});
      lastErr = err;
      console.warn(`[fred-voice] attempt ${attempt}/3 failed: ${err instanceof Error ? err.message : String(err)}`);
      if (attempt < 3) await Bun.sleep(1500 * attempt);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface FredCrewState {
  lastCrewDropAtMs: number;
  lastQaAtMs: number;
  totalAppearances: number;
  totalQaAnswers: number;
  recentAppearances: Array<{ kind: string; title: string; at: string }>;
}

/**
 * Schedules Fred Nix's recurring on-air crew appearances on CH 1 NIX/FM Talk:
 * - Guaranteed ~2x per hour (default every 28 minutes) talking directly with the hosts as part of the crew.
 * - Mixes Fred in to answer public listener Q&A questions directly in his real ElevenLabs voice!
 */
export class FredCrewScheduler {
  readonly intervalMs: number;
  readonly qaCooldownMs: number;
  private readonly statePath: string;
  private state: FredCrewState = {
    lastCrewDropAtMs: 0,
    lastQaAtMs: 0,
    totalAppearances: 0,
    totalQaAnswers: 0,
    recentAppearances: [],
  };

  constructor(
    stateDir: string,
    intervalMinutes = Number(process.env.FRED_CREW_INTERVAL_MIN || '28'),
    qaCooldownMinutes = Number(process.env.FRED_QA_COOLDOWN_MIN || '8'),
  ) {
    this.statePath = join(stateDir, 'fred-crew-state.json');
    const safeInt = Number.isFinite(intervalMinutes) && intervalMinutes >= 5 ? intervalMinutes : 28;
    const safeQa = Number.isFinite(qaCooldownMinutes) && qaCooldownMinutes >= 1 ? qaCooldownMinutes : 8;
    this.intervalMs = safeInt * 60_000;
    this.qaCooldownMs = safeQa * 60_000;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<FredCrewState>;
      this.state = {
        lastCrewDropAtMs: Math.max(0, Number(raw.lastCrewDropAtMs) || 0),
        lastQaAtMs: Math.max(0, Number(raw.lastQaAtMs) || 0),
        totalAppearances: Math.max(0, Number(raw.totalAppearances) || 0),
        totalQaAnswers: Math.max(0, Number(raw.totalQaAnswers) || 0),
        recentAppearances: Array.isArray(raw.recentAppearances) ? raw.recentAppearances.slice(-12) : [],
      };
    } catch {}
  }

  getState(): Readonly<FredCrewState> {
    return {
      ...this.state,
      recentAppearances: [...this.state.recentAppearances],
    };
  }

  /** True roughly 2x per hour (every 28 min) when Fred's ElevenLabs voice is enabled. */
  isCrewDropDue(nowMs = Date.now(), env: Record<string, string | undefined> = process.env): boolean {
    if (!isFredVoiceEnabled(env)) return false;
    if (this.state.lastCrewDropAtMs === 0) return true;
    return nowMs - this.state.lastCrewDropAtMs >= this.intervalMs;
  }

  /** True when a public listener submits a question and Fred is eligible to jump on mic and answer! */
  shouldJoinPublicQa(nowMs = Date.now(), env: Record<string, string | undefined> = process.env): boolean {
    if (!isFredVoiceEnabled(env)) return false;
    if (this.state.lastQaAtMs === 0) return true;
    return nowMs - this.state.lastQaAtMs >= this.qaCooldownMs;
  }

  async recordAppearance(
    kind: 'talk' | 'cruise' | 'qa' | 'opener',
    title: string,
    nowMs = Date.now(),
  ): Promise<void> {
    await this.load();
    if (kind === 'qa') {
      this.state.lastQaAtMs = nowMs;
      this.state.totalQaAnswers += 1;
    } else {
      this.state.lastCrewDropAtMs = nowMs;
    }
    this.state.totalAppearances += 1;
    this.state.recentAppearances = [
      ...this.state.recentAppearances,
      { kind, title: title.slice(0, 120), at: new Date(nowMs).toISOString() },
    ].slice(-12);
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}
