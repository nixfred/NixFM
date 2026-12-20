#!/usr/bin/env bun
/**
 * Build pipeline for NIX/FM Channel 2 — Rotation 2: NIX/FM B-SIDES (Beyond the 33)
 *
 * Keeps the Official 33 countdown 100% untouched and builds all 69 B-Sides:
 *   - episodes/bsides-opener.mp3 + episodes/bsides-sweeper-1..5.mp3
 *   - episodes/bside-01..69.mp3 (DJ nixfred ElevenLabs v4 intro -> clean 0.35s breath or
 *     Casey Kasem ducked overlap -> full song mastered to -16 LUFS 192k stereo -> 2.5s fade-out)
 *   - videos/bside-01..69.mp4 (1280x720 H.264/AAC downloadable music videos with custom B-Side art,
 *     amber/emerald waveform, B-SIDE #XX / 69 badge, wrapped DJ captions, and Behind-the-Music liner notes)
 *   - bsides-manifest.json (NEVER modifies manifest.json of the Official 33!)
 *
 * Resumable: skips already-generated voice/episode/MP4 files unless --force is passed.
 */

import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pronounceNixForSpeech } from '../src/pronunciation.ts';

const ROOT_DIR = resolve(import.meta.dir, '..');
const OUT_DIR = process.env.BSIDES_OUT_DIR || '/tmp/ch2-bsides/out';
const RAW_SONGS_DIR = process.env.BSIDES_RAW_DIR || '/tmp/ch2-bsides/raw';
const FORCE = process.argv.includes('--force');
const SKIP_MP4 = process.argv.includes('--skip-mp4');
const VOICE_CONCURRENCY = Math.max(1, Math.min(4, Number(process.env.BSIDES_VOICE_JOBS || 3)));
const MIX_CONCURRENCY = Math.max(1, Math.min(6, Number(process.env.BSIDES_MIX_JOBS || 4)));
const MP4_CONCURRENCY = Math.max(1, Math.min(6, Number(process.env.BSIDES_MP4_JOBS || 4)));

interface BsideLoreTrack {
  bside: number;
  title: string;
  artist: string;
  xHandle?: string | null;
  xStatusId?: string | null;
  pr?: number | null;
  spokenStart: boolean;
  creatorBio: string;
  creatorLinks: string[];
  theme: string;
  style: string;
  origin: string;
  backstory: string;
  lyricHighlight: string;
  djHook: string;
  file: string;
  durationSec: number;
  explicit: boolean;
  coverPath: string;
  coverUrl: string;
}

interface BsideScriptData {
  version: number;
  rotation: 'bsides';
  voiceId: string;
  voiceName: string;
  modelId: string;
  voiceSettings: { stability: number; similarityBoost: number };
  bsidesOrder: number[];
  sweeperAfterBsides: Record<string, string>;
  opener: { id: string; title: string; captionText: string; ttsText: string };
  sweepers: Array<{ id: string; title: string; captionText: string; ttsText: string }>;
  tracks: Array<{ bside: number; milestone: string | null; captionText: string; ttsText: string }>;
}

