// NIX/FM Instant "Clip That" Engine:
// Packages ANY entire aired/airing segment with Official Omarchy Radio bumper music on BOTH sides
// (intro bumper -> full segment -> outro bumper), mastered cleanly to -16 LUFS / -1.5 dBTP,
// disk-cached in /var/lib/nixfm/clips/, and served via a shareable dark cockpit player (/clip/:id)
// plus direct MP3 download (/clips/:id.mp3).

import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';

export interface ClipRecord {
  clipId: string;
  segmentId: string;
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  introBumperTitle: string;
  outroBumperTitle: string;
  introSec: number;
  segmentSec: number;
  outroSec: number;
  durationSec: number;
  createdAt: string;
  hosts: HostInfo[];
  lines: TranscriptLine[];
  mp3Path: string;
}

export interface ClipEngineConfig {
  stateDir: string;
  airingDir: string;
  queueDir: string;
  priorityDir: string;
  musicTracks: () => Array<{ title: string; artist: string; fullPath: string }>;
}

const MAX_CACHED_CLIPS = 150;
const BUMPER_SLICE_SEC = 8;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,100}$/;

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

export class ClipEngine {
  readonly clipsDir: string;
  private readonly tmpDir: string;
  private readonly cfg: ClipEngineConfig;
  private readonly inflight = new Map<string, Promise<ClipRecord>>();
  private readonly inflightMp4 = new Map<string, Promise<string>>();
  private fallbackCursor = 0;

  constructor(cfg: ClipEngineConfig) {
    this.cfg = cfg;
    this.clipsDir = join(cfg.stateDir, 'clips');
    this.tmpDir = join(cfg.stateDir, 'tmp');
  }

  async init(): Promise<void> {
    await mkdir(this.clipsDir, { recursive: true });
    await mkdir(this.tmpDir, { recursive: true });
  }

  sanitizeId(raw: string): string | null {
    const clean = String(raw || '').trim();
    return SAFE_ID_RE.test(clean) ? clean : null;
  }

  clipIdForSegment(segmentId: string): string {
    return `clip-${segmentId}`;
  }

  async getClip(clipIdRaw: string): Promise<ClipRecord | null> {
    const clipId = this.sanitizeId(clipIdRaw);
    if (!clipId) return null;
    try {
      const metaPath = join(this.clipsDir, `${clipId}.json`);
      const mp3Path = join(this.clipsDir, `${clipId}.mp3`);
      const [raw, mp3Stat] = await Promise.all([readFile(metaPath, 'utf8'), stat(mp3Path)]);
      if (mp3Stat.size < 2000) return null;
      const rec = JSON.parse(raw) as ClipRecord;
      rec.mp3Path = mp3Path;
      return rec;
    } catch {
      return null;
    }
  }

  private async findSegment(segmentId: string): Promise<{ meta: SegmentMeta; mp3Path: string; dir: string } | null> {
    const dirs = [this.cfg.airingDir, this.cfg.priorityDir, this.cfg.queueDir];
    for (const dir of dirs) {
      const jsonPath = join(dir, `${segmentId}.json`);
      const mp3Path = join(dir, `${segmentId}.mp3`);
      try {
        const [raw, mp3Stat] = await Promise.all([readFile(jsonPath, 'utf8'), stat(mp3Path)]);
        if (mp3Stat.size < 2000) continue;
        const meta = JSON.parse(raw) as SegmentMeta;
        return { meta, mp3Path, dir };
      } catch {}
    }
    return null;
  }

  private async findAdjacentBumpers(
    segMeta: SegmentMeta,
  ): Promise<{ intro?: { path: string; title: string }; outro?: { path: string; title: string } }> {
    const dirs = [this.cfg.airingDir, this.cfg.queueDir];
    const bumpers: Array<{ seq: number; id: string; path: string; title: string }> = [];
    for (const dir of dirs) {
      try {
        const files = (await readdir(dir)).filter((f) => f.endsWith('.json') && f.includes('-bumper-'));
        for (const f of files) {
          const stem = f.replace(/\.json$/, '');
          const mp3 = join(dir, `${stem}.mp3`);
          const st = await stat(mp3).catch(() => null);
          if (!st || st.size < 2000) continue;
          try {
            const m = JSON.parse(await readFile(join(dir, f), 'utf8')) as SegmentMeta;
            const seqNum = typeof m.seq === 'number' && m.seq > 0 ? m.seq : Number(/^(\d{6})-/.exec(stem)?.[1] || 0);
            bumpers.push({ seq: seqNum, id: stem, path: mp3, title: m.title || 'Omarchy Radio Bumper' });
          } catch {}
        }
      } catch {}
    }

    const targetSeq = typeof segMeta.seq === 'number' && segMeta.seq > 0 ? segMeta.seq : Number(/^(\d{6})-/.exec(segMeta.id)?.[1] || 0);
    if (targetSeq <= 0 || bumpers.length === 0) return {};

    // Look for the exact preceding bumper (seq - 1) and exact following bumper (seq + 1)
    const intro = bumpers.find((b) => b.seq === targetSeq - 1);
    const outro = bumpers.find((b) => b.seq === targetSeq + 1);
    return {
      intro: intro ? { path: intro.path, title: intro.title } : undefined,
      outro: outro ? { path: outro.path, title: outro.title } : undefined,
    };
  }

