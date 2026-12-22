import { writeFile } from 'node:fs/promises';
import { isFredVoice, sanitizeFredSpokenLine } from './fred-voice.ts';
import { prepareForTts } from './pronunciation.ts';

export const DEFAULT_HEX_TTS_URL = 'http://10.0.0.201:8885';
const CIRCUIT_BREAKER_MS = 60_000;
let hexTtsCircuitOpenUntilMs = 0;

export function resetHexTtsCircuitBreaker(): void {
  hexTtsCircuitOpenUntilMs = 0;
}

export function isHexTtsCircuitOpen(nowMs = Date.now()): boolean {
  return nowMs < hexTtsCircuitOpenUntilMs;
}

function tripHexTtsCircuitBreaker(reason: string): void {
  hexTtsCircuitOpenUntilMs = Date.now() + CIRCUIT_BREAKER_MS;
  console.warn(`[hex-tts] circuit breaker tripped for 60s (${reason}); pausing requests to the voice service`);
}

/**
 * All 10 NIX/FM core cast voices hosted permanently on hex GPU (ai CT 300 :8885)
 * running Qwen3-TTS-12Hz-1.7B-Base (9 hosts) + Qwen3-TTS-12Hz-0.6B-Base (Fred = FRED=C).
 * International cruise guest accents (cruise_*, atl_*) remain on local nixfm-tts CPU.
 */
export const HEX_TTS_VOICE_SET = new Set<string>([
  'fred_elevenlabs',
  'fred',
  'stuart_bell',
  'stuart',
  'am_eric',
  'larry',
  'larry_cloned',
  'jean',
  'marcus',
  'paul',
  'devon',
  'fantine',
  'claire',
  'cosette',
  'maya',
  'vera',
  'anna',
  'eponine',
  'nora',
]);

export function getHexTtsUrl(env: Record<string, string | undefined> = process.env): string {
  return String(env.HEX_TTS_URL || DEFAULT_HEX_TTS_URL).replace(/\/+$/, '');
}

export function isHexTtsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.HEX_TTS_ENABLED ?? '1').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

export function isHexTtsVoice(voice: string): boolean {
  return HEX_TTS_VOICE_SET.has(String(voice || '').trim().toLowerCase());
}

/**
 * Clean neural-TTS pronunciation prep for Qwen3-TTS on hex:
 * - Enforces Fred's permanent first-person + zero-profanity rule on Fred lines
 * - Applies neural-friendly pronunciation rules (Omarchy -> Oh-mar-key, NIX/FM -> Nicks F M,
 *   Wi-Fi, read/reed homograph, spoken times & time zones)
 * - Runs fixLiveHomograph (preserveLive: false) because Qwen3-TTS drifts broadcast "Live on/from NixFM"
 *   into verb /lɪv/ ("live in a house") just like PocketTTS does!
 */
export function prepareTextForHexTts(text: string, voice: string): string {
  const base = isFredVoice(voice) ? sanitizeFredSpokenLine(text) : String(text || '').trim();
  return prepareForTts(base, 'fred_elevenlabs', { preserveLive: false });
}

export interface HexTtsTurnOpts {
  url?: string;
  timeoutMs?: number;
  probeDuration: (filePath: string) => Promise<number>;
  env?: Record<string, string | undefined>;
}