async function fileExistsNonEmpty(p: string, minBytes = 4096): Promise<boolean> {
  const s = await stat(p).catch(() => null);
  return !!s && s.size >= minBytes;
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
    'ffprobe', '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', filePath,
  ]);
  const n = code === 0 ? parseFloat(stdout.trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function assTs(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function sanitizeAssText(text: string): string {
  return text
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\[(?:laughs|excited|sarcastic|sighs|whispers|warmly)\]\s*/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[{}]/g, '')
    .trim();
}

function wrapAss(text: string, maxChars = 64): string {
  const clean = sanitizeAssText(text);
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.join('\\N');
}

function splitCaptionChunks(text: string): string[] {
  const clean = sanitizeAssText(text);
  const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || [clean];
  const chunks: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (!buf) {
      buf = s;
    } else if (buf.length + 1 + s.length <= 138) {
      buf += ' ' + s;
    } else {
      chunks.push(buf);
      buf = s;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function generateVoice(
  client: ElevenLabsClient,
  scripts: BsideScriptData,
  ttsText: string,
  outPath: string,
  label: string,
): Promise<void> {
  if (!FORCE && await fileExistsNonEmpty(outPath, 8000)) {
    console.log(`[voice] CACHED ${label}`);
    return;
  }
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await client.textToSpeech.convert(scripts.voiceId, {
        text: pronounceNixForSpeech(ttsText),
        modelId: scripts.modelId,
        outputFormat: 'mp3_44100_192',
        voiceSettings: {
          stability: scripts.voiceSettings.stability,
          similarityBoost: scripts.voiceSettings.similarityBoost,
        },
      });
      const chunks: Uint8Array[] = [];
      for await (const c of response) chunks.push(c);
      const buf = Buffer.concat(chunks);
      if (buf.length < 4000) throw new Error(`Too small (${buf.length} bytes)`);
      await writeFile(outPath, buf);
      const dur = await probeDuration(outPath);
      console.log(`[voice] OK ${label} (${dur.toFixed(1)}s, ${(buf.length / 1024).toFixed(0)} KB)`);
      return;
    } catch (err) {
      console.error(`[voice] attempt ${attempt} failed for ${label}:`, err);
      if (attempt === 4) throw err;
      await Bun.sleep(2500 * attempt);
    }
  }
}

async function masterStandaloneVoice(rawPath: string, outMp3: string): Promise<number> {
  if (!FORCE && await fileExistsNonEmpty(outMp3, 8000)) {
    return probeDuration(outMp3);
  }
  const res = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
    '-i', rawPath,
    '-af', [
      'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB',
      'areverse',
      'silenceremove=start_periods=1:start_silence=0.15:start_threshold=-42dB',
      'areverse',
      'highpass=f=75',
      'equalizer=f=180:t=q:w=1.2:g=2.5',
      'equalizer=f=3200:t=q:w=1.4:g=2.0',
      'acompressor=threshold=-18dB:ratio=3:attack=8:release=120',
      'loudnorm=I=-16:TP=-1.5:LRA=9',
      'apad=pad_dur=0.45',
    ].join(','),
    '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2',
    outMp3,
  ]);
  if (res.code !== 0) throw new Error(`masterStandaloneVoice failed: ${res.stderr}`);
  return probeDuration(outMp3);
}