  private pickDistinctMusicTrack(avoidTitle?: string): { title: string; artist: string; fullPath: string } | null {
    const tracks = this.cfg.musicTracks();
    if (!tracks.length) return null;
    for (let i = 0; i < tracks.length; i++) {
      const idx = (this.fallbackCursor + i) % tracks.length;
      const t = tracks[idx]!;
      if (!avoidTitle || !avoidTitle.toLowerCase().includes(t.title.toLowerCase())) {
        this.fallbackCursor = (idx + 1) % tracks.length;
        return t;
      }
    }
    const t = tracks[this.fallbackCursor % tracks.length]!;
    this.fallbackCursor = (this.fallbackCursor + 1) % tracks.length;
    return t;
  }

  private async renderBumperWav(
    role: 'intro' | 'outro',
    existing: { path: string; title: string } | undefined,
    avoidTitle: string | undefined,
    outWav: string,
  ): Promise<{ durSec: number; title: string }> {
    const sec = BUMPER_SLICE_SEC;
    if (existing) {
      const total = await probeDuration(existing.path);
      const useSec = Math.min(sec, Math.max(3, total));
      const fadeIn = role === 'intro' ? 0.6 : 0.9;
      const fadeOut = role === 'intro' ? 1.4 : 2.0;
      const fadeOutStart = Math.max(0.5, useSec - fadeOut);
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y',
        '-i', existing.path,
        '-t', useSec.toFixed(2),
        '-af', `afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut},loudnorm=I=-16:TP=-1.5:LRA=11`,
        '-ar', '44100', '-ac', '2', outWav,
      ]);
      if (code === 0) {
        const durSec = await probeDuration(outWav);
        if (durSec > 0) return { durSec, title: existing.title };
      }
      console.warn(`[clip] adjacent ${role} bumper transcode fallback: ${stderr.slice(-150)}`);
    }

    const track = this.pickDistinctMusicTrack(avoidTitle);
    if (!track) throw new Error('No Omarchy bumper music tracks available');
    const total = await probeDuration(track.fullPath);
    const maxStart = Math.max(0, total - sec - 5);
    const startAt = maxStart > 22 ? 22 + Math.floor(Math.random() * Math.min(28, maxStart - 22)) : 0;
    const fadeIn = role === 'intro' ? 0.7 : 1.0;
    const fadeOut = role === 'intro' ? 1.5 : 2.2;
    const fadeOutStart = Math.max(0.5, sec - fadeOut);
    const { code, stderr } = await runCmd([
      'ffmpeg', '-y',
      '-ss', String(startAt),
      '-t', String(sec),
      '-i', track.fullPath,
      '-af', `afade=t=in:st=0:d=${fadeIn},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut},loudnorm=I=-16:TP=-1.5:LRA=11`,
      '-ar', '44100', '-ac', '2', outWav,
    ]);
    if (code !== 0) throw new Error(`ffmpeg bumper slice failed: ${stderr.slice(-200)}`);
    const durSec = await probeDuration(outWav);
    return { durSec, title: `${track.title} — ${track.artist}` };
  }

  async createOrGetClip(segmentIdRaw: string): Promise<ClipRecord> {
    const segmentId = this.sanitizeId(segmentIdRaw);
    if (!segmentId) throw new Error('Invalid segment ID');
    const clipId = this.clipIdForSegment(segmentId);

    const cached = await this.getClip(clipId);
    if (cached && !(cached.introSec > 0)) return cached;

    const existingPromise = this.inflight.get(clipId);
    if (existingPromise) return await existingPromise;

    const job = this.renderClipInternal(segmentId, clipId).finally(() => {
      this.inflight.delete(clipId);
    });
    this.inflight.set(clipId, job);
    return await job;
  }

  private async renderClipInternal(segmentId: string, clipId: string): Promise<ClipRecord> {
    await this.init();
    const found = await this.findSegment(segmentId);
    if (!found) {
      throw new Error('Segment audio is no longer in the live buffer (clips work on currently airing and recent segments)');
    }
    const { meta, mp3Path } = found;
    const adjacent = await this.findAdjacentBumpers(meta);

    const workDir = join(this.tmpDir, `${clipId}-${Date.now()}`);
    await mkdir(workDir, { recursive: true });
    try {
      const segWav = join(workDir, 'segment.wav');
      const outroWav = join(workDir, 'outro.wav');
      const gapWav = join(workDir, 'gap.wav');

      // Package full segment immediately from 0.00s + ending Official Omarchy Radio outro bumper only (no front intro bumper)!
      const [outroRes, segConv] = await Promise.all([
        this.renderBumperWav('outro', adjacent.outro, undefined, outroWav),
        runCmd(['ffmpeg', '-y', '-i', mp3Path, '-ar', '44100', '-ac', '2', segWav]),
        runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '0.25', gapWav]),
      ]);
      if (segConv.code !== 0) throw new Error(`segment decode failed: ${segConv.stderr.slice(-200)}`);
      const segDur = await probeDuration(segWav);
      if (segDur <= 0) throw new Error('segment audio unreadable');

      const listFile = join(workDir, 'concat.txt');
      await writeFile(
        listFile,
        `file '${segWav}'\nfile '${gapWav}'\nfile '${outroWav}'\n`,
      );

      const stagedMp3 = join(workDir, `${clipId}.mp3`);
      const finalMp3 = join(this.clipsDir, `${clipId}.mp3`);
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y',
        '-f', 'concat', '-safe', '0', '-i', listFile,
        '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
        '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
        stagedMp3,
      ]);
      if (code !== 0) throw new Error(`ffmpeg clip stitch failed: ${stderr.slice(-250)}`);

      const totalDur = await probeDuration(stagedMp3);
      if (totalDur <= 0) throw new Error('rendered clip audio unreadable');

      await rename(stagedMp3, finalMp3).catch(async (err: any) => {
        if (err?.code === 'EXDEV') {
          await copyFile(stagedMp3, finalMp3);
          await rm(stagedMp3, { force: true }).catch(() => {});
        } else {
          throw err;
        }
      });

      // No front intro bumper: segment starts cleanly at 0.00s so transcript cues need zero offset!
      const syncedLines: TranscriptLine[] = (meta.lines || []).map((l) => ({
        ...l,
        startSec: Number((l.startSec || 0).toFixed(2)),
        endSec: Number((l.endSec || 0).toFixed(2)),
      }));

      const rec: ClipRecord = {
        clipId,
        segmentId,
        title: meta.title || 'NIX/FM Studio Clip',
        subtitle: meta.subtitle || 'NIX/FM · radio.nixfred.com',
        sourceUrl: /^https?:\/\//i.test(meta.sourceUrl || '') ? meta.sourceUrl : 'https://radio.nixfred.com',
        sourceLabel: meta.sourceLabel || 'NIX/FM Studio',
        introBumperTitle: '',
        outroBumperTitle: outroRes.title,
        introSec: 0,
        segmentSec: Number(segDur.toFixed(1)),
        outroSec: Number(outroRes.durSec.toFixed(1)),
        durationSec: Number(totalDur.toFixed(1)),
        createdAt: new Date().toISOString(),
        hosts: meta.hosts || [],
        lines: syncedLines,
        mp3Path: finalMp3,
      };

      await writeFileAtomic(join(this.clipsDir, `${clipId}.json`), JSON.stringify(rec, null, 2));
      console.log(
        `[clip] built ${clipId} (${rec.durationSec}s = ${rec.segmentSec}s seg + ${rec.outroSec}s outro) — "${rec.title}"`,
      );
      await this.pruneOldClips().catch(() => {});
      return rec;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async getClipVideoPath(clipId: string): Promise<string | null> {
    if (!SAFE_ID_RE.test(clipId)) return null;
    const mp4Path = join(this.clipsDir, `${clipId}.mp4`);
    const st = await stat(mp4Path).catch(() => null);
    return st && st.size > 4096 ? mp4Path : null;
  }

  async createOrGetClipVideo(clipId: string): Promise<{ mp4Path: string; cached: boolean; clip: ClipRecord }> {
    const clip = await this.getClip(clipId);
    if (!clip) throw new Error(`Clip not found: ${clipId}`);
    const existing = await this.getClipVideoPath(clipId);
    if (existing) return { mp4Path: existing, cached: true, clip };
    let p = this.inflightMp4.get(clipId);
    if (!p) {
      p = this.buildClipVideo(clip).finally(() => this.inflightMp4.delete(clipId));
      this.inflightMp4.set(clipId, p);
    }
    const mp4Path = await p;
    return { mp4Path, cached: false, clip };
  }

  private async buildClipVideo(clip: ClipRecord): Promise<string> {
    const workDir = join(this.tmpDir, `mp4-${clip.clipId}-${Date.now()}`);
    await mkdir(workDir, { recursive: true });
    try {
      const assPath = join(workDir, 'audiogram.ass');
      await writeFile(assPath, buildAudiogramAss(clip));

      const stagedMp4 = join(workDir, `${clip.clipId}.mp4`);
      const finalMp4 = join(this.clipsDir, `${clip.clipId}.mp4`);
      const dur = Math.max(2, Number(clip.durationSec) || 10);
      const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

      // Dark-cyber NIX/FM studio card (1280x720, 15 fps) + live neon waveform + libass synced captions
      const filterComplex = [
        `color=c=#070b10:s=1280x720:r=15:d=${dur.toFixed(2)}[bg0]`,
        // Top neon mint accent bar + studio header/waveform/caption/footer boxes
        `[bg0]drawbox=x=0:y=0:w=1280:h=6:color=#00f5a0:t=fill,` +
          `drawbox=x=44:y=218:w=1192:h=174:color=#0c1520@0.95:t=fill,` +
          `drawbox=x=44:y=218:w=1192:h=174:color=#1e3144:t=2,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#0c1520@0.95:t=fill,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#1e3144:t=2,` +
          `drawbox=x=0:y=660:w=1280:h=60:color=#0b131d:t=fill,` +
          `drawbox=x=0:y=660:w=1280:h=2:color=#1e3144:t=fill[bg1]`,
        `[0:a]showwaves=s=1160x150:mode=cline:rate=15:scale=sqrt:draw=full:colors=0x00f5a0|0x55ffe0,format=rgba[wave]`,
        `[bg1][wave]overlay=x=60:y=230:shortest=1,ass='${assEsc}',format=yuv420p[vout]`,
      ].join(';');

      const { code, stderr } = await runCmd([
        'nice', '-n', '10',
        'ffmpeg', '-y',
        '-i', clip.mp3Path,
        '-filter_complex', filterComplex,
        '-map', '[vout]',
        '-map', '0:a',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '24',
        '-pix_fmt', 'yuv420p',
        '-r', '15',
        '-g', '30',
        '-threads', '2',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-ar', '44100',
        '-ac', '2',
        '-movflags', '+faststart',
        '-shortest',
        stagedMp4,
      ]);
      if (code !== 0) throw new Error(`ffmpeg audiogram MP4 failed: ${stderr.slice(-300)}`);

      await rename(stagedMp4, finalMp4).catch(async (err: any) => {
        if (err?.code === 'EXDEV') {
          await copyFile(stagedMp4, finalMp4);
          await rm(stagedMp4, { force: true }).catch(() => {});
        } else {
          throw err;
        }
      });
      const st = await stat(finalMp4).catch(() => null);
      console.log(
        `[clip] rendered X audiogram MP4 ${clip.clipId}.mp4 (${((st?.size || 0) / 1048576).toFixed(2)} MB, ${dur.toFixed(1)}s)`,
      );
      return finalMp4;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async pruneOldClips(): Promise<void> {
    const entries = (await readdir(this.clipsDir)).filter((f) => f.endsWith('.json'));
    if (entries.length <= MAX_CACHED_CLIPS) return;
    const withAge = await Promise.all(
      entries.map(async (f) => ({
        stem: f.replace(/\.json$/, ''),
        mtime: await stat(join(this.clipsDir, f)).then((s) => s.mtimeMs).catch(() => 0),
      })),
    );
    withAge.sort((a, b) => a.mtime - b.mtime);
    const excess = withAge.length - MAX_CACHED_CLIPS;
    for (let i = 0; i < excess; i++) {
      const stem = withAge[i]!.stem;
      await rm(join(this.clipsDir, `${stem}.json`), { force: true }).catch(() => {});
      await rm(join(this.clipsDir, `${stem}.mp3`), { force: true }).catch(() => {});
      await rm(join(this.clipsDir, `${stem}.mp4`), { force: true }).catch(() => {});
    }
  }
}

function fmtAssTime(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.min(99, Math.floor((rem - whole) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escAssText(s: string): string {
  return String(s || '')
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapAssLines(text: string, maxChars: number, maxLines: number): string {
  const words = escAssText(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  let truncated = false;
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if ((cur.length + 1 + w.length) <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      if (lines.length >= maxLines) {
        truncated = true;
        cur = '';
        break;
      }
      cur = w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1]!;
    lines[lines.length - 1] = (last.length > maxChars - 3 ? last.slice(0, Math.max(10, maxChars - 3)).trimEnd() : last) + '...';
  }
  return lines.join('\\N');
}

function chunkCaptionWords(text: string, maxWordsPerChunk = 18): string[] {
  const words = escAssText(text).split(' ').filter(Boolean);
  if (words.length <= maxWordsPerChunk) return [words.join(' ')];
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += maxWordsPerChunk) {
    chunks.push(words.slice(i, i + maxWordsPerChunk).join(' '));
  }
  return chunks;
}

function buildAudiogramAss(clip: ClipRecord): string {
  const endT = fmtAssTime(Math.max(2, Number(clip.durationSec) || 10));
  const xHandle = extractStoryXHandle(clip);
  let titleText = String(clip.title || 'NIX/FM Studio Clip').trim();
  if (xHandle) {
    const trailingRe = new RegExp(`\\s*\\(\\s*@${xHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)\\s*$`, 'i');
    titleText = titleText.replace(trailingRe, '').trim() || titleText;
  }
  const wrappedTitle = wrapAssLines(titleText, 54, 2);
  const handleLine = xHandle ? `(@${escAssText(xHandle)})` : escAssText(clip.subtitle || '24/7 Nix Universe Talk Radio').slice(0, 74);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1280',
    'PlayResY: 720',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: BrandL,DejaVu Sans Mono,24,&H00A0F500,&H00A0F500,&H00070B10,&H00000000,-1,0,0,0,100,100,1,0,1,0,0,7,48,48,26,1',
    'Style: BrandR,DejaVu Sans Mono,19,&H00CCC400,&H00CCC400,&H00070B10,&H00000000,-1,0,0,0,100,100,0.5,0,1,0,0,9,48,48,30,1',
    'Style: Title,DejaVu Sans,34,&H00FFFFFF,&H00FFFFFF,&H00070B10,&H00000000,-1,0,0,0,100,100,0,0,1,1,0,7,48,48,74,1',
    'Style: Handle,DejaVu Sans Mono,22,&H00CCC400,&H00CCC400,&H00070B10,&H00000000,-1,0,0,0,100,100,0.5,0,1,0,0,7,48,48,166,1',
    'Style: Speaker,DejaVu Sans Mono,22,&H00A0F500,&H00A0F500,&H00070B10,&H00000000,-1,0,0,0,100,100,1,0,1,0,0,7,72,72,434,1',
    'Style: Caption,DejaVu Sans,30,&H00F7F0E6,&H00F7F0E6,&H00070B10,&H00000000,0,0,0,0,100,100,0,0,1,1,0,7,72,72,474,1',
    'Style: Footer,DejaVu Sans Mono,19,&H00B8A48A,&H00B8A48A,&H00070B10,&H00000000,-1,0,0,0,100,100,0.5,0,1,0,0,2,48,48,18,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,0:00:00.00,${endT},BrandL,,0,0,0,,NIX/FM  {\\c&H00B8A48A&\\fs18\\b0}LIVE AI TALK RADIO`,
    `Dialogue: 0,0:00:00.00,${endT},BrandR,,0,0,0,,{\\c&H004DB8FF&}ON AIR CLIP  {\\c&H00B8A48A&}|  {\\c&H00A0F500&}by @nixfred`,
    `Dialogue: 0,0:00:00.00,${endT},Title,,0,0,0,,${wrappedTitle}`,
    `Dialogue: 0,0:00:00.00,${endT},Handle,,0,0,0,,${handleLine}`,
    `Dialogue: 0,0:00:00.00,${endT},Footer,,0,0,0,,Listen live and ask Larry your own question at {\\c&H00A0F500&}radio.nixfred.com`,
  ];

  const hostMap = new Map<string, string>();
  for (const h of Array.isArray(clip.hosts) ? clip.hosts : []) {
    if (h && typeof h === 'object' && 'name' in h) {
      const k = (h as any).slot || (h as any).id;
      if (k) hostMap.set(String(k).toLowerCase(), String((h as any).name));
    }
  }

  const events: string[] = [];
  const lines = Array.isArray(clip.lines) ? clip.lines : [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]!;
    const start = Math.max(0, Number(ln.startSec) || 0);
    const nextStart = i + 1 < lines.length ? Math.max(start + 0.4, Number(lines[i + 1]!.startSec) || 0) : Math.max(start + 0.5, Number(clip.segmentSec) || start + 3);
    const end = Math.max(start + 0.4, Number(ln.endSec) || nextStart);
    const rawSpk = String(ln.speaker || 'NIX/FM').trim();
    const resolvedSpk = hostMap.get(rawSpk.toLowerCase()) || rawSpk;
    const spk = escAssText(resolvedSpk).toUpperCase();
    const isLarry = spk.includes('LARRY');
    const spkColor = isLarry ? '{\\c&H00A0F500&}' : '{\\c&H004DB8FF&}';

    const chunks = chunkCaptionWords(ln.text || '', 20);
    const totalWords = chunks.reduce((acc, c) => acc + c.split(' ').length, 0) || 1;
    let cursor = start;
    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const ch = chunks[cIdx]!;
      const frac = ch.split(' ').length / totalWords;
      const cEnd = cIdx === chunks.length - 1 ? end : Math.min(end, cursor + Math.max(0.5, (end - start) * frac));
      const t0 = fmtAssTime(cursor);
      const t1 = fmtAssTime(cEnd);
      const wrapped = wrapAssLines(ch, 58, 3);
      events.push(`Dialogue: 1,${t0},${t1},Speaker,,0,0,0,,${spkColor}${spk}`);
      events.push(`Dialogue: 1,${t0},${t1},Caption,,0,0,0,,${wrapped}`);
      cursor = cEnd;
    }
  }

  // Outro bumper caption card
  const outroStart = Math.max(0, Number(clip.segmentSec) || 0);
  if ((Number(clip.durationSec) || 0) > outroStart + 0.5) {
    const t0 = fmtAssTime(outroStart);
    const outroName = escAssText(clip.outroBumperTitle || 'Official Omarchy Radio');
    events.push(`Dialogue: 1,${t0},${endT},Speaker,,0,0,0,,{\\c&H004DB8FF&}OFFICIAL OMARCHY RADIO OUTRO`);
    events.push(`Dialogue: 1,${t0},${endT},Caption,,0,0,0,,${wrapAssLines(`${outroName} | Listen live 24/7 at radio.nixfred.com`, 58, 2)}`);
  }

  return [...header, ...events, ''].join('\n');
}

function escHtml(s: string): string {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function extractStoryXHandle(clip: Pick<ClipRecord, 'sourceUrl' | 'title' | 'subtitle'>): string | null {
  const skip = new Set(['nixfred', 'bot', 'i', 'intent', 'share', 'home', 'explore', 'search', 'hashtag']);
  const src = String(clip.sourceUrl || '').trim();
  const urlMatch = src.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,25})(?:\/status\/\d+|\/?$)/i);
  if (urlMatch?.[1] && !skip.has(urlMatch[1].toLowerCase())) {
    return urlMatch[1];
  }
  for (const field of [clip.title || '', clip.subtitle || '']) {
    const matches = String(field).matchAll(/@([A-Za-z0-9_]{2,25})\b/g);
    for (const m of matches) {
      if (m[1] && !skip.has(m[1].toLowerCase())) {
        return m[1];
      }
    }
  }
  return null;
}

