#!/usr/bin/env bun
/**
 * NIX/FM Automated Pronunciation Auditor (100% Local PocketTTS + GPU whisper.cpp, $0 tokens)
 *
 * Modes:
 *   --mine                 Mine all daily transcripts/*.jsonl for uncovered tech/acronym/alphanum/trap words
 *   --audit-airing         Run local GPU Whisper on real aired MP3s and diff against exact aired scripts
 *   --probe-words [list]   Run PocketTTS -> GPU Whisper round-trip on trap words & uncovered terms
 *   --all                  Run all three modes and emit a self-contained dark HTML + JSON audit report
 *
 * Usage:
 *   bun run scripts/pronunciation-audit.ts --all --limit 8 --out /var/lib/nixfm/pronunciation-audit-latest.html
 */

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  chatMaintLlm,
  checkHexMaintSlot,
  checkMaintColabStatus,
  getMaintLlmConfig,
  stopMaintColabIfUnowned,
} from '../src/maint-llm.ts';
import { prepareForTts } from '../src/pronunciation.ts';
import techLexicon from '../src/tech-pronunciation.json' with { type: 'json' };

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const TTS_URL = process.env.NIXFM_TTS_URL || 'http://127.0.0.1:8881/speak';
const WHISPER_URL = process.env.EARS_WHISPER_URL || 'http://10.0.0.202:8178/v1/audio/transcriptions';

interface TechEntry {
  term: string;
  spoken: string;
  caseSensitive?: boolean;
  category?: string;
}

const KNOWN_TERMS = new Set((techLexicon.entries as TechEntry[]).map((e) => e.term.toLowerCase()));

// High-risk English letter-to-sound traps for neural TTS (short-E "ea", silent letters, homographs, slang)
export const BUILTIN_TRAP_WORDS: string[] = [
  'sweating', 'sweat', 'thread', 'threads', 'breath', 'breathe', 'spread', 'dread',
  'stealth', 'wealth', 'dealt', 'meant', 'leapt', 'meadow', 'feather', 'breakfast',
  'headset', 'deadpan', 'deadline', 'deadlock', 'readout', 'zealot', 'realm', 'treadmill',
  'steady', 'already', 'instead', 'measure', 'treasure', 'pleasure', 'weapon', 'peasant',
  'daemon', 'cache', 'niche', 'gauge', 'queue', 'subtle', 'debt', 'aisle', 'genre', 'segue',
  'colonel', 'epitome', 'hyperbole', 'facade', 'chassis', 'depot', 'debris', 'indict',
  'sudo', 'chmod', 'chown', 'nginx', 'kubectl', 'psql', 'sqlite', 'regex', 'tuple',
  'deque', 'async', 'enum', 'stdin', 'stdout', 'stderr', 'ioctl', 'sysctl', 'grep', 'awk',
  'meh', 'ugh', 'pwned', 'nah', 'nope', 'yep', 'woah', 'whoa',
];

const COMMON_STOP_CAPS = new Set([
  'I', 'A', 'OK', 'TV', 'FM', 'AM', 'US', 'UK', 'EU', 'AI', 'OS', 'PC', 'UI', 'UX', 'ID', 'IP', 'IO',
  'PM', 'ET', 'UTC', 'NIX', 'ATL', 'OMG', 'DIY', 'FAQ', 'DM', 'PR', 'CI', 'CD', 'VS', 'NO', 'SO',
  'OH', 'AH', 'HA', 'THE', 'AND', 'NOT', 'ALL', 'NOW', 'NEW', 'LIVE', 'REAL', 'FREE', 'ZERO', 'FULL',
  'FAST', 'BIG', 'YES', 'NAH', 'WAIT', 'STOP', 'JUST', 'HERE', 'THIS', 'THAT', 'WHAT', 'WHOA', 'BOOM',
  'YOU', 'IT', 'ON', 'IS', 'UP', 'VE', 'RE', 'LL', 'YOUR', 'HOLD', 'LINE', 'HEAD', 'SHIT', 'FUCK',
  'DAMN', 'HELL', 'NORA', 'LARRY', 'VERA', 'ANNA', 'MAYA', 'DEVON', 'CLAIRE', 'MARCUS', 'STUART',
  'FRED', 'MAX', 'WINDOW', 'KB', 'MB', 'GB', 'TB', 'MS',
]);

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
  'from', 'up', 'about', 'into', 'over', 'after', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might',
  'it', 'its', 'this', 'that', 'these', 'those', 'i', 'you', 'we', 'they', 'he', 'she', 'me', 'us',
  'them', 'my', 'your', 'our', 'their', 'not', 'no', 'so', 'just', 'like', 'right', 'now', 'here',
  'there', 'all', 'one', 'two', 'out', 'off', 'more', 'very', 'well', 'also', 'even', 'back', 'way',
  'really', 'actually', 'going', 'gonna', 'got', 'get', 'gets', 'make', 'makes', 'know', 'think',
  'want', 'need', 'see', 'look', 'say', 'said', 'thing', 'things', 'time', 'good', 'great', 'new',
  'when', 'what', 'which', 'who', 'where', 'how', 'why', 'than', 'then', 'them', 'some', 'any',
  'check', 'today', 'skip', 'said', 'word', 'phrase', 'note',
]);