async function masterBsideEpisode(
  lore: BsideLoreTrack,
  rawVoicePath: string,
  origSongPath: string,
  outEpisodeMp3: string,
  workDir: string,
): Promise<{ introDurationSec: number; songDurationSec: number; overlapSec: number; totalDurationSec: number }> {
  const pad = String(lore.bside).padStart(2, '0');
  const voiceWav = join(workDir, `voice-${pad}.wav`);
  const songWav = join(workDir, `song-${pad}.wav`);

  if (!FORCE && await fileExistsNonEmpty(outEpisodeMp3, 100000)) {
    const [voiceDur, songDur, totalDur] = await Promise.all([
      probeDuration(rawVoicePath),
      probeDuration(origSongPath),
      probeDuration(outEpisodeMp3),
    ]);
    const useOverlap = !lore.spokenStart && voiceDur > 6.0 && songDur > 20.0;
    const overlapSec = useOverlap ? 3.8 : 0.0;
    return {
      introDurationSec: Number(voiceDur.toFixed(2)),
      songDurationSec: Number(songDur.toFixed(2)),
      overlapSec,
      totalDurationSec: Number(totalDur.toFixed(2)),
    };
  }

  const vRes = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
    '-i', rawVoicePath,
    '-af', [
      'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB',
      'areverse',
      'silenceremove=start_periods=1:start_silence=0.15:start_threshold=-42dB',
      'areverse',
      'highpass=f=75',
      'equalizer=f=180:t=q:w=1.2:g=2.5',
      'equalizer=f=3200:t=q:w=1.4:g=2.0',
      'acompressor=threshold=-18dB:ratio=3:attack=8:release=120',
      'loudnorm=I=-16:TP=-1.5:LRA=9',
    ].join(','),
    '-ar', '44100', '-ac', '2', voiceWav,
  ]);
  if (vRes.code !== 0) throw new Error(`voice wav failed B${pad}: ${vRes.stderr}`);

  const voiceDur = await probeDuration(voiceWav);
  const rawSongDur = await probeDuration(origSongPath);
  const fadeOutStart = Math.max(1, rawSongDur - 2.6);

  let songAf = `afade=t=out:st=${fadeOutStart.toFixed(2)}:d=2.5,loudnorm=I=-16.0:TP=-1.5:LRA=11`;
  const measRes = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-hide_banner', '-i', origSongPath,
    '-af', 'loudnorm=I=-16.0:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-',
  ]);
  const jMatch = /\{[\s\S]*"input_i"[\s\S]*\}/.exec(measRes.stderr);
  if (jMatch) {
    try {
      const m = JSON.parse(jMatch[0]) as Record<string, string>;
      if (m.input_i && m.input_tp && m.input_lra && m.input_thresh && m.target_offset) {
        songAf = `loudnorm=I=-16.0:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=2.5`;
      }
    } catch {}
  }
  const sRes = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
    '-i', origSongPath,
    '-af', songAf,
    '-ar', '44100', '-ac', '2', songWav,
  ]);
  if (sRes.code !== 0) throw new Error(`song wav failed B${pad}: ${sRes.stderr}`);
  const songDur = await probeDuration(songWav);

  const useOverlap = !lore.spokenStart && voiceDur > 6.0 && songDur > 20.0;
  const overlapSec = useOverlap ? 3.8 : 0.0;

  if (useOverlap) {
    const delayMs = Math.max(0, Math.round((voiceDur - overlapSec) * 1000));
    const swellStart = (overlapSec - 1.1).toFixed(2);
    const swellEnd = (overlapSec + 0.35).toFixed(2);
    const volExpr = `if(lt(t,${swellStart}),0.22,if(lt(t,${swellEnd}),0.22+0.78*((t-${swellStart})/(${swellEnd}-${swellStart})),1.0))`;

    const mixRes = await runCmd([
      'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
      '-i', voiceWav,
      '-i', songWav,
      '-filter_complex', [
        `[0:a]afade=t=out:st=${Math.max(0.1, voiceDur - 0.12).toFixed(2)}:d=0.12[v]`,
        `[1:a]afade=t=in:st=0:d=1.2,volume='${volExpr}':eval=frame,adelay=${delayMs}|${delayMs}[s]`,
        `[v][s]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`,
      ].join(';'),
      '-map', '[aout]',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      outEpisodeMp3,
    ]);
    if (mixRes.code !== 0) throw new Error(`overlap mix failed B${pad}: ${mixRes.stderr}`);
  } else {
    const mixRes = await runCmd([
      'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
      '-i', voiceWav,
      '-f', 'lavfi', '-t', '0.35', '-i', 'anullsrc=r=44100:cl=stereo',
      '-i', songWav,
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[aout]',
      '-map', '[aout]',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      outEpisodeMp3,
    ]);
    if (mixRes.code !== 0) throw new Error(`concat mix failed B${pad}: ${mixRes.stderr}`);
  }

  const totalDur = await probeDuration(outEpisodeMp3);
  return {
    introDurationSec: Number(voiceDur.toFixed(2)),
    songDurationSec: Number(songDur.toFixed(2)),
    overlapSec,
    totalDurationSec: Number(totalDur.toFixed(2)),
  };
}