export async function synthesizeHexTtsTurn(
  text: string,
  voice: string,
  outWav: string,
  opts: HexTtsTurnOpts,
): Promise<number> {
  if (!opts.url && isHexTtsCircuitOpen()) {
    throw new Error('hex-tts circuit breaker open');
  }
  const baseUrl = (opts.url || getHexTtsUrl(opts.env)).replace(/\/+$/, '');
  const spoken = prepareTextForHexTts(text, voice);
  if (!spoken) {
    throw new Error('hex-tts empty text after prep');
  }
  let wavBytes: Uint8Array;
  try {
    const res = await fetch(`${baseUrl}/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: spoken, voice }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
    if (!res.ok) {
      if (res.status >= 500 && !opts.url) tripHexTtsCircuitBreaker(`HTTP ${res.status}`);
      throw Object.assign(new Error(`hex-tts /speak HTTP ${res.status}`), { httpStatus: res.status });
    }
    wavBytes = new Uint8Array(await res.arrayBuffer());
    if (wavBytes.byteLength < 1000) {
      if (!opts.url) tripHexTtsCircuitBreaker('empty audio');
      throw new Error('hex-tts returned empty audio');
    }
    hexTtsCircuitOpenUntilMs = 0;
  } catch (err) {
    const httpStatus = Number((err as { httpStatus?: number })?.httpStatus || 0);
    // Only trip the remote GPU circuit breaker on network failures or 5xx responses (never 4xx input errors)
    if (!opts.url && !isHexTtsCircuitOpen() && (httpStatus === 0 || httpStatus >= 500)) {
      tripHexTtsCircuitBreaker(err instanceof Error ? err.message : String(err));
    }
    throw err;
  }
  await writeFile(outWav, wavBytes);
  return await opts.probeDuration(outWav);
}

// Studio voices are part of the identity of each host. A busy model must
// never turn a cast member into a different person halfway through a show.
export class VoiceUnavailableError extends Error {}

export async function renderStudioVoice(voice: string, render: () => Promise<number>): Promise<number> {
  if (!isHexTtsVoice(voice) || !isHexTtsEnabled()) {
    throw new VoiceUnavailableError('No primary studio voice for ' + voice);
  }
  try {
    const seconds = await render();
    if (!Number.isFinite(seconds) || seconds <= 0.1) throw new Error('unusable audio');
    return seconds;
  } catch (err) {
    throw new VoiceUnavailableError('Holding ' + voice + ' for original voice: ' + (err as Error).message);
  }
}

export interface HexTtsBatchItem {
  text: string;
  voice: string;
  outWav: string;
}

/**
 * Pre-renders all hex-tts-eligible turns in ONE batched GPU request (~0.52x RTF on Radeon 8060S).
 * Returns a Map from original item index -> durationSec for every turn written to disk.
 * Never throws: on network/503 error it logs one warning and returns an empty Map so the caller
 * falls back seamlessly to per-turn synthesis with zero stream drops.
 */
export async function synthesizeHexTtsBatch(
  items: HexTtsBatchItem[],
  opts: {
    url?: string;
    timeoutMs?: number;
    probeDuration?: (filePath: string) => Promise<number>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<Map<number, number>> {
  const durations = new Map<number, number>();
  if (!isHexTtsEnabled(opts.env)) return durations;
  if (!opts.url && isHexTtsCircuitOpen()) return durations;

  const eligible: Array<{ origIdx: number; item: HexTtsBatchItem; spoken: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (!isHexTtsVoice(it.voice) || !it.text.trim()) continue;
    const spoken = prepareTextForHexTts(it.text, it.voice);
    if (spoken) {
      eligible.push({ origIdx: i, item: it, spoken });
    }
  }
  if (eligible.length < 2) return durations;

  const baseUrl = (opts.url || getHexTtsUrl(opts.env)).replace(/\/+$/, '');
  const BATCH_CHUNK_MAX = 32;
  for (let offset = 0; offset < eligible.length; offset += BATCH_CHUNK_MAX) {
    const slice = eligible.slice(offset, offset + BATCH_CHUNK_MAX);
    try {
      const res = await fetch(`${baseUrl}/speak-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: slice.map((e) => ({ voice: e.item.voice, text: e.spoken })),
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
      });
      if (!res.ok) {
        if (res.status >= 500 && !opts.url) tripHexTtsCircuitBreaker(`/speak-batch HTTP ${res.status}`);
        else console.warn(`[hex-tts] /speak-batch HTTP ${res.status}; falling back to per-turn synthesis`);
        break;
      }
      const payload = (await res.json()) as {
        ok?: boolean;
        results?: Array<{ index: number; wavBase64: string; durationSec?: number }>;
      };
      if (!payload?.ok || !Array.isArray(payload.results)) {
        if (!opts.url) tripHexTtsCircuitBreaker('/speak-batch invalid payload');
        else console.warn('[hex-tts] /speak-batch invalid payload; falling back to per-turn synthesis');
        break;
      }
      for (const r of payload.results) {
        const target = slice[r.index];
        if (!target || typeof r.wavBase64 !== 'string' || r.wavBase64.length < 200) continue;
        try {
          const wavBuf = Buffer.from(r.wavBase64, 'base64');
          if (wavBuf.byteLength < 1000) continue;
          await writeFile(target.item.outWav, wavBuf);
          const dur = opts.probeDuration
            ? await opts.probeDuration(target.item.outWav)
            : Number(r.durationSec || 0);
          if (dur > 0.1) {
            durations.set(target.origIdx, dur);
          }
        } catch (itemErr) {
          console.warn(`[hex-tts] per-item write/probe failed for idx=${target.origIdx}: ${itemErr instanceof Error ? itemErr.message : String(itemErr)}`);
        }
      }
      if (durations.size > 0) hexTtsCircuitOpenUntilMs = 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!opts.url) tripHexTtsCircuitBreaker(msg);
      else console.warn(`[hex-tts] /speak-batch unavailable (${msg}); falling back`);
      break;
    }
  }
  if (durations.size > 0) {
    console.log(`[hex-tts] batched ${durations.size}/${eligible.length} turns on hex GPU ($0/mo)`);
  }
  return durations;
}