function normalizeToken(w: string): string {
  return w.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Simple Soundex/skeleton phonetic key so obvious spelling variants don't false-alarm, while vowel/consonant drift does */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[n]!;
}

async function synthWav(voice: string, text: string): Promise<{ bytes: Uint8Array; durSec: number }> {
  const res = await fetch(TTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice }),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status} for ${voice}: ${text}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // Parse PCM WAV header (sampleRate @ 24, byteRate @ 28, data size @ 40)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const byteRate = buf.byteLength > 44 ? view.getUint32(28, true) : 48000;
  const dataSize = buf.byteLength > 44 ? view.getUint32(40, true) : Math.max(0, buf.byteLength - 44);
  const durSec = byteRate > 0 ? dataSize / byteRate : 0;
  return { bytes: buf, durSec };
}

async function transcribeAudio(bytes: Uint8Array, filename: string, mime = 'audio/wav'): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), filename);
  form.append('response_format', 'json');
  const res = await fetch(WHISPER_URL, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Whisper HTTP ${res.status}`);
  const data = (await res.json()) as { text?: string };
  return String(data.text || '').trim();
}

export interface MinedTerm {
  term: string;
  count: number;
  kind: 'allcaps' | 'mixed-tech' | 'ea-trap';
  currentTts: string;
}

export function mineTranscriptTexts(texts: string[]): {
  linesScanned: number;
  allCaps: MinedTerm[];
  mixedTech: MinedTerm[];
  eaTraps: MinedTerm[];
} {
  let linesScanned = 0;
  const capsCount = new Map<string, number>();
  const mixedCount = new Map<string, number>();
  const eaCount = new Map<string, number>();

  const eaSet = new Set(BUILTIN_TRAP_WORDS.filter((w) => w.includes('ea')));

  for (const t of texts) {
    if (!t) continue;
    linesScanned += 1;

    for (const m of t.matchAll(/\b[A-Z]{2,7}\b/g)) {
      const w = m[0]!;
      if (!KNOWN_TERMS.has(w.toLowerCase()) && !COMMON_STOP_CAPS.has(w)) {
        capsCount.set(w, (capsCount.get(w) || 0) + 1);
      }
    }
    for (const m of t.matchAll(/\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z]+_[A-Za-z0-9_]+|[A-Za-z]+\d+[A-Za-z0-9]*|\d+[A-Za-z]{2,4})\b/g)) {
      const w = m[0]!;
      const low = w.toLowerCase();
      if (
        !KNOWN_TERMS.has(low) &&
        !/^\d+(?:st|nd|rd|th|am|pm|hr|hrs|min|mins|sec|secs|ms|gb|mb|kb|tb|ghz|mhz|khz|hz|px|fps|db|gbps|mbps|kbps)$/.test(low)
      ) {
        mixedCount.set(w, (mixedCount.get(w) || 0) + 1);
      }
    }
    for (const m of t.matchAll(/\b[A-Za-z]*ea[A-Za-z]+\b/g)) {
      const low = m[0]!.toLowerCase();
      if (eaSet.has(low)) {
        eaCount.set(low, (eaCount.get(low) || 0) + 1);
      }
    }
  }

  const toList = (map: Map<string, number>, kind: MinedTerm['kind'], topN: number): MinedTerm[] =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([term, count]) => ({
        term,
        count,
        kind,
        currentTts: prepareForTts(term, 'am_eric').replace(/\.$/, ''),
      }));

  return {
    linesScanned,
    allCaps: toList(capsCount, 'allcaps', 35),
    mixedTech: toList(mixedCount, 'mixed-tech', 45),
    eaTraps: toList(eaCount, 'ea-trap', 30),
  };
}

async function mineTranscripts(): Promise<{
  filesScanned: number;
  linesScanned: number;
  allCaps: MinedTerm[];
  mixedTech: MinedTerm[];
  eaTraps: MinedTerm[];
}> {
  const dir = join(STATE_DIR, 'transcripts');
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jsonl')).sort();
  const texts: string[] = [];

  for (const f of files) {
    const raw = await readFile(join(dir, f), 'utf8').catch(() => '');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let obj: { lines?: Array<{ text?: string }> };
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      for (const ln of obj.lines || []) {
        if (ln.text) texts.push(ln.text);
      }
    }
  }

  return {
    filesScanned: files.length,
    ...mineTranscriptTexts(texts),
  };
}

export interface ProbeResult {
  word: string;
  ttsInput: string;
  voice: string;
  durSec: number;
  whisperHeard: string;
  heardTarget: string;
  suspect: boolean;
  reason: string;
}

async function probeWords(words: string[], voices: string[] = ['am_eric', 'anna']): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const rawWord of words) {
    const word = rawWord.trim();
    if (!word) continue;
    const carrier = `The word is ${word}. Remember ${word} clearly.`;
    const ttsInput = prepareForTts(carrier, 'am_eric');
    const ttsWord = prepareForTts(word, 'am_eric').replace(/\.$/, '');
    const normOrig = normalizeToken(word);
    const normSpoken = normalizeToken(ttsWord);

    for (const voice of voices) {
      try {
        const { bytes, durSec } = await synthWav(voice, ttsInput);
        const heard = await transcribeAudio(bytes, `probe-${normOrig}.wav`, 'audio/wav');
        const heardNorm = normalizeToken(heard);

        // Extract what Whisper placed in the target slots ("the word is X" / "remember X clearly")
        const m1 = /the\s+word\s+is\s+([A-Za-z0-9'-]+(?:\s+[A-Za-z0-9'-]+){0,3})/i.exec(heard);
        const m2 = /remember\s+([A-Za-z0-9'-]+(?:\s+[A-Za-z0-9'-]+){0,3})\s+clearly/i.exec(heard);
        const slot1 = (m1?.[1] || '').replace(/[.,!?]+$/, '').trim();
        const slot2 = (m2?.[1] || '').replace(/[.,!?]+$/, '').trim();
        const heardTarget = slot2 || slot1 || heard;

        const normHeard1 = normalizeToken(slot1);
        const normHeard2 = normalizeToken(slot2);
        const matchedOrig =
          (normOrig.length >= 2 && (heardNorm.includes(normOrig) || normHeard1 === normOrig || normHeard2 === normOrig));
        const matchedSpoken =
          (normSpoken.length >= 2 && (heardNorm.includes(normSpoken) || normHeard1 === normSpoken || normHeard2 === normSpoken));

        const minEdit = Math.min(
          normHeard1 ? levenshtein(normOrig, normHeard1) : 99,
          normHeard2 ? levenshtein(normOrig, normHeard2) : 99,
          normHeard1 && normSpoken ? levenshtein(normSpoken, normHeard1) : 99,
          normHeard2 && normSpoken ? levenshtein(normSpoken, normHeard2) : 99,
        );

        let suspect = false;
        let reason = 'ok';
        if (!matchedOrig && !matchedSpoken && minEdit >= 2) {
          suspect = true;
          reason = `whisper heard "${heardTarget}" instead of "${word}" (tts="${ttsWord}")`;
        } else if (durSec > 5.4 && word.length <= 10) {
          suspect = true;
          reason = `long duration (${durSec.toFixed(2)}s) - possible letter-by-letter spelling`;
        }

        results.push({
          word,
          ttsInput: ttsWord,
          voice,
          durSec: Number(durSec.toFixed(2)),
          whisperHeard: heard,
          heardTarget,
          suspect,
          reason,
        });
      } catch (err) {
        results.push({
          word,
          ttsInput: ttsWord,
          voice,
          durSec: 0,
          whisperHeard: '',
          heardTarget: '',
          suspect: true,
          reason: `probe error: ${(err as Error).message}`,
        });
      }
    }
  }
  return results;
}

export interface AiringMismatch {
  segmentId: string;
  title: string;
  scriptWord: string;
  ttsWord: string;
  whisperContext: string;
  occurrencesInSeg: number;
}

async function downsampleForWhisper(mp3Path: string): Promise<Uint8Array> {
  // Downsample large 192kbps stereo broadcast MP3s to lightweight 16kHz mono 32kbps MP3 (~4KB/s)
  // so multi-minute episodes never hit Whisper's HTTP 413 body size limit!
  const proc = Bun.spawn(
    ['ffmpeg', '-y', '-v', 'error', '-i', mp3Path, '-ar', '16000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3', 'pipe:1'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const out = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  const code = await proc.exited;
  if (code !== 0 || out.byteLength < 1024) {
    throw new Error(`ffmpeg downsample failed (code=${code})`);
  }
  return out;
}

async function auditAiredMp3s(limit = 6): Promise<{
  segmentsAudited: number;
  mismatches: AiringMismatch[];
}> {
  const airingDir = join(STATE_DIR, 'airing');
  const entries = (await readdir(airingDir).catch(() => []))
    .filter((f) => f.endsWith('.json') && !f.includes('bumper') && !f.includes('buffer-song'))
    .sort()
    .reverse();

  const mismatches: AiringMismatch[] = [];
  let audited = 0;

  for (const jf of entries) {
    if (audited >= limit) break;
    const stem = jf.replace(/\.json$/, '');
    const mp3Path = join(airingDir, `${stem}.mp3`);
    const st = await stat(mp3Path).catch(() => null);
    if (!st || st.size < 80_000) continue;

    try {
      const meta = JSON.parse(await readFile(join(airingDir, jf), 'utf8')) as {
        id: string;
        title?: string;
        lines?: Array<{ text?: string }>;
      };
      const scriptText = (meta.lines || []).map((l) => l.text || '').join(' ');
      if (scriptText.length < 120) continue;

      const mp3Bytes = await downsampleForWhisper(mp3Path);
      const heardText = await transcribeAudio(mp3Bytes, `${stem}.mp3`, 'audio/mpeg');
      const heardWords = new Set(
        (heardText.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 3),
      );
      const heardJoined = heardText.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');

      // Check distinctive words in the script (len >= 4, not stopwords) that disappeared completely from Whisper output
      const scriptCounts = new Map<string, number>();
      for (const m of scriptText.matchAll(/\b[A-Za-z][A-Za-z0-9_-]{3,}\b/g)) {
        const w = m[0]!;
        const low = w.toLowerCase();
        if (STOPWORDS.has(low)) continue;
        scriptCounts.set(w, (scriptCounts.get(w) || 0) + 1);
      }

      for (const [w, cnt] of scriptCounts.entries()) {
        const low = normalizeToken(w);
        if (low.length < 4 || heardWords.has(low)) continue;
        const ttsForm = prepareForTts(w, 'am_eric').replace(/\.$/, '');
        const ttsNormTokens = (ttsForm.toLowerCase().match(/[a-z0-9]+/g) || []).filter((x) => x.length >= 3);
        if (ttsNormTokens.length > 0 && ttsNormTokens.every((t) => heardWords.has(t))) continue;

        // Check fuzzy match (edit distance <= 1 for plurals/minor whisper variance)
        let closeMatch = false;
        for (const hw of heardWords) {
          if (Math.abs(hw.length - low.length) <= 1 && levenshtein(hw, low) <= 1) {
            closeMatch = true;
            break;
          }
        }
        if (closeMatch) continue;

        // Grab short snippet around where the word appeared in script
        const idx = scriptText.indexOf(w);
        const snippet = idx >= 0 ? scriptText.slice(Math.max(0, idx - 25), Math.min(scriptText.length, idx + 45)) : w;
        // Try to find nearby anchor word in heardText
        const anchorWords = snippet.toLowerCase().match(/[a-z]{5,}/g)?.filter((x) => x !== low && heardWords.has(x)) || [];
        let whisperCtx = '(not found in Whisper transcript)';
        if (anchorWords[0]) {
          const hIdx = heardJoined.indexOf(anchorWords[0]);
          if (hIdx >= 0) {
            whisperCtx = heardText.slice(Math.max(0, hIdx - 35), Math.min(heardText.length, hIdx + 65)).trim();
          }
        }
        mismatches.push({
          segmentId: meta.id || stem,
          title: meta.title || stem,
          scriptWord: w,
          ttsWord: ttsForm,
          whisperContext: whisperCtx,
          occurrencesInSeg: cnt,
        });
      }
      audited += 1;
    } catch (err) {
      console.error(`[audit-airing] skipped ${stem}: ${(err as Error).message}`);
    }
  }

  return { segmentsAudited: audited, mismatches };
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderHtmlReport(report: Record<string, unknown>): string {
  const probe = (report.probe as ProbeResult[] | undefined) || [];
  const suspects = probe.filter((p) => p.suspect);
  const airing = (report.airing as { segmentsAudited: number; mismatches: AiringMismatch[] } | undefined) || {
    segmentsAudited: 0,
    mismatches: [],
  };
  const mined = report.mined as
    | { filesScanned: number; linesScanned: number; allCaps: MinedTerm[]; mixedTech: MinedTerm[]; eaTraps: MinedTerm[] }
    | undefined;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NIX/FM Pronunciation Audit Report</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 24px; background: #070b10; color: #e6f0f7; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  h1 { margin: 0 0 6px; color: #00f5a0; font-size: 22px; }
  h2 { margin: 22px 0 8px; color: #55d6ff; font-size: 16px; border-bottom: 1px solid #1e3144; padding-bottom: 4px; }
  .meta { color: #8aa5bc; font-size: 12px; margin-bottom: 18px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; margin-bottom: 18px; }
  .card { background: #0e1620; border: 1px solid #1e3144; border-radius: 10px; padding: 14px; }
  .card .k { font-size: 11px; color: #8aa5bc; text-transform: uppercase; }
  .card .v { font-size: 24px; color: #00f5a0; font-weight: 700; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; background: #0e1620; border: 1px solid #1e3144; font-size: 12px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #162433; vertical-align: top; }
  th { background: #121f2e; color: #8ad8ff; }
  .bad { color: #ff6b81; font-weight: 700; }
  .ok { color: #00f5a0; }
</style>
</head>
<body>
  <h1>NIX/FM Automated Pronunciation Audit</h1>
  <div class="meta">Generated ${escapeHtml(String(report.generatedAt))} | Lexicon entries: ${techLexicon.entries.length}</div>
  <div class="grid">
    <div class="card"><div class="k">Lines Mined</div><div class="v">${mined?.linesScanned ?? 0}</div></div>
    <div class="card"><div class="k">Aired MP3s Audited</div><div class="v">${airing.segmentsAudited}</div></div>
    <div class="card"><div class="k">Probe Suspects</div><div class="v">${suspects.length} / ${probe.length}</div></div>
    <div class="card"><div class="k">Airing Mismatches</div><div class="v">${airing.mismatches.length}</div></div>
  </div>

  <h2>1. Live PocketTTS -> Whisper Probe Suspects (${suspects.length})</h2>
  <table>
    <thead><tr><th>Word</th><th>Voice</th><th>TTS Form</th><th>Dur</th><th>Whisper Heard</th><th>Reason</th></tr></thead>
    <tbody>
      ${suspects
        .map(
          (s) =>
            `<tr><td class="bad">${escapeHtml(s.word)}</td><td>${escapeHtml(s.voice)}</td><td>${escapeHtml(s.ttsInput)}</td><td>${s.durSec}s</td><td>${escapeHtml(s.whisperHeard)}</td><td>${escapeHtml(s.reason)}</td></tr>`,
        )
        .join('\n')}
    </tbody>
  </table>

  <h2>2. Real Aired MP3 Mismatches (${airing.mismatches.length})</h2>
  <table>
    <thead><tr><th>Script Word</th><th>Current TTS</th><th>Segment</th><th>Whisper Context</th></tr></thead>
    <tbody>
      ${airing.mismatches
        .slice(0, 80)
        .map(
          (m) =>
            `<tr><td class="bad">${escapeHtml(m.scriptWord)}</td><td>${escapeHtml(m.ttsWord)}</td><td>${escapeHtml(m.title)}</td><td>${escapeHtml(m.whisperContext)}</td></tr>`,
        )
        .join('\n')}
    </tbody>
  </table>

  <h2>3. Top Uncovered Mixed/Tech Tokens From Transcripts</h2>
  <table>
    <thead><tr><th>Token</th><th>Count</th><th>Current TTS Output</th></tr></thead>
    <tbody>
      ${(mined?.mixedTech || [])
        .map(
          (t) =>
            `<tr><td>${escapeHtml(t.term)}</td><td>${t.count}</td><td>${escapeHtml(t.currentTts)}</td></tr>`,
        )
        .join('\n')}
    </tbody>
  </table>

  <script type="application/json" id="audit-state">${JSON.stringify(report).replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const runAll = args.includes('--all') || args.length === 0;
  const doMine = runAll || args.includes('--mine');
  const doAiring = runAll || args.includes('--audit-airing');
  const doProbe = runAll || args.includes('--probe-words');

  const limitIdx = args.indexOf('--limit');
  const airingLimit = limitIdx >= 0 ? Math.max(1, Number(args[limitIdx + 1]) || 4) : 4;

  const outIdx = args.indexOf('--out');
  const outHtml = outIdx >= 0 ? args[outIdx + 1] : '';

  const customProbeIdx = args.indexOf('--probe-words');
  const customWordsArg =
    customProbeIdx >= 0 && args[customProbeIdx + 1] && !args[customProbeIdx + 1]!.startsWith('--')
      ? args[customProbeIdx + 1]!
      : '';

  const report: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    lexiconCount: techLexicon.entries.length,
  };

  let minedTermsForProbe: string[] = [];
  if (doMine) {
    const mined = await mineTranscripts();
    report.mined = mined;
    console.log(
      `[mine] scanned ${mined.linesScanned} lines across ${mined.filesScanned} daily logs | uncovered caps=${mined.allCaps.length}, mixed=${mined.mixedTech.length}, ea=${mined.eaTraps.length}`,
    );
    minedTermsForProbe = [
      ...mined.allCaps.slice(0, 18).map((x) => x.term),
      ...mined.mixedTech.slice(0, 28).map((x) => x.term),
    ];
  }

  if (doProbe) {
    const wordsToProbe = customWordsArg
      ? customWordsArg.split(',').map((s) => s.trim()).filter(Boolean)
      : [...new Set([...BUILTIN_TRAP_WORDS, ...minedTermsForProbe])];
    console.log(`[probe] testing ${wordsToProbe.length} words on PocketTTS -> GPU Whisper...`);
    const probeRes = await probeWords(wordsToProbe, ['am_eric', 'anna']);
    const suspects = probeRes.filter((r) => r.suspect);
    report.probe = probeRes;
    console.log(`[probe] flagged ${suspects.length}/${probeRes.length} voice-word pairs:`);
    for (const s of suspects) {
      console.log(`  SUSPECT [${s.voice}] "${s.word}" (tts="${s.ttsInput}", ${s.durSec}s) -> heard="${s.heardTarget}" | ${s.reason}`);
    }
  }

  if (doAiring) {
    console.log(`[audit-airing] transcribing latest ${airingLimit} real aired MP3s via local GPU Whisper...`);
    const airingRes = await auditAiredMp3s(airingLimit);
    report.airing = airingRes;
    console.log(`[audit-airing] audited ${airingRes.segmentsAudited} MP3s, found ${airingRes.mismatches.length} candidate word mismatches:`);
    for (const m of airingRes.mismatches.slice(0, 40)) {
      console.log(`  AIR-MISMATCH "${m.scriptWord}" (tts="${m.ttsWord}") in "${m.title}" | whisper="${m.whisperContext}"`);
    }
  }

  if (args.includes('--llm-suggest')) {
    const terms = [
      ...((Array.isArray(report.probe) ? report.probe : []) as any[])
        .filter((r) => r.suspect)
        .slice(0, 15)
        .map((r) => `${r.word} (heard="${r.heardTarget}")`),
      ...((((report.airing as any)?.mismatches) || []) as any[])
        .slice(0, 15)
        .map((m) => `${m.scriptWord} (heard="${m.whisperContext}")`),
    ];
    if (terms.length > 0) {
      const cfg = getMaintLlmConfig();
      if (cfg.backend === 'cpu') {
        console.log('[llm-suggest] skipped: NIXFM_MAINT_BACKEND=cpu');
      } else if (cfg.backend === 'colab') {
        const st = await checkMaintColabStatus();
        if (!st.ok || st.state === 'warming' || st.inFlight > 0) {
          console.log(
            `[llm-suggest] skipped: shared Colab proxy busy/offline (state=${st.state}, inFlight=${st.inFlight})`,
          );
        } else {
          console.log(`[llm-suggest] drafting lexicon phonetics via opt-in Colab proxy for ${terms.length} items...`);
          try {
            const res = await chatMaintLlm({
              system:
                'You are a broadcast pronunciation engineer. Suggest concise spoken phonetic spellings for tech terms for PocketTTS.',
              prompt: `Return ONLY JSON array [{"term":"...","spoken":"..."}] for:\n${terms.join('\n')}`,
              maxTokens: 1600,
            });
            report.llmSuggestions = res.ok
              ? {
                  model: res.resolvedModel,
                  gpuTier: res.gpuTier,
                  warmMs: res.warmMs,
                  elapsedMs: res.elapsedMs,
                  raw: res.content,
                }
              : { error: res.error };
            console.log(
              res.ok
                ? `[llm-suggest] received suggestions (${res.gpuTier}/${res.resolvedModel}, ${res.elapsedMs}ms)`
                : `[llm-suggest] skipped: ${res.error}`,
            );
          } finally {
            if (!args.includes('--keep-warm')) {
              const stopRes = await stopMaintColabIfUnowned();
              console.log(`[llm-suggest] colab stop: stopped=${stopRes.stopped} reason=${stopRes.reason}`);
            }
          }
        }
      } else {
        // Default: yield-gated local resident hex (0 CU, never touches Colab).
        const hexSlot = await checkHexMaintSlot({
          model: cfg.model,
          pipelinePath: join(STATE_DIR, 'studio-pipeline.json'),
        });
        if (!hexSlot.safe) {
          console.log(`[llm-suggest] skipped: local hex yielded (${hexSlot.reason})`);
        } else {
          console.log(`[llm-suggest] drafting lexicon phonetics via resident hex (${cfg.model}) for ${terms.length} items...`);
          const res = await chatMaintLlm({
            system:
              'You are a broadcast pronunciation engineer. Suggest concise spoken phonetic spellings for tech terms for PocketTTS.',
            prompt: `Return ONLY JSON array [{"term":"...","spoken":"..."}] for:\n${terms.join('\n')}`,
            maxTokens: 1600,
          });
          report.llmSuggestions = res.ok
            ? {
                model: res.resolvedModel,
                gpuTier: res.gpuTier,
                warmMs: res.warmMs,
                elapsedMs: res.elapsedMs,
                raw: res.content,
              }
            : { error: res.error };
          console.log(
            res.ok
              ? `[llm-suggest] received suggestions (${res.gpuTier}/${res.resolvedModel}, ${res.elapsedMs}ms)`
              : `[llm-suggest] skipped: ${res.error}`,
          );
        }
      }
    }
  }

  if (outHtml) {
    await writeFile(outHtml, renderHtmlReport(report));
    await writeFile(outHtml.replace(/\.html$/i, '.json'), JSON.stringify(report, null, 2));
    console.log(`[audit] wrote dark HTML report -> ${outHtml}`);
  }
}