async function renderBsideMp4(
  lore: BsideLoreTrack,
  script: { bside: number; milestone: string | null; captionText: string },
  episodeMp3: string,
  introDur: number,
  totalDur: number,
  outMp4: string,
  workDir: string,
  totalBsides: number,
): Promise<number> {
  const pad = String(lore.bside).padStart(2, '0');
  if (!FORCE && await fileExistsNonEmpty(outMp4, 400000)) {
    const s = await stat(outMp4);
    console.log(`[mp4] CACHED B${pad} ${(s.size / 1024 / 1024).toFixed(1)} MB`);
    return s.size;
  }

  const coverJpg = join(ROOT_DIR, lore.coverPath);
  const bgPng = join(workDir, `bg-${pad}.png`);
  const assPath = join(workDir, `sub-${pad}.ass`);

  // Amber/emerald B-Sides broadcast aesthetic (distinct from Countdown emerald!)
  const bgRes = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
    '-i', coverJpg,
    '-filter_complex', [
      '[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,gblur=sigma=24,eq=brightness=-0.34:saturation=0.90[bg0]',
      '[0:v]scale=420:236:force_original_aspect_ratio=increase,crop=420:236[thumb]',
      '[bg0]drawbox=x=0:y=0:w=1280:h=6:color=#ffaa33:t=fill,' +
        'drawbox=x=44:y=218:w=748:h=174:color=#070b10@0.82:t=fill,' +
        'drawbox=x=44:y=218:w=748:h=174:color=#3a2e1a:t=2,' +
        'drawbox=x=812:y=154:w=424:h=240:color=#ffaa33@0.85:t=2,' +
        'drawbox=x=44:y=414:w=1192:h=228:color=#070b10@0.86:t=fill,' +
        'drawbox=x=44:y=414:w=1192:h=228:color=#3a2e1a:t=2,' +
        'drawbox=x=0:y=660:w=1280:h=60:color=#070b10@0.92:t=fill,' +
        'drawbox=x=0:y=660:w=1280:h=2:color=#3a2e1a:t=fill[bg1]',
      '[bg1][thumb]overlay=x=814:y=156[out]',
    ].join(';'),
    '-map', '[out]', '-frames:v', '1', bgPng,
  ]);
  if (bgRes.code !== 0) throw new Error(`bg png failed B${pad}: ${bgRes.stderr}`);

  const badgeText = lore.explicit
    ? ` B-SIDE #${pad} / ${totalBsides}  |  EXPLICIT `
    : ` B-SIDE #${pad} / ${totalBsides} `;
  const titleClean = sanitizeAssText(lore.title);
  const artistCredit = lore.xHandle ? `${lore.artist} (@${lore.xHandle})` : lore.artist;
  const styleTrim = lore.style.length > 42 ? `${lore.style.slice(0, 39).trim()}...` : lore.style;
  const subClean = sanitizeAssText(`${artistCredit}  |  ${styleTrim}  |  DJ nixfred`);

  const assLines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1280',
    'PlayResY: 720',
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: TopTag,JetBrains Mono,19,&H0033AAFF,&H0033AAFF,&H00080C10,&H00000000,-1,0,0,0,100,100,2,0,1,2,0,7,48,48,22,1',
    `Style: CountBadge,JetBrains Mono,20,&H00100C08,&H00100C08,${lore.explicit ? '&H005555FF' : '&H0033AAFF'},${lore.explicit ? '&H005555FF' : '&H0033AAFF'},-1,0,0,0,100,100,1,0,3,8,0,9,48,48,22,1`,
    'Style: Title,DejaVu Sans,38,&H00FFFFFF,&H00FFFFFF,&H00080C10,&H00000000,-1,0,0,0,100,100,0,0,1,2,1,7,48,480,68,1',
    'Style: Subtitle,DejaVu Sans,21,&H00C8D6E5,&H00C8D6E5,&H00080C10,&H00000000,0,0,0,0,100,100,0,0,1,1,0,7,48,480,124,1',
    'Style: Speaker,JetBrains Mono,20,&H0033AAFF,&H0033AAFF,&H00080C10,&H00000000,-1,0,0,0,100,100,1,0,1,1,0,7,72,72,432,1',
    'Style: Caption,DejaVu Sans,26,&H00F4F8FB,&H00F4F8FB,&H00080C10,&H00000000,0,0,0,0,100,100,0,0,1,2,0,7,72,72,474,1',
    'Style: Lore,DejaVu Sans,23,&H00D8E4EE,&H00D8E4EE,&H00080C10,&H00000000,0,0,0,0,100,100,0,0,1,1,0,7,72,72,474,1',
    'Style: Footer,JetBrains Mono,19,&H009AB0C4,&H009AB0C4,&H00080C10,&H00000000,-1,0,0,0,100,100,1,0,1,1,0,2,48,48,18,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,0:00:00.00,${assTs(totalDur)},TopTag,,0,0,0,,NIX/FM B-SIDES  |  BEYOND THE 33  |  ROTATION 2`,
    `Dialogue: 0,0:00:00.00,${assTs(totalDur)},CountBadge,,0,0,0,,${badgeText}`,
    `Dialogue: 0,0:00:00.00,${assTs(totalDur)},Title,,0,0,0,,${titleClean}`,
    `Dialogue: 0,0:00:00.00,${assTs(totalDur)},Subtitle,,0,0,0,,${subClean}`,
    `Dialogue: 0,0:00:00.00,${assTs(totalDur)},Footer,,0,0,0,,nixfm.com/omarchy/bside/${lore.bside}  |  Follow @nixfred${lore.xHandle ? ` & @${lore.xHandle}` : ''} on X  |  CH 2 B-Sides`,
    `Dialogue: 1,0:00:00.00,${assTs(introDur)},Speaker,,0,0,0,,ON THE MIC: DJ nixfred${script.milestone ? `  (${sanitizeAssText(script.milestone)})` : '  (NIX/FM B-Sides)'}`,
    `Dialogue: 1,${assTs(introDur + 0.15)},${assTs(totalDur)},Speaker,,0,0,0,,NOW SPINNING: B-SIDE #${pad} ${titleClean} - ${sanitizeAssText(artistCredit)}`,
  ];

  const chunks = splitCaptionChunks(script.captionText);
  const totalChars = Math.max(1, chunks.reduce((a, b) => a + b.length, 0));
  let curT = 0.0;
  for (let i = 0; i < chunks.length; i++) {
    const share = chunks[i]!.length / totalChars;
    const endT = i === chunks.length - 1 ? introDur : Math.min(introDur, curT + share * introDur);
    assLines.push(`Dialogue: 2,${assTs(curT)},${assTs(endT)},Caption,,0,0,0,,${wrapAss(chunks[i]!, 66)}`);
    curT = endT;
  }

  const songStart = introDur + 0.25;
  const songSpan = Math.max(10, totalDur - songStart);
  const cards = [
    `THE BACKSTORY: ${sanitizeAssText(lore.backstory)}`,
    `CREATOR: ${sanitizeAssText(artistCredit)} - ${sanitizeAssText(lore.creatorBio)}`,
    `LYRIC HIGHLIGHT: "${sanitizeAssText(lore.lyricHighlight)}"`,
    `ORIGIN: ${sanitizeAssText(lore.origin)}`,
    `STREAM & DOWNLOAD ALL 69 B-SIDES + THE OFFICIAL 33: nixfm.com/omarchy/bside/${lore.bside}  |  Follow @nixfred on X!`,
  ];
  const slot = songSpan / cards.length;
  for (let i = 0; i < cards.length; i++) {
    const s = songStart + i * slot;
    const e = i === cards.length - 1 ? totalDur : songStart + (i + 1) * slot;
    assLines.push(`Dialogue: 2,${assTs(s)},${assTs(e)},Lore,,0,0,0,,${wrapAss(cards[i]!, 74)}`);
  }

  await writeFile(assPath, assLines.join('\n') + '\n', 'utf8');

  const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const mp4Res = await runCmd([
    'nice', '-n', '10', 'ffmpeg', '-y', '-v', 'error',
    '-i', episodeMp3,
    '-loop', '1', '-r', '10', '-t', (totalDur + 0.3).toFixed(2), '-i', bgPng,
    '-filter_complex', [
      '[0:a]showwaves=s=720x150:mode=cline:rate=10:scale=sqrt:draw=full:colors=0xffaa33|0x00f5a0,format=rgba[wave]',
      `[1:v][wave]overlay=x=58:y=230:eof_action=pass,ass='${assEsc}',format=yuv420p[vout]`,
    ].join(';'),
    '-map', '[vout]', '-map', '0:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-r', '10', '-g', '20', '-threads', '3',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
    '-movflags', '+faststart', '-shortest',
    outMp4,
  ]);
  if (mp4Res.code !== 0) throw new Error(`mp4 render failed B${pad}: ${mp4Res.stderr}`);
  const st = await stat(outMp4);
  console.log(`[mp4] OK B${pad} ${lore.title} (${(st.size / 1024 / 1024).toFixed(1)} MB)`);
  return st.size;
}