export function buildClipXShare(
  clip: Pick<ClipRecord, 'title' | 'subtitle' | 'sourceUrl'>,
  shareUrl: string,
): { xHandle: string | null; xShareText: string; xShareUrl: string } {
  const xHandle = extractStoryXHandle(clip);
  let cleanTitle = String(clip.title || 'NIX/FM Studio Clip').trim();
  if (xHandle) {
    // Avoid duplicating a trailing "(@handle)" when we put "(@handle)" on its own line directly underneath
    const trailingRe = new RegExp(`\\s*\\(\\s*@${xHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)\\s*$`, 'i');
    cleanTitle = cleanTitle.replace(trailingRe, '').trim() || cleanTitle;
  }
  const titleBlock = xHandle ? `${cleanTitle}\n(@${xHandle})` : cleanTitle;
  const xShareText = [
    "Listen to Larry's take on Nix/FM:",
    '',
    titleBlock,
    '',
    `${shareUrl}`,
    'by @nixfred',
    '',
    'Listen live and ask Larry your own question at radio.nixfred.com!',
  ].join('\n');
  const xShareUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(xShareText)}`;
  return { xHandle, xShareText, xShareUrl };
}

export function renderClipPageHtml(clip: ClipRecord, publicOrigin: string): string {
  const shareUrl = `${publicOrigin.replace(/\/+$/, '')}/clip/${encodeURIComponent(clip.clipId)}`;
  const mp3Url = `/clips/${encodeURIComponent(clip.clipId)}.mp3`;
  const safeSlug = clip.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 56) || clip.clipId;
  const { xShareUrl: xShareHref } = buildClipXShare(clip, shareUrl);
  const desc = `${clip.subtitle} (${Math.round(clip.durationSec)}s full segment with Official Omarchy Radio outro bumper on NIX/FM).`;
  const linesJson = JSON.stringify(clip.lines || []).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(clip.title)} — NIX/FM Clip</title>
<meta name="description" content="${escHtml(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="NIX/FM">
<meta property="og:title" content="${escHtml(clip.title)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:url" content="${escHtml(shareUrl)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escHtml(clip.title)} — NIX/FM">
<meta name="twitter:description" content="${escHtml(desc)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
  :root {
    --bg: #070b10; --panel: #0e1620; --panel2: #121d2a; --border: #1e3144;
    --text: #e6f0f7; --muted: #8aa4b8; --mint: #00f5a0; --teal: #00c4cc; --amber: #ffb84d;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%; overflow: hidden;
    background: radial-gradient(circle at 18% 12%, #0e202e 0%, var(--bg) 56%);
    color: var(--text); font-family: 'Space Grotesk', system-ui, -apple-system, sans-serif;
  }
  .shell {
    height: 100vh; max-width: 1120px; margin: 0 auto; padding: 14px 16px;
    display: grid; grid-template-rows: auto auto auto 1fr; gap: 10px;
  }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px;
  }
  .brand { display: flex; align-items: center; gap: 10px; text-decoration: none; color: var(--text); }
  .logo {
    font-family: 'JetBrains Mono', monospace; font-weight: 800; font-size: 14px;
    color: #04120e; background: linear-gradient(90deg, var(--teal), var(--mint));
    padding: 4px 9px; border-radius: 6px;
  }
  .live-link {
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px; font-weight: 700;
    color: #04120e; background: var(--mint); padding: 6px 12px; border-radius: 7px; text-decoration: none;
    white-space: nowrap;
  }
  .live-strip {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: linear-gradient(90deg, rgba(0, 245, 160, 0.12), rgba(0, 196, 204, 0.08));
    border: 1px solid rgba(0, 245, 160, 0.38); border-radius: 9px; padding: 8px 13px;
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px;
  }
  .live-strip-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .live-dot {
    width: 8px; height: 8px; border-radius: 50%; background: #ff4d6d;
    box-shadow: 0 0 10px #ff4d6d; flex-shrink: 0; animation: pulseDot 1.6s ease-in-out infinite;
  }
  @keyframes pulseDot { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
  .live-now-title { color: var(--text); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .live-now-tag { color: var(--mint); font-weight: 800; flex-shrink: 0; }
  .player-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .clip-title { font-size: 18px; font-weight: 700; line-height: 1.25; }
  .clip-sub { font-size: 12px; color: var(--muted); font-family: 'JetBrains Mono', monospace; }
  .bumpers {
    display: flex; flex-wrap: wrap; gap: 8px; font-family: 'JetBrains Mono', monospace; font-size: 11px; color: #b9d4e5;
  }
  .b-pill {
    background: var(--panel2); border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px;
  }
  .b-pill strong { color: var(--teal); }
  audio { width: 100%; height: 40px; border-radius: 8px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .btn {
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px; font-weight: 700;
    padding: 7px 12px; border-radius: 7px; border: 1px solid var(--border);
    background: var(--panel2); color: var(--text); cursor: pointer; text-decoration: none;
  }
  .btn:hover { border-color: var(--mint); color: var(--mint); }
  .btn.primary { background: linear-gradient(90deg, var(--teal), var(--mint)); color: #04120e; border: none; }
  .btn.primary:hover { filter: brightness(1.08); color: #04120e; }
  .copied { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--mint); }

  .t-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px;
    display: flex; flex-direction: column; gap: 8px; min-height: 0;
  }
  .t-hdr {
    display: flex; justify-content: space-between; font-family: 'JetBrains Mono', monospace;
    font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.6px;
  }
  .t-list {
    overflow-y: auto; flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding-right: 4px;
  }
  .t-line {
    padding: 7px 10px; border-radius: 8px; background: rgba(18, 29, 42, 0.72);
    border: 1px solid transparent; font-size: 13px; line-height: 1.45; cursor: pointer;
  }
  .t-line.active { background: rgba(0, 245, 160, 0.11); border-color: rgba(0, 245, 160, 0.45); }
  .t-spk { font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700; color: var(--mint); margin-bottom: 2px; }
  .t-spk.host2 { color: var(--amber); }
</style>
</head>
<body>
<div class="shell">
  <header>
    <a class="brand" href="/">
      <span class="logo">NIX/FM</span>
      <span style="font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--muted);">FULL SEGMENT CLIP &middot; OMARCHY OUTRO BUMPER</span>
    </a>
    <a class="live-link" href="/">TUNE IN LIVE &rarr;</a>
  </header>

  <div class="live-strip">
    <div class="live-strip-left">
      <span class="live-dot"></span>
      <span class="live-now-tag">ON AIR NOW</span>
      <span id="liveNowTitle" class="live-now-title">24/7 Nix Universe Talk Radio &middot; radio.nixfred.com</span>
    </div>
    <a class="live-link" href="/">JOIN LIVE STREAM &rarr;</a>
  </div>

  <section class="player-card">
    <div>
      <div class="clip-title">${escHtml(clip.title)}</div>
      <div class="clip-sub">${escHtml(clip.subtitle)} &middot; ${clip.durationSec}s total (${clip.segmentSec}s segment + ${clip.outroSec}s outro bumper)</div>
    </div>
    <div class="bumpers">
      <span class="b-pill"><strong>OUTRO BUMPER:</strong> ${escHtml(clip.outroBumperTitle)}</span>
    </div>
    <audio id="clipAudio" controls preload="metadata" src="${mp3Url}"></audio>
    <div class="actions">
      <a class="btn primary" href="${xShareHref}" target="_blank" rel="noopener noreferrer">POST CLIP TO &#120143; &nearr;</a>
      <button type="button" class="btn" id="dlMp4Btn">DOWNLOAD X VIDEO (MP4) &darr;</button>
      <a class="btn" href="${mp3Url}?download=1" download="nixfm-${escHtml(safeSlug)}.mp3">DOWNLOAD MP3 &darr;</a>
      <button type="button" class="btn" id="copyBtn">COPY CLIP LINK</button>
      <a class="btn" href="${escHtml(clip.sourceUrl)}" target="_blank" rel="noopener noreferrer">STORY LINK &nearr;</a>
      <span id="copyMsg" class="copied"></span>
    </div>
  </section>

  <section class="t-card">
    <div class="t-hdr">
      <span>Synced Studio Transcript (click any line to jump)</span>
      <span>${clip.lines.length} turns</span>
    </div>
    <div id="tList" class="t-list"></div>
  </section>
</div>
<script>
const lines = ${linesJson};
const audio = document.getElementById('clipAudio');
const tList = document.getElementById('tList');
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
tList.innerHTML = lines.map((l, i) => \`
  <div class="t-line" id="cl-\${i}" data-start="\${l.startSec}">
    <div class="t-spk \${esc(l.speaker)}">\${esc(l.name)}</div>
    <div>\${esc(l.text)}</div>
  </div>
\`).join('');
tList.querySelectorAll('.t-line').forEach((el) => {
  el.addEventListener('click', () => {
    audio.currentTime = Number(el.getAttribute('data-start') || 0);
    audio.play().catch(() => {});
  });
});
let lastIdx = -1;
audio.addEventListener('timeupdate', () => {
  const t = audio.currentTime;
  lines.forEach((l, i) => {
    const el = document.getElementById('cl-' + i);
    if (!el) return;
    const act = t >= l.startSec && t <= l.endSec + 0.4;
    el.classList.toggle('active', act);
    if (act && i !== lastIdx) {
      lastIdx = i;
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
});
document.getElementById('copyBtn').addEventListener('click', async () => {
  const txt = ${JSON.stringify(shareUrl)};
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(txt);
      ok = true;
    }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }
  document.getElementById('copyMsg').textContent = ok ? 'Copied link to clipboard!' : txt;
  setTimeout(() => { document.getElementById('copyMsg').textContent = ''; }, 2500);
});
const dlMp4Btn = document.getElementById('dlMp4Btn');
if (dlMp4Btn) {
  dlMp4Btn.addEventListener('click', async () => {
    const orig = dlMp4Btn.textContent;
    dlMp4Btn.disabled = true;
    dlMp4Btn.textContent = 'RENDERING X VIDEO...';
    try {
      const r = await fetch('/api/clip-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipId: ${JSON.stringify(clip.clipId)} }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || 'MP4 render failed');
      const a = document.createElement('a');
      a.href = d.downloadUrl;
      a.download = 'nixfm-' + ${JSON.stringify(safeSlug)} + '-x-video.mp4';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      document.getElementById('copyMsg').textContent = 'X Video (.mp4) downloaded! Drag it straight into your X post.';
      dlMp4Btn.textContent = 'MP4 SAVED!';
      setTimeout(() => { dlMp4Btn.textContent = orig; }, 2200);
    } catch (e) {
      document.getElementById('copyMsg').textContent = e?.message || 'MP4 render failed';
      dlMp4Btn.textContent = orig;
    } finally {
      dlMp4Btn.disabled = false;
    }
  });
}
async function pollLiveBanner() {
  try {
    const r = await fetch('/api/now-playing', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    const el = document.getElementById('liveNowTitle');
    if (el && d?.nowPlaying?.title) {
      const listeners = Number(d.listeners || 0);
      const lSuffix = listeners > 0 ? \` (\${listeners} listening)\` : '';
      el.textContent = \`\${d.nowPlaying.title}\${lSuffix}\`;
    }
  } catch {}
}
pollLiveBanner();
setInterval(pollLiveBanner, 15000);
</script>
</body>
</html>`;
}