async function main(): Promise<void> {
  if (!process.env.ELEVENLABS_API_KEY) {
    throw new Error('ELEVENLABS_API_KEY is not set in environment / .env');
  }
  const loreData = JSON.parse(
    await readFile(join(ROOT_DIR, 'data/omarchy-ch2-bsides-lore.json'), 'utf8'),
  ) as { tracks: BsideLoreTrack[] };
  const scripts = JSON.parse(
    await readFile(join(ROOT_DIR, 'data/omarchy-ch2-bsides-scripts.json'), 'utf8'),
  ) as BsideScriptData;

  const loreByNum = new Map<number, BsideLoreTrack>(loreData.tracks.map((t) => [t.bside, t]));
  const scriptByNum = new Map(scripts.tracks.map((t) => [t.bside, t]));
  const totalBsides = scripts.bsidesOrder.length;

  const voicesDir = join(OUT_DIR, 'voices');
  const episodesDir = join(OUT_DIR, 'episodes');
  const videosDir = join(OUT_DIR, 'videos');
  const workDir = join(OUT_DIR, 'work');
  await mkdir(voicesDir, { recursive: true });
  await mkdir(episodesDir, { recursive: true });
  await mkdir(videosDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const client = new ElevenLabsClient();

  console.log(`=== PHASE 1: ElevenLabs v4 Voice Generation (${1 + scripts.sweepers.length + totalBsides} clips, concurrency=${VOICE_CONCURRENCY}) ===`);
  const voiceJobs: Array<{ ttsText: string; outPath: string; label: string }> = [
    { ttsText: scripts.opener.ttsText, outPath: join(voicesDir, 'bsides-opener-raw.mp3'), label: 'bsides-opener' },
    ...scripts.sweepers.map((sw) => ({
      ttsText: sw.ttsText,
      outPath: join(voicesDir, `${sw.id}-raw.mp3`),
      label: sw.id,
    })),
    ...scripts.bsidesOrder.map((n) => {
      const pad = String(n).padStart(2, '0');
      const sc = scriptByNum.get(n)!;
      return {
        ttsText: sc.ttsText,
        outPath: join(voicesDir, `bside-${pad}-raw.mp3`),
        label: `bside-${pad}`,
      };
    }),
  ];

  let vIdx = 0;
  await Promise.all(Array.from({ length: VOICE_CONCURRENCY }, async () => {
    while (vIdx < voiceJobs.length) {
      const job = voiceJobs[vIdx++]!;
      await generateVoice(client, scripts, job.ttsText, job.outPath, job.label);
    }
  }));

  console.log(`=== PHASE 2: Mastering Broadcast MP3s (-16 LUFS, 192k stereo, concurrency=${MIX_CONCURRENCY}) ===`);
  const openerMp3 = join(episodesDir, 'bsides-opener.mp3');
  const openerDur = await masterStandaloneVoice(join(voicesDir, 'bsides-opener-raw.mp3'), openerMp3);
  const openerStat = await stat(openerMp3);

  const sweepersOut: Array<{ id: string; title: string; file: string; durationSec: number; captionText: string }> = [];
  for (const sw of scripts.sweepers) {
    const swMp3 = join(episodesDir, `${sw.id}.mp3`);
    const dur = await masterStandaloneVoice(join(voicesDir, `${sw.id}-raw.mp3`), swMp3);
    sweepersOut.push({
      id: sw.id,
      title: sw.title,
      file: `episodes/${sw.id}.mp3`,
      durationSec: Number(dur.toFixed(2)),
      captionText: sw.captionText,
    });
  }

  type BsideEpisodeMeta = {
    bside: number;
    milestone: string | null;
    title: string;
    artist: string;
    xHandle: string | null;
    xStatusId: string | null;
    pr: number | null;
    theme: string;
    style: string;
    explicit: boolean;
    spokenStart: boolean;
    coverUrl: string;
    episodeFile: string;
    videoFile: string;
    introDurationSec: number;
    songDurationSec: number;
    overlapSec: number;
    totalDurationSec: number;
    mp3Bytes: number;
    mp4Bytes: number;
    captionText: string;
  };

  const episodesMeta: Array<BsideEpisodeMeta | null> = new Array(scripts.bsidesOrder.length).fill(null);
  let mixIdx = 0;
  await Promise.all(Array.from({ length: MIX_CONCURRENCY }, async () => {
    while (mixIdx < scripts.bsidesOrder.length) {
      const i = mixIdx++;
      const n = scripts.bsidesOrder[i]!;
      const pad = String(n).padStart(2, '0');
      const lore = loreByNum.get(n)!;
      const sc = scriptByNum.get(n)!;
      const rawVoice = join(voicesDir, `bside-${pad}-raw.mp3`);
      const origSong = join(RAW_SONGS_DIR, `bside-${pad}.mp3`);
      const outEp = join(episodesDir, `bside-${pad}.mp3`);
      const timing = await masterBsideEpisode(lore, rawVoice, origSong, outEp, workDir);
      const epStat = await stat(outEp);
      console.log(`[mix] OK B${pad} intro=${timing.introDurationSec}s overlap=${timing.overlapSec}s total=${timing.totalDurationSec}s`);
      episodesMeta[i] = {
        bside: n,
        milestone: sc.milestone,
        title: lore.title,
        artist: lore.artist,
        xHandle: lore.xHandle || null,
        xStatusId: lore.xStatusId || null,
        pr: lore.pr ?? null,
        theme: lore.theme,
        style: lore.style,
        explicit: lore.explicit,
        spokenStart: lore.spokenStart,
        coverUrl: lore.coverUrl,
        episodeFile: `episodes/bside-${pad}.mp3`,
        videoFile: `videos/bside-${pad}.mp4`,
        ...timing,
        mp3Bytes: epStat.size,
        mp4Bytes: 0,
        captionText: sc.captionText,
      };
    }
  }));

  const finalEpisodes = episodesMeta.filter((x): x is BsideEpisodeMeta => x !== null);

  if (!SKIP_MP4) {
    console.log(`=== PHASE 3: Rendering ${finalEpisodes.length} Downloadable 1280x720 MP4s (concurrency=${MP4_CONCURRENCY}) ===`);
    let mIdx = 0;
    await Promise.all(Array.from({ length: MP4_CONCURRENCY }, async () => {
      while (mIdx < finalEpisodes.length) {
        const ep = finalEpisodes[mIdx++]!;
        const pad = String(ep.bside).padStart(2, '0');
        const lore = loreByNum.get(ep.bside)!;
        const sc = scriptByNum.get(ep.bside)!;
        const outMp4 = join(videosDir, `bside-${pad}.mp4`);
        ep.mp4Bytes = await renderBsideMp4(
          lore,
          sc,
          join(OUT_DIR, ep.episodeFile),
          ep.introDurationSec,
          ep.totalDurationSec,
          outMp4,
          workDir,
          totalBsides,
        );
      }
    }));
  }

  const manifest = {
    version: 1,
    rotation: 'bsides' as const,
    rotationName: 'NIX/FM B-SIDES: Beyond the 33',
    builtAt: new Date().toISOString(),
    voiceName: scripts.voiceName,
    modelId: scripts.modelId,
    bsidesOrder: scripts.bsidesOrder,
    sweeperAfterBsides: scripts.sweeperAfterBsides,
    opener: {
      id: scripts.opener.id,
      title: scripts.opener.title,
      file: 'episodes/bsides-opener.mp3',
      durationSec: Number(openerDur.toFixed(2)),
      mp3Bytes: openerStat.size,
      captionText: scripts.opener.captionText,
    },
    sweepers: sweepersOut,
    tracks: finalEpisodes,
  };

  await writeFile(join(OUT_DIR, 'bsides-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`=== COMPLETE! bsides-manifest.json written to ${join(OUT_DIR, 'bsides-manifest.json')} (${finalEpisodes.length} B-Sides) ===`);
}

main().catch((err) => {
  console.error('BSIDES BUILD FAILED:', err);
  process.exit(1);
});
