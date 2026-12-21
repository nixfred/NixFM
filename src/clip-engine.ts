// NIX/FM Instant "Clip That" Engine:
// Packages ANY entire aired/airing segment with Official Omarchy Radio bumper music on BOTH sides
// (intro bumper -> full segment -> outro bumper), mastered cleanly to -16 LUFS / -1.5 dBTP,
// disk-cached in /var/lib/nixfm/clips/, and served via a shareable dark cockpit player (/clip/:id)
// plus direct MP3 download (/clips/:id.mp3).

import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { publicOrigin as stationOrigin, stationLink } from './station-links.ts';
import { isPolar } from './polar-log.ts';
import { polarPhotoUrl } from './polar-photos.ts';
import { lookupGitHubOwnerXHandle } from './dev-bait.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import { isSafePublicHttpUrl, parseGitHubRepoUrl } from './source-art.ts';

export interface ClipRecord {
  clipId: string;
  segmentId: string;
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  xHandle?: string | null;
  introBumperTitle: string;
  outroBumperTitle: string;
  introSec: number;
  segmentSec: number;
  outroSec: number;
  durationSec: number;
  createdAt: string;
  artUrl?: string;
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

const MAX_CACHED_CLIPS = 120;
const MAX_UNPINNED_MP4_BYTES = 500 * 1024 * 1024; // 500 MB cap for unbookmarked .mp4 video caches (re-render on demand!)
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

export interface BookmarkEntry {
  clipId: string;
  segmentId: string;
  savedAt: string;
}

export interface BookmarkView extends BookmarkEntry {
  title: string;
  subtitle: string;
  sourceUrl: string;
  durationSec: number;
  segmentSec: number;
  outroSec: number;
  outroBumperTitle: string;
  artUrl: string;
  hosts: HostInfo[];
  lines: TranscriptLine[];
  hasMp4: boolean;
  xHandle: string | null;
  xStatusId: string | null;
  xShareText: string;
  xShareUrl: string;
  xReplyUrl: string | null;
  shareUrl: string;
  mp3Url: string;
  mp4Url: string;
}

export class ClipEngine {
  readonly clipsDir: string;
  private readonly bookmarksFile: string;
  private readonly tmpDir: string;
  private readonly cfg: ClipEngineConfig;
  private readonly inflight = new Map<string, Promise<ClipRecord>>();
  private readonly inflightMp4 = new Map<string, Promise<string>>();
  private fallbackCursor = 0;

  constructor(cfg: ClipEngineConfig) {
    this.cfg = cfg;
    this.clipsDir = join(cfg.stateDir, 'clips');
    this.bookmarksFile = join(cfg.stateDir, 'bookmarks.json');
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
      if (isPolar(rec.segmentId)) rec.artUrl = await polarPhotoUrl(join(this.cfg.stateDir, 'art'), rec.segmentId);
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
    const workDir = join(this.tmpDir, `${clipId}-${Date.now()}`);
    await mkdir(workDir, { recursive: true });
    try {
      const stagedMp3 = join(workDir, `${clipId}.mp3`);
      const finalMp3 = join(this.clipsDir, `${clipId}.mp3`);
      let segDur: number;
      let outroRes: {title:string; durSec:number};
      if (isPolar(segmentId)) {
        // Line Nine has its own scored ending. Preserve its exact master and
        // sample timing, even if the station music library is offline.
        await copyFile(mp3Path,stagedMp3);
        segDur = await probeDuration(stagedMp3);
        outroRes = {title:'',durSec:0};
      } else {
        const adjacent = await this.findAdjacentBumpers(meta);
        const segWav = join(workDir, 'segment.wav');
        const outroWav = join(workDir, 'outro.wav');
        const gapWav = join(workDir, 'gap.wav');

        // Package full segment immediately from 0.00s + ending Official Omarchy Radio outro bumper only (no front intro bumper)!
        const [bumper, segConv] = await Promise.all([
          this.renderBumperWav('outro', adjacent.outro, undefined, outroWav),
          runCmd(['ffmpeg', '-y', '-i', mp3Path, '-ar', '44100', '-ac', '2', segWav]),
          runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '0.25', gapWav]),
        ]);
        if (segConv.code !== 0) throw new Error(`segment decode failed: ${segConv.stderr.slice(-200)}`);
        outroRes = bumper;
        segDur = await probeDuration(segWav);
        if (segDur <= 0) throw new Error('segment audio unreadable');

        const listFile = join(workDir, 'concat.txt');
        await writeFile(
          listFile,
          `file '${segWav}'\nfile '${gapWav}'\nfile '${outroWav}'\n`,
        );

        const { code, stderr } = await runCmd([
          'ffmpeg', '-y',
          '-f', 'concat', '-safe', '0', '-i', listFile,
          '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
          '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
          stagedMp3,
        ]);
        if (code !== 0) throw new Error(`ffmpeg clip stitch failed: ${stderr.slice(-250)}`);
      }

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

      const safeSourceUrl = /^https?:\/\//i.test(meta.sourceUrl || '') ? meta.sourceUrl : 'https://nixfm.com';
      let resolvedXHandle = extractStoryXHandle({
        sourceUrl: safeSourceUrl,
        sourceLabel: meta.sourceLabel || '',
        title: meta.title || '',
        subtitle: meta.subtitle || '',
      });
      if (!resolvedXHandle) {
        const gh = parseGitHubRepoUrl(safeSourceUrl);
        if (gh) {
          resolvedXHandle = await lookupGitHubOwnerXHandle(gh.owner).catch(() => null);
        }
      }

      const rec: ClipRecord = {
        clipId,
        segmentId,
        title: meta.title || 'NIX/FM Studio Clip',
        subtitle: meta.subtitle || 'NIX/FM · nixfm.com',
        sourceUrl: safeSourceUrl,
        sourceLabel: meta.sourceLabel || 'NIX/FM Studio',
        ...(resolvedXHandle ? { xHandle: resolvedXHandle } : {}),
        introBumperTitle: '',
        outroBumperTitle: outroRes.title,
        introSec: 0,
        segmentSec: Number(segDur.toFixed(1)),
        outroSec: Number(outroRes.durSec.toFixed(1)),
        durationSec: Number(totalDur.toFixed(1)),
        createdAt: new Date().toISOString(),
        ...(meta.artUrl ? { artUrl: meta.artUrl } : {}),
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

  async getClipVideoPath(clipId: string, suffix = ''): Promise<string | null> {
    if (!SAFE_ID_RE.test(clipId)) return null;
    const mp4Path = join(this.clipsDir, `${clipId}${suffix}.mp4`);
    const st = await stat(mp4Path).catch(() => null);
    return st && st.size > 4096 ? mp4Path : null;
  }

  async createOrGetClipVideo(
    clipId: string,
    teaserSec = 0,
  ): Promise<{ mp4Path: string; cached: boolean; clip: ClipRecord; isTeaser: boolean }> {
    const clip = await this.getClip(clipId);
    if (!clip) throw new Error(`Clip not found: ${clipId}`);
    const isTeaser = teaserSec >= 20 && clip.durationSec > teaserSec + 5;
    const suffix = isTeaser ? `-${Math.round(teaserSec)}s` : '';
    const cacheKey = `${clipId}${suffix}`;
    const existing = await this.getClipVideoPath(clipId, suffix);
    if (existing) return { mp4Path: existing, cached: true, clip, isTeaser };
    let p = this.inflightMp4.get(cacheKey);
    if (!p) {
      p = this.buildClipVideo(clip, isTeaser ? Math.round(teaserSec) : 0).finally(() => this.inflightMp4.delete(cacheKey));
      this.inflightMp4.set(cacheKey, p);
    }
    const mp4Path = await p;
    return { mp4Path, cached: false, clip, isTeaser };
  }

  private async buildClipVideo(clip: ClipRecord, teaserSec = 0): Promise<string> {
    const candidateArt = join(this.cfg.stateDir, 'art', `${clip.segmentId}.jpg`);
    const suffix = teaserSec > 0 ? `-${teaserSec}s` : '';
    const finalMp4 = join(this.clipsDir, `${clip.clipId}${suffix}.mp4`);
    const { bytes, durationSec } = await renderAudiogramMp4File({
      clip,
      artPath: candidateArt,
      outMp4Path: finalMp4,
      tmpDir: this.tmpDir,
      teaserSec,
      threads: 2,
      niceLevel: 10,
    });
    console.log(
      `[clip] rendered X audiogram MP4 ${clip.clipId}${suffix}.mp4 (${(bytes / 1048576).toFixed(2)} MB, ${durationSec.toFixed(1)}s)`,
    );
    void this.pruneOldClips().catch(() => {});
    return finalMp4;
  }

  async readRawBookmarks(): Promise<BookmarkEntry[]> {
    try {
      const raw = JSON.parse(await readFile(this.bookmarksFile, 'utf8'));
      if (!Array.isArray(raw)) return [];
      return raw.filter(
        (b): b is BookmarkEntry =>
          Boolean(b && typeof b === 'object' && typeof b.clipId === 'string' && SAFE_ID_RE.test(b.clipId)),
      );
    } catch {
      return [];
    }
  }

  private async saveRawBookmarks(entries: BookmarkEntry[]): Promise<void> {
    await writeFileAtomic(this.bookmarksFile, JSON.stringify(entries, null, 2));
  }

  async getBookmarkSummary(): Promise<{ count: number; segmentIds: string[]; clipIds: string[] }> {
    const raw = await this.readRawBookmarks();
    return {
      count: raw.length,
      segmentIds: raw.map((b) => b.segmentId).filter(Boolean),
      clipIds: raw.map((b) => b.clipId),
    };
  }

  async addBookmark(segmentId: string, publicOrigin: string): Promise<{ bookmark: BookmarkView; count: number; alreadySaved: boolean }> {
    const clip = await this.createOrGetClip(segmentId);
    const entries = await this.readRawBookmarks();
    const existing = entries.find((b) => b.clipId === clip.clipId || b.segmentId === clip.segmentId);
    let alreadySaved = false;
    let entry: BookmarkEntry;
    if (existing) {
      alreadySaved = true;
      entry = existing;
    } else {
      entry = {
        clipId: clip.clipId,
        segmentId: clip.segmentId,
        savedAt: new Date().toISOString(),
      };
      entries.unshift(entry);
      await this.saveRawBookmarks(entries);
    }
    const view = await this.hydrateBookmark(entry, clip, publicOrigin);
    return { bookmark: view, count: entries.length, alreadySaved };
  }

  async removeBookmark(clipId: string): Promise<{ removed: boolean; count: number }> {
    if (!SAFE_ID_RE.test(clipId)) return { removed: false, count: (await this.readRawBookmarks()).length };
    const entries = await this.readRawBookmarks();
    const next = entries.filter((b) => b.clipId !== clipId && b.segmentId !== clipId);
    const removed = next.length !== entries.length;
    if (removed) await this.saveRawBookmarks(next);
    return { removed, count: next.length };
  }

  private async hydrateBookmark(entry: BookmarkEntry, clip: ClipRecord, publicOrigin: string): Promise<BookmarkView> {
    const origin = publicOrigin.replace(/\/+$/, '');
    const shareUrl = `${origin}/clip/${encodeURIComponent(clip.clipId)}`;
    const { xHandle, xStatusId, xShareText, xShareUrl, xReplyUrl } = buildClipXShare(clip, shareUrl);
    const hasMp4 = Boolean(await this.getClipVideoPath(clip.clipId));
    return {
      clipId: clip.clipId,
      segmentId: clip.segmentId,
      savedAt: entry.savedAt,
      title: clip.title,
      subtitle: clip.subtitle,
      sourceUrl: stationLink(clip.sourceUrl),
      durationSec: clip.durationSec,
      segmentSec: clip.segmentSec,
      outroSec: clip.outroSec,
      outroBumperTitle: clip.outroBumperTitle,
      artUrl: clip.artUrl || '/v2/studio-hero-default.jpg',
      hosts: clip.hosts || [],
      lines: clip.lines || [],
      hasMp4,
      xHandle,
      xStatusId,
      xShareText,
      xShareUrl,
      xReplyUrl,
      shareUrl,
      mp3Url: `/clips/${encodeURIComponent(clip.clipId)}.mp3`,
      mp4Url: `/clips/${encodeURIComponent(clip.clipId)}.mp4`,
    };
  }

  async listBookmarks(publicOrigin: string): Promise<BookmarkView[]> {
    const entries = await this.readRawBookmarks();
    const views: BookmarkView[] = [];
    for (const entry of entries) {
      const clip = await this.getClip(entry.clipId);
      if (!clip) continue;
      views.push(await this.hydrateBookmark(entry, clip, publicOrigin));
    }
    return views;
  }

  private async pruneOldClips(): Promise<void> {
    const allFiles = await readdir(this.clipsDir);
    const pinned = new Set((await this.readRawBookmarks()).map((b) => b.clipId));

    // 1. Enforce strict byte cap on unbookmarked .mp4 caches (full & teaser) so disk never fills!
    // Keeps lightweight .json + .mp3 share links intact — clicking MP4 simply re-renders on demand.
    const unpinnedMp4s: Array<{ file: string; size: number; mtime: number }> = [];
    let unpinnedMp4Bytes = 0;
    for (const f of allFiles) {
      if (!f.endsWith('.mp4')) continue;
      const baseStem = f.replace(/(?:-\d{2}s)?\.mp4$/, '');
      if (pinned.has(baseStem)) continue;
      const st = await stat(join(this.clipsDir, f)).catch(() => null);
      if (!st) continue;
      unpinnedMp4Bytes += st.size;
      unpinnedMp4s.push({ file: f, size: st.size, mtime: st.mtimeMs });
    }
    if (unpinnedMp4Bytes > MAX_UNPINNED_MP4_BYTES) {
      unpinnedMp4s.sort((a, b) => a.mtime - b.mtime);
      for (const m of unpinnedMp4s) {
        if (unpinnedMp4Bytes <= MAX_UNPINNED_MP4_BYTES) break;
        await rm(join(this.clipsDir, m.file), { force: true }).catch(() => {});
        unpinnedMp4Bytes -= m.size;
      }
    }

    // 2. Cap total count of unbookmarked clip records (.json + .mp3 + any .mp4 / teaser)
    const entries = allFiles.filter((f) => f.endsWith('.json'));
    const candidates = entries
      .map((f) => f.replace(/\.json$/, ''))
      .filter((stem) => !pinned.has(stem));
    if (candidates.length <= MAX_CACHED_CLIPS) return;
    const withAge = await Promise.all(
      candidates.map(async (stem) => ({
        stem,
        mtime: await stat(join(this.clipsDir, `${stem}.json`)).then((s) => s.mtimeMs).catch(() => 0),
      })),
    );
    withAge.sort((a, b) => a.mtime - b.mtime);
    const excess = withAge.length - MAX_CACHED_CLIPS;
    for (let i = 0; i < excess; i++) {
      const stem = withAge[i]!.stem;
      await rm(join(this.clipsDir, `${stem}.json`), { force: true }).catch(() => {});
      await rm(join(this.clipsDir, `${stem}.mp3`), { force: true }).catch(() => {});
      await rm(join(this.clipsDir, `${stem}.mp4`), { force: true }).catch(() => {});
      await rm(join(this.clipsDir, `${stem}-60s.mp4`), { force: true }).catch(() => {});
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

export interface RenderAudiogramMp4Options {
  clip: ClipRecord;
  artPath?: string | null;
  outMp4Path: string;
  tmpDir: string;
  teaserSec?: number;
  threads?: number;
  niceLevel?: number;
}

export async function renderAudiogramMp4File(
  opts: RenderAudiogramMp4Options,
): Promise<{ mp4Path: string; bytes: number; durationSec: number }> {
  const { clip, artPath, outMp4Path, tmpDir } = opts;
  const teaserSec = Math.max(0, Math.round(opts.teaserSec || 0));
  const threads = Math.max(1, Math.min(8, Math.round(opts.threads || 2)));
  const niceLevel = Math.max(0, Math.min(19, Math.round(opts.niceLevel ?? 10)));
  const workDir = join(tmpDir, `mp4-${clip.clipId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  await mkdir(workDir, { recursive: true });
  await mkdir(dirname(outMp4Path), { recursive: true });
  try {
    const artExists = Boolean(artPath && (await stat(artPath).then((s) => s.size > 4096).catch(() => false)));
    const assPath = join(workDir, 'audiogram.ass');
    await writeFile(assPath, buildAudiogramAss(clip, artExists));

    const suffix = teaserSec > 0 ? `-${teaserSec}s` : '';
    const stagedMp4 = join(workDir, `${clip.clipId}${suffix}.mp4`);
    const rawDur = Math.max(2, Number(clip.durationSec) || (await probeDuration(clip.mp3Path)) || 10);
    const dur = teaserSec > 0 ? Math.min(rawDur, teaserSec) : rawDur;
    const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    const audioCutArgs = teaserSec > 0
      ? ['-t', dur.toFixed(2), '-af', `afade=t=out:st=${Math.max(1, dur - 2).toFixed(2)}:d=2`]
      : [];

    let ffmpegArgs: string[];
    if (artExists && artPath) {
      // Blurred atmospheric MOSS/FLUX backdrop + crisp framed cover art + live waveform + synced captions
      const filterComplex = [
        `[1:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,gblur=sigma=24,eq=brightness=-0.32:saturation=0.85[bg0]`,
        `[1:v]scale=420:236:force_original_aspect_ratio=increase,crop=420:236[thumb]`,
        `[bg0]drawbox=x=0:y=0:w=1280:h=6:color=#00f5a0:t=fill,` +
          `drawbox=x=44:y=218:w=748:h=174:color=#070b10@0.82:t=fill,` +
          `drawbox=x=44:y=218:w=748:h=174:color=#1e3144:t=2,` +
          `drawbox=x=812:y=154:w=424:h=240:color=#00f5a0@0.72:t=2,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#070b10@0.86:t=fill,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#1e3144:t=2,` +
          `drawbox=x=0:y=660:w=1280:h=60:color=#070b10@0.92:t=fill,` +
          `drawbox=x=0:y=660:w=1280:h=2:color=#1e3144:t=fill[bg1]`,
        `[bg1][thumb]overlay=x=814:y=156[bg2]`,
        `[0:a]showwaves=s=720x150:mode=cline:rate=15:scale=sqrt:draw=full:colors=0x00f5a0|0x55ffe0,format=rgba[wave]`,
        `[bg2][wave]overlay=x=58:y=230:eof_action=pass,ass='${assEsc}',format=yuv420p[vout]`,
      ].join(';');
      ffmpegArgs = [
        'nice', '-n', String(niceLevel),
        'ffmpeg', '-y',
        '-i', clip.mp3Path,
        '-loop', '1', '-r', '15', '-t', (dur + 0.35).toFixed(2), '-i', artPath,
        '-filter_complex', filterComplex,
        '-map', '[vout]',
        '-map', '0:a',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
        '-r', '15', '-g', '30', '-threads', String(threads),
        ...audioCutArgs,
        '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart', '-shortest',
        stagedMp4,
      ];
    } else {
      // Dark-cyber NIX/FM studio card (1280x720, 15 fps) + live neon waveform + libass synced captions
      const filterComplex = [
        `color=c=#070b10:s=1280x720:r=15:d=${(dur + 0.35).toFixed(2)}[bg0]`,
        `[bg0]drawbox=x=0:y=0:w=1280:h=6:color=#00f5a0:t=fill,` +
          `drawbox=x=44:y=218:w=1192:h=174:color=#0c1520@0.95:t=fill,` +
          `drawbox=x=44:y=218:w=1192:h=174:color=#1e3144:t=2,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#0c1520@0.95:t=fill,` +
          `drawbox=x=44:y=414:w=1192:h=228:color=#1e3144:t=2,` +
          `drawbox=x=0:y=660:w=1280:h=60:color=#0b131d:t=fill,` +
          `drawbox=x=0:y=660:w=1280:h=2:color=#1e3144:t=fill[bg1]`,
        `[0:a]showwaves=s=1160x150:mode=cline:rate=15:scale=sqrt:draw=full:colors=0x00f5a0|0x55ffe0,format=rgba[wave]`,
        `[bg1][wave]overlay=x=60:y=230:eof_action=pass,ass='${assEsc}',format=yuv420p[vout]`,
      ].join(';');
      ffmpegArgs = [
        'nice', '-n', String(niceLevel),
        'ffmpeg', '-y',
        '-i', clip.mp3Path,
        '-filter_complex', filterComplex,
        '-map', '[vout]',
        '-map', '0:a',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
        '-r', '15', '-g', '30', '-threads', String(threads),
        ...audioCutArgs,
        '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart', '-shortest',
        stagedMp4,
      ];
    }

    const { code, stderr } = await runCmd(ffmpegArgs);
    if (code !== 0) throw new Error(`ffmpeg audiogram MP4 failed: ${stderr.slice(-300)}`);

    // Atomic install across filesystems (e.g. /tmp -> NFS NAS): copy to hidden sibling .tmp then rename
    await rename(stagedMp4, outMp4Path).catch(async (err: any) => {
      if (err?.code === 'EXDEV') {
        const destTmp = `${outMp4Path}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
        try {
          await copyFile(stagedMp4, destTmp);
          await rename(destTmp, outMp4Path);
        } catch (copyErr) {
          await rm(destTmp, { force: true }).catch(() => {});
          throw copyErr;
        }
        await rm(stagedMp4, { force: true }).catch(() => {});
      } else {
        throw err;
      }
    });
    const st = await stat(outMp4Path).catch(() => null);
    return { mp4Path: outMp4Path, bytes: st?.size || 0, durationSec: dur };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function buildAudiogramAss(clip: ClipRecord, hasArt = false): string {
  const endT = fmtAssTime(Math.max(2, Number(clip.durationSec) || 10));
  const xHandle = extractStoryXHandle(clip);
  let titleText = String(clip.title || 'NIX/FM Studio Clip').trim();
  if (xHandle) {
    const trailingRe = new RegExp(`\\s*\\(\\s*@${xHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)\\s*$`, 'i');
    titleText = titleText.replace(trailingRe, '').trim() || titleText;
  }
  const wrappedTitle = wrapAssLines(titleText, hasArt ? 38 : 54, 2);
  const handleLine = xHandle
    ? `(@${escAssText(xHandle)})`
    : escAssText(clip.subtitle || '24/7 Nix Universe Talk Radio').slice(0, hasArt ? 48 : 74);
  const titleMarginR = hasArt ? 490 : 48;
  const titleFontSize = hasArt ? 32 : 34;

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
    `Style: Title,DejaVu Sans,${titleFontSize},&H00FFFFFF,&H00FFFFFF,&H00070B10,&H00000000,-1,0,0,0,100,100,0,0,1,1,0,7,48,${titleMarginR},72,1`,
    `Style: Handle,DejaVu Sans Mono,22,&H00CCC400,&H00CCC400,&H00070B10,&H00000000,-1,0,0,0,100,100,0.5,0,1,0,0,7,48,${titleMarginR},164,1`,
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
    `Dialogue: 0,0:00:00.00,${endT},Footer,,0,0,0,,Listen live and ask Larry your own question at {\\c&H00A0F500&}NixFM.com`,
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
    const explicitName = String((ln as { name?: string }).name || '').trim();
    const resolvedSpk = explicitName || hostMap.get(rawSpk.toLowerCase()) || rawSpk;
    const spk = escAssText(resolvedSpk).toUpperCase();
    const isLarry = spk.includes('LARRY');
    const spkColor = isLarry ? '{\\c&H00A0F500&}' : '{\\c&H004DB8FF&}';

    const chunks = chunkCaptionWords(ln.text || '', 14);
    const totalWords = chunks.reduce((acc, c) => acc + c.split(' ').length, 0) || 1;
    let cursor = start;
    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const ch = chunks[cIdx]!;
      const frac = ch.split(' ').length / totalWords;
      const cEnd = cIdx === chunks.length - 1 ? end : Math.min(end, cursor + Math.max(0.5, (end - start) * frac));
      const t0 = fmtAssTime(cursor);
      const t1 = fmtAssTime(cEnd);
      const wrapped = wrapAssLines(ch, 54, 3);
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
    events.push(`Dialogue: 1,${t0},${endT},Caption,,0,0,0,,${wrapAssLines(`${outroName} | Listen live 24/7 at NixFM.com`, 58, 2)}`);
  }

  return [...header, ...events, ''].join('\n');
}

function escHtml(s: string): string {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

const X_HOST_PATTERN = '(?:(?:www|mobile)\\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx)\\.com';

export function extractStoryXHandle(
  clip: Pick<ClipRecord, 'sourceUrl' | 'title' | 'subtitle'> & { xHandle?: string | null; sourceLabel?: string | null },
): string | null {
  const skip = new Set(['nixfred', 'bot', 'i', 'intent', 'share', 'home', 'explore', 'search', 'hashtag']);
  const explicit = String(clip.xHandle || '').trim().replace(/^@+/, '');
  if (/^[A-Za-z0-9_]{1,25}$/.test(explicit) && !skip.has(explicit.toLowerCase())) {
    return explicit;
  }
  const src = String(clip.sourceUrl || '').trim();
  const urlMatch = new RegExp(`^https?:\\/\\/${X_HOST_PATTERN}\\/([A-Za-z0-9_]{1,25})(?:\\/status(?:es)?\\/\\d+|\\/?(?:\\?.*)?$)`, 'i').exec(src);
  if (urlMatch?.[1] && !skip.has(urlMatch[1].toLowerCase())) {
    return urlMatch[1];
  }
  for (const field of [clip.title || '', clip.subtitle || '', clip.sourceLabel || '']) {
    const matches = String(field).matchAll(/(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9_]{2,25})\b/g);
    for (const m of matches) {
      if (m[1] && !skip.has(m[1].toLowerCase())) {
        return m[1];
      }
    }
  }
  return null;
}

export function extractStoryXStatusId(clip: Pick<ClipRecord, 'sourceUrl'> & { subtitle?: string }): string | null {
  const statusRe = new RegExp(`https?:\\/\\/${X_HOST_PATTERN}\\/(?:i\\/web|[A-Za-z0-9_]{1,25})\\/status(?:es)?\\/(\\d{8,24})`, 'i');
  for (const candidate of [String(clip.sourceUrl || '').trim(), String(clip.subtitle || '').trim()]) {
    if (!candidate) continue;
    const m = statusRe.exec(candidate);
    if (m?.[1]) return m[1];
  }
  return null;
}

function normalizePublicClipUrl(rawUrl?: string, clipId?: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (trimmed) {
    // Always guarantee a public HTTPS clip link even when triggered from LAN/localhost
    return stationLink(trimmed).replace(
      /^https?:\/\/(?:10\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|localhost)(?::\d+)?/i,
      stationOrigin,
    );
  }
  if (clipId) return `${stationOrigin}/clip/${encodeURIComponent(clipId)}`;
  return stationOrigin;
}

/** X counts every http(s) URL as 23 chars via t.co; measure true post length so titles never overflow 280 chars. */
function measureXLength(text: string): number {
  return text.replace(/https?:\/\/\S+/gi, 'x'.repeat(23)).length;
}

export function buildClipXShare(
  clip: Pick<ClipRecord, 'title' | 'subtitle' | 'sourceUrl'> & { clipId?: string; xHandle?: string | null; sourceLabel?: string | null },
  shareUrl?: string,
): { xHandle: string | null; xStatusId: string | null; xShareText: string; xShareUrl: string; xReplyUrl: string | null; xStandaloneUrl: string } {
  const xHandle = extractStoryXHandle(clip);
  const xStatusId = extractStoryXStatusId(clip);
  let cleanTitle = String(clip.title || 'NIX/FM Studio Clip').trim();
  if (xHandle) {
    // Avoid duplicating a trailing "(@handle)" when we put "(@handle)" on its own line directly underneath
    const trailingRe = new RegExp(`\\s*\\(\\s*@${xHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)\\s*$`, 'i');
    cleanTitle = cleanTitle.replace(trailingRe, '').trim() || cleanTitle;
  }
  const targetUrl = normalizePublicClipUrl(shareUrl, clip.clipId);
  const formatText = (titleStr: string) => {
    const titleBlock = xHandle ? `${titleStr}\n(@${xHandle})` : titleStr;
    return [
      "Listen to Larry's take on Nix/FM:",
      '',
      titleBlock,
      '',
      `Listen to this full segment & ask Larry live:\n${targetUrl}`,
    ].join('\n');
  };
  let xShareText = formatText(cleanTitle);
  if (measureXLength(xShareText) > 276) {
    const overflow = measureXLength(xShareText) - 273;
    const trimmed = cleanTitle.slice(0, Math.max(24, cleanTitle.length - overflow)).trimEnd() + '...';
    xShareText = formatText(trimmed);
  }
  const xStandaloneUrl = `https://x.com/intent/post?text=${encodeURIComponent(xShareText)}`;
  const xReplyUrl = xStatusId
    ? `https://x.com/intent/post?in_reply_to=${encodeURIComponent(xStatusId)}&text=${encodeURIComponent(xShareText)}`
    : null;
  // Global rule (Fred, 2026-12-03): when a story is about an X post, Share on X opens as a direct
  // reply in the comments of that X post (in_reply_to=<statusId>).
  const xShareUrl = xReplyUrl || xStandaloneUrl;
  return { xHandle, xStatusId, xShareText, xShareUrl, xReplyUrl, xStandaloneUrl };
}

export function linkifyXHandlesHtml(raw: string): string {
  return String(raw || '')
    .split(/(https?:\/\/[^\s"'<>]+)/gi)
    .map((part) => {
      if (/^https?:\/\//i.test(part)) {
        const cleanUrl = part.replace(/[.,!?;:)\]]+$/, '');
        const trail = part.slice(cleanUrl.length);
        return `<a class="x-url-link" href="${escHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${escHtml(cleanUrl.replace(/^https?:\/\/(?:www\.)?/i, '').slice(0, 48))}</a>${escHtml(trail)}`;
      }
      return escHtml(part).replace(
        /(^|[^a-zA-Z0-9_./])@([A-Za-z0-9_]{1,15})(?=$|[^a-zA-Z0-9_.])/g,
        (_m, pre: string, handle: string) =>
          `${pre}<a class="x-handle-pill" href="https://x.com/${encodeURIComponent(handle)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="View @${escHtml(handle)} on X"><span class="x-ico" aria-hidden="true">&#120143;</span>@${escHtml(handle)}</a>`,
      );
    })
    .join('');
}

export function renderClipPageHtml(clip: ClipRecord, publicOrigin: string): string {
  const origin = publicOrigin.replace(/\/+$/, '');
  const shareUrl = `${origin}/clip/${encodeURIComponent(clip.clipId)}`;
  const ogImageUrl = clip.artUrl
    ? (/^https?:\/\//i.test(clip.artUrl) ? clip.artUrl : `${origin}${clip.artUrl.startsWith('/') ? '' : '/'}${clip.artUrl}`)
    : `${origin}/v2/studio-hero-default.jpg`;
  const mp3Url = `/clips/${encodeURIComponent(clip.clipId)}.mp3`;
  const safeSlug = clip.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 56) || clip.clipId;
  const { xShareUrl: xShareHref, xStatusId, xHandle, xStandaloneUrl } = buildClipXShare(clip, shareUrl);
  const hasSafeSourceUrl = isSafePublicHttpUrl(String(clip.sourceUrl || '').trim());
  const xPrimaryLabel = xStatusId
    ? `&#8617; REPLY TO ${xHandle ? '@' + escHtml(xHandle) + ' ' : ''}POST ON &#120143; &nearr;`
    : 'POST CLIP TO &#120143; &nearr;';
  const desc = `${clip.subtitle} (${Math.round(clip.durationSec)}s full segment${clip.outroBumperTitle?' with Official Omarchy Radio outro bumper':''} on NIX/FM).`;
  const linesJson = JSON.stringify(clip.lines || []).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#070b10">
<title>${escHtml(clip.title)} — NIX/FM Clip</title>
<meta name="description" content="${escHtml(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="NIX/FM">
<meta property="og:title" content="${escHtml(clip.title)}">
<meta property="og:description" content="${escHtml(desc)}">
<link rel="canonical" href="${escHtml(shareUrl)}">
<meta property="og:url" content="${escHtml(shareUrl)}">
<meta property="og:image" content="${escHtml(ogImageUrl)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@nixfred">
<meta name="twitter:creator" content="${xHandle ? '@' + escHtml(xHandle) : '@nixfred'}">
<meta name="twitter:title" content="${escHtml(clip.title)} — NIX/FM">
<meta name="twitter:description" content="${escHtml(desc)}">
<meta name="twitter:image" content="${escHtml(ogImageUrl)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/favicon.svg">
<link rel="manifest" href="/manifest.json">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700;800&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #070b10; --panel: #0e1620; --panel2: #121d2a; --border: #1e3144;
    --text: #e6f0f7; --muted: #8aa4b8; --mint: #00f5a0; --teal: #00c4cc; --amber: #ffb84d;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%; height: 100dvh; width: 100%; overflow: hidden;
    background: radial-gradient(circle at 18% 12%, #0e202e 0%, var(--bg) 56%);
    color: var(--text); font-family: 'Space Grotesk', system-ui, -apple-system, sans-serif;
    -webkit-text-size-adjust: 100%;
  }
  .shell {
    height: 100vh; height: 100dvh; width: 100%; max-width: 1120px; margin: 0 auto;
    padding: max(12px, env(safe-area-inset-top)) max(14px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(14px, env(safe-area-inset-left));
    display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto auto minmax(0, 1fr); gap: 10px;
    overflow: hidden;
  }
  header, .live-strip, .player-card, .t-card { min-width: 0; max-width: 100%; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 9px 13px;
  }
  .brand { display: flex; align-items: center; gap: 9px; text-decoration: none; color: var(--text); min-width: 0; flex: 1; }
  .logo {
    font-family: 'JetBrains Mono', monospace; font-weight: 800; font-size: 13.5px;
    color: #04120e; background: linear-gradient(90deg, var(--teal), var(--mint));
    padding: 4px 9px; border-radius: 6px; flex-shrink: 0;
  }
  .brand-tag {
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px; color: var(--muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
  }
  .live-link {
    font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700;
    color: #04120e; background: var(--mint); padding: 6px 11px; border-radius: 7px; text-decoration: none;
    white-space: nowrap; flex-shrink: 0;
  }
  .live-strip {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: linear-gradient(90deg, rgba(0, 245, 160, 0.12), rgba(0, 196, 204, 0.08));
    border: 1px solid rgba(0, 245, 160, 0.38); border-radius: 9px; padding: 7px 12px;
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px; overflow: hidden;
  }
  .live-strip-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; overflow: hidden; }
  .live-dot {
    width: 8px; height: 8px; border-radius: 50%; background: #ff4d6d;
    box-shadow: 0 0 10px #ff4d6d; flex-shrink: 0; animation: pulseDot 1.6s ease-in-out infinite;
  }
  @keyframes pulseDot { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
  .live-now-title { color: var(--text); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1; }
  .live-now-tag { color: var(--mint); font-weight: 800; flex-shrink: 0; }
  .player-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 13px 15px;
    display: flex; flex-direction: column; gap: 9px; overflow: hidden;
  }
  .clip-head { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
  .clip-thumb {
    width: 116px; height: 66px; border-radius: 8px; object-fit: cover; flex-shrink: 0;
    border: 1px solid var(--border); background: #060b10;
  }
  .clip-meta { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
  .clip-title { font-size: 17.5px; font-weight: 700; line-height: 1.24; word-break: break-word; overflow-wrap: anywhere; }
  .clip-sub { font-size: 11.5px; color: var(--muted); font-family: 'JetBrains Mono', monospace; line-height: 1.38; word-break: break-word; overflow-wrap: anywhere; }
  .bumpers {
    display: flex; flex-wrap: wrap; gap: 6px; font-family: 'JetBrains Mono', monospace; font-size: 11px; color: #b9d4e5; min-width: 0;
  }
  .b-pill {
    background: var(--panel2); border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px;
    max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .b-pill strong { color: var(--teal); }
  audio { width: 100%; max-width: 100%; height: 40px; border-radius: 8px; display: block; }
  .actions { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; min-width: 0; }
  .btn {
    font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700;
    padding: 7px 11px; border-radius: 7px; border: 1px solid var(--border);
    background: var(--panel2); color: var(--text); cursor: pointer; text-decoration: none;
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    max-width: 100%; white-space: nowrap;
  }
  .btn:hover { border-color: var(--mint); color: var(--mint); }
  .btn.primary { background: linear-gradient(90deg, var(--teal), var(--mint)); color: #04120e; border: none; }
  .btn.primary:hover { filter: brightness(1.08); color: #04120e; }
  .copied { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--mint); word-break: break-word; }
  .x-handle-pill {
    display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; margin: 0 1px;
    border-radius: 999px; background: linear-gradient(135deg, rgba(0, 245, 160, 0.2), rgba(0, 196, 204, 0.26));
    border: 1px solid rgba(0, 245, 160, 0.65); color: #8dffdf !important;
    font-family: 'JetBrains Mono', monospace; font-size: 0.88em; font-weight: 800;
    text-decoration: none !important; line-height: 1.32; box-shadow: 0 0 10px rgba(0, 245, 160, 0.16);
    transition: transform .12s, background .12s, border-color .12s;
  }
  .x-handle-pill:hover {
    background: linear-gradient(135deg, #00f5a0, #18e0e6); color: #04120e !important;
    border-color: #ffffff; transform: translateY(-1px);
  }
  .x-handle-pill.hero {
    background: linear-gradient(135deg, rgba(255, 184, 77, 0.22), rgba(0, 245, 160, 0.22));
    border-color: rgba(255, 184, 77, 0.78); color: #ffe3a3 !important; padding: 3px 10px; font-size: 11.5px;
  }
  .x-handle-pill.hero:hover { background: linear-gradient(135deg, #ffb84d, #00f5a0); color: #04120e !important; }
  .x-url-link { color: #70e8ff; text-decoration: underline; text-underline-offset: 2px; }
  .feat-creator-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
  .feat-kicker { font-family: 'JetBrains Mono', monospace; font-size: 10px; font-weight: 800; color: var(--amber); letter-spacing: 0.6px; }

  .t-card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 11px 13px;
    display: flex; flex-direction: column; gap: 8px; min-height: 0; overflow: hidden;
  }
  .t-hdr {
    display: flex; justify-content: space-between; align-items: center; gap: 8px; font-family: 'JetBrains Mono', monospace;
    font-size: 10.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; flex-shrink: 0;
  }
  .t-list {
    overflow-y: auto; -webkit-overflow-scrolling: touch; flex: 1; min-height: 0; min-width: 0;
    display: flex; flex-direction: column; gap: 6px; padding-right: 4px;
    scrollbar-width: thin; scrollbar-color: #254055 transparent;
  }
  .t-list::-webkit-scrollbar { width: 6px; }
  .t-list::-webkit-scrollbar-track { background: transparent; }
  .t-list::-webkit-scrollbar-thumb { background: #254055; border-radius: 999px; }
  .t-line {
    padding: 8px 10px; border-radius: 8px; background: rgba(18, 29, 42, 0.72);
    border: 1px solid transparent; font-size: 13.5px; line-height: 1.46; cursor: pointer;
    word-break: break-word; overflow-wrap: anywhere;
  }
  .t-line.active { background: rgba(0, 245, 160, 0.11); border-color: rgba(0, 245, 160, 0.45); }
  .t-spk { font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700; color: var(--mint); margin-bottom: 2px; }
  .t-spk.host2 { color: var(--amber); }

  /* X / iOS In-App Browser Web Audio Engine (bypasses WKWebView AVPlayer 0.25s audio cutoff!) */
  .wa-player {
    display: flex; align-items: center; gap: 10px; padding: 6px 10px;
    border-radius: 999px; background: rgba(7, 13, 20, 0.92);
    border: 1px solid rgba(0, 245, 160, 0.42); min-height: 44px;
  }
  .wa-play-btn {
    width: 34px; height: 34px; border-radius: 50%; border: none; flex-shrink: 0;
    background: linear-gradient(135deg, var(--mint), #00c4cc); color: #04120e;
    font-size: 14px; font-weight: 900; cursor: pointer; display: inline-flex;
    align-items: center; justify-content: center; box-shadow: 0 0 12px rgba(0, 245, 160, 0.35);
    -webkit-tap-highlight-color: transparent;
  }
  .wa-play-btn:disabled { opacity: 0.55; cursor: wait; }
  .wa-mid { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 0; }
  .wa-seek {
    width: 100%; height: 6px; accent-color: var(--mint); cursor: pointer; margin: 0;
  }
  .wa-meta {
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
    font-family: 'JetBrains Mono', monospace; font-size: 10px; color: var(--muted);
  }
  .wa-status { color: var(--mint); font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .inapp-tip {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 4px 9px; border-radius: 7px; background: rgba(255, 184, 77, 0.09);
    border: 1px solid rgba(255, 184, 77, 0.32); color: #ffd996;
    font-family: 'JetBrains Mono', monospace; font-size: 10px; line-height: 1.3;
  }

  /* Mobile Portrait (iPhone SE 375px -> iPhone 16 Pro Max 430px -> tablets) */
  @media (max-width: 720px) {
    .shell {
      padding: max(8px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left));
      gap: 7px;
    }
    header { padding: 7px 10px; gap: 8px; border-radius: 9px; }
    .brand-tag { display: none; }
    .live-link { font-size: 10.5px; padding: 6px 9px; }
    .live-strip { padding: 6px 10px; gap: 8px; font-size: 10.5px; }
    .live-strip .live-link { display: none; }
    .player-card { padding: 10px 11px; gap: 7px; border-radius: 9px; }
    .clip-thumb { width: 76px; height: 48px; border-radius: 6px; }
    .clip-title { font-size: 15px; line-height: 1.22; }
    .clip-sub { font-size: 10.5px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .bumpers { font-size: 10px; }
    .b-pill { padding: 2px 8px; }
    audio { height: 36px; }
    .actions { gap: 5px; }
    .btn { padding: 8px 9px; font-size: 10px; min-height: 36px; flex: 1 1 auto; }
    .btn.primary { flex: 1 1 100%; font-size: 11px; }
    .t-card { padding: 9px 10px; gap: 6px; border-radius: 9px; }
    .t-hdr { font-size: 10px; }
    .t-line { padding: 8px 9px; font-size: 13px; }
  }

  /* Phone Landscape (e.g. iPhone 844x390): side-by-side split so transcript NEVER collapses to 0px! */
  @media (max-height: 500px) and (min-width: 520px) {
    .shell {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: 8px;
      padding: max(6px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(6px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    }
    header { grid-column: 1 / -1; padding: 6px 10px; }
    .live-strip { display: none; }
    .player-card { min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 9px 11px; gap: 6px; }
    .clip-thumb { width: 64px; height: 40px; }
    .clip-title { font-size: 14px; }
    .clip-sub { font-size: 10px; }
    .bumpers { display: none; }
    .t-card { min-height: 0; padding: 8px 10px; }
  }
</style>
</head>
<body>
<div class="shell">
  <header>
    <a class="brand" href="/">
      <img src="/v2/brand/nixfred-favicon.svg" alt="NixNet" width="30" height="30" style="display:block;border-radius:6px;flex-shrink:0">
      <span class="logo">NIX/FM</span>
      <span class="brand-tag">FULL SEGMENT CLIP &middot; OMARCHY OUTRO BUMPER</span>
    </a>
    <a class="live-link" href="/">TUNE IN LIVE &rarr;</a>
  </header>

  <div class="live-strip">
    <div class="live-strip-left">
      <span class="live-dot"></span>
      <span class="live-now-tag">ON AIR NOW</span>
      <span id="liveNowTitle" class="live-now-title">24/7 Nix Universe Talk Radio &middot; nixfm.com</span>
    </div>
    <a class="live-link" href="/">JOIN LIVE STREAM &rarr;</a>
  </div>

  <section class="player-card">
    <div class="clip-head">
      <img class="clip-thumb" src="${escHtml(clip.artUrl || '/v2/studio-hero-default.jpg')}" alt="${escHtml(clip.title)}" onerror="this.style.display='none'">
      <div class="clip-meta">
        <div class="clip-title">${linkifyXHandlesHtml(clip.title)}</div>
        ${xHandle ? `<div class="feat-creator-row"><span class="feat-kicker">FEATURING</span><a class="x-handle-pill hero" href="https://x.com/${encodeURIComponent(xHandle)}" target="_blank" rel="noopener noreferrer">&#120143; @${escHtml(xHandle)} &nearr;</a></div>` : ''}
        <div class="clip-sub">${linkifyXHandlesHtml(clip.subtitle)} &middot; ${Math.round(clip.durationSec)}s total (${Math.round(clip.segmentSec)}s segment + ${Math.round(clip.outroSec)}s outro)</div>
      </div>
    </div>
    ${clip.outroBumperTitle ? `<div class="bumpers"><span class="b-pill"><strong>OUTRO:</strong> ${linkifyXHandlesHtml(clip.outroBumperTitle)}</span></div>` : ''}
    <audio id="clipAudio" controls playsinline webkit-playsinline preload="none" src="${mp3Url}"></audio>
    <div id="waPlayer" class="wa-player" style="display:none">
      <button type="button" id="waPlayBtn" class="wa-play-btn" aria-label="Play or pause clip">&#9654;</button>
      <div class="wa-mid">
        <input type="range" id="waSeek" class="wa-seek" min="0" max="${Math.max(1, Math.round(clip.durationSec * 10) / 10)}" step="0.1" value="0" aria-label="Seek clip playback">
        <div class="wa-meta">
          <span id="waTime">0:00 / ${Math.floor(clip.durationSec / 60)}:${String(Math.floor(clip.durationSec % 60)).padStart(2, '0')}</span>
          <span id="waStatus" class="wa-status">X BROWSER AUDIO READY</span>
        </div>
      </div>
    </div>
    <div id="inAppTip" class="inapp-tip" style="display:none">
      <span>X in-app browser mode &middot; For lock-screen play, tap <strong>&middot;&middot;&middot; &rarr; Open in Safari</strong></span>
    </div>
    <div class="actions">
      <a class="btn primary" href="${escHtml(xShareHref)}" target="_blank" rel="noopener noreferrer">${xPrimaryLabel}</a>
      ${xStatusId ? `<a class="btn" href="${escHtml(xStandaloneUrl)}" target="_blank" rel="noopener noreferrer" title="Open as a standalone X post instead of a reply">NEW POST &#120143;</a>` : ''}
      <button type="button" class="btn" id="nativeShareBtn" style="display:none">SHARE &nearr;</button>
      <button type="button" class="btn" id="dlMp4Btn">MP4 VIDEO &darr;</button>
      <button type="button" class="btn" id="copyBtn">COPY LINK</button>
      ${hasSafeSourceUrl ? `<a class="btn" href="${escHtml(clip.sourceUrl)}" target="_blank" rel="noopener noreferrer">SOURCE &nearr;</a>` : ''}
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
const mp3Src = ${JSON.stringify(mp3Url)};
const expectedDurationSec = ${JSON.stringify(Math.max(1, Number(clip.durationSec) || 1))};
const audio = document.getElementById('clipAudio');
const waPlayer = document.getElementById('waPlayer');
const waPlayBtn = document.getElementById('waPlayBtn');
const waSeek = document.getElementById('waSeek');
const waTime = document.getElementById('waTime');
const waStatus = document.getElementById('waStatus');
const inAppTip = document.getElementById('inAppTip');
const tList = document.getElementById('tList');
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtClipTime = (sec) => {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
};
const linkifyX = (raw) => String(raw || '').split(/(https?:\\/\\/[^\\s"'<>]+)/gi).map((part) => {
  if (/^https?:\\/\\//i.test(part)) {
    const u = part.replace(/[.,!?;:)\\]]+$/, '');
    const tr = part.slice(u.length);
    return '<a class="x-url-link" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">' + esc(u.replace(/^https?:\\/\\/(?:www\\.)?/i, '').slice(0, 48)) + '</a>' + esc(tr);
  }
  return esc(part).replace(/(^|[^a-zA-Z0-9_./])@([A-Za-z0-9_]{1,15})(?=$|[^a-zA-Z0-9_.])/g,
    (_, pre, h) => pre + '<a class="x-handle-pill" href="https://x.com/' + encodeURIComponent(h) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="View @' + esc(h) + ' on X"><span class="x-ico" aria-hidden="true">&#120143;</span>@' + esc(h) + '</a>');
}).join('');
const xHandlePill = (h) => h ? '<a class="x-handle-pill" href="https://x.com/' + encodeURIComponent(String(h).replace(/^@+/, '')) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="View @' + esc(String(h).replace(/^@+/, '')) + ' on X"><span class="x-ico" aria-hidden="true">&#120143;</span>@' + esc(String(h).replace(/^@+/, '')) + '</a>' : '';
tList.innerHTML = lines.map((l, i) => \`
  <div class="t-line" id="cl-\${i}" data-start="\${l.startSec}">
    <div class="t-spk \${esc(l.speaker)}">\${esc(l.name)}</div>
    <div>\${linkifyX(l.text)}</div>
  </div>
\`).join('');
const nativeShareBtn = document.getElementById('nativeShareBtn');
if (nativeShareBtn && typeof navigator.share === 'function') {
  nativeShareBtn.style.display = 'inline-flex';
  nativeShareBtn.addEventListener('click', () => {
    navigator.share({ title: ${JSON.stringify(clip.title)}, url: ${JSON.stringify(shareUrl)} }).catch(() => {});
  });
}

// Keep all Web Audio state globally anchored so iOS WKWebView never garbage-collects active playback!
const ua = navigator.userAgent || '';
const isIos = /iPhone|iPad|iPod/i.test(ua);
const isInAppWebView =
  /Twitter|X\\/|FBAN|FBAV|Instagram|TikTok|LinkedInApp|Line\\/|Snapchat/i.test(ua) ||
  (isIos && !/Safari\\//i.test(ua));
const clipState = (window.__nixfmClipState = {
  mode: 'native',
  ctx: null,
  rawPromise: null,
  rawBytes: null,
  buffer: null,
  source: null,
  playing: false,
  offsetSec: 0,
  startedAtCtxSec: 0,
  durationSec: expectedDurationSec,
  rafId: 0,
  seeking: false,
  nativePlayStartedAt: 0,
  nativeLastUserPauseAt: 0,
  nativeAutoSwitchCount: 0,
});

function setIosPlaybackAudioSession() {
  try {
    if ('audioSession' in navigator && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch {}
}

let lastIdx = -1;
function syncTranscriptAt(t) {
  lines.forEach((l, i) => {
    const el = document.getElementById('cl-' + i);
    if (!el) return;
    const act = t >= l.startSec && t <= l.endSec + 0.4;
    el.classList.toggle('active', act);
    if (act && i !== lastIdx) {
      lastIdx = i;
      // Scroll ONLY inside #tList (never el.scrollIntoView, which hijacks X's bottom-sheet WebView!)
      const top = Math.max(0, el.offsetTop - tList.offsetTop - Math.max(0, (tList.clientHeight - el.clientHeight) * 0.35));
      try { tList.scrollTo({ top, behavior: 'smooth' }); } catch { tList.scrollTop = top; }
    }
  });
}

function prefetchClipBytes() {
  if (!clipState.rawPromise) {
    clipState.rawPromise = fetch(mp3Src, { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then((ab) => {
        clipState.rawBytes = ab;
        if (waStatus && !clipState.playing && !clipState.buffer) {
          waStatus.textContent = 'TAP PLAY';
        }
        return ab;
      })
      .catch((err) => {
        clipState.rawPromise = null;
        throw err;
      });
  }
  return clipState.rawPromise;
}

function ensureClipAudioCtxSync() {
  setIosPlaybackAudioSession();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!clipState.ctx) {
    clipState.ctx = new AC();
    clipState.ctx.onstatechange = () => {
      if (clipState.playing && clipState.ctx && (clipState.ctx.state === 'suspended' || clipState.ctx.state === 'interrupted')) {
        clipState.ctx.resume().catch(() => {});
      }
    };
  }
  if (clipState.ctx.state === 'suspended' || clipState.ctx.state === 'interrupted') {
    clipState.ctx.resume().catch(() => {});
  }
  // 1-sample silent prime buffer synchronously inside the tap gesture unlocks iOS WKWebView audio hardware!
  try {
    const silent = clipState.ctx.createBuffer(1, 1, 22050);
    const pSrc = clipState.ctx.createBufferSource();
    pSrc.buffer = silent;
    pSrc.connect(clipState.ctx.destination);
    pSrc.start(0);
  } catch {}
  return clipState.ctx;
}

function currentWaTime() {
  if (!clipState.playing || !clipState.ctx) return clipState.offsetSec;
  return Math.min(clipState.durationSec, Math.max(0, clipState.offsetSec + (clipState.ctx.currentTime - clipState.startedAtCtxSec)));
}

function updateWaUi(t) {
  const cur = Math.max(0, Math.min(clipState.durationSec, t));
  if (waSeek && !clipState.seeking) {
    waSeek.max = String(Math.max(1, Number(clipState.durationSec.toFixed(1))));
    waSeek.value = String(Number(cur.toFixed(1)));
  }
  if (waTime) waTime.textContent = fmtClipTime(cur) + ' / ' + fmtClipTime(clipState.durationSec);
  if (waPlayBtn) waPlayBtn.innerHTML = clipState.playing ? '&#9646;&#9646;' : '&#9654;';
}

function stopWaSource() {
  if (clipState.rafId) { cancelAnimationFrame(clipState.rafId); clipState.rafId = 0; }
  if (clipState.source) {
    try { clipState.source.onended = null; clipState.source.stop(); } catch {}
    try { clipState.source.disconnect(); } catch {}
    clipState.source = null;
  }
}

function tickWaLoop() {
  if (!clipState.playing) return;
  const t = currentWaTime();
  updateWaUi(t);
  syncTranscriptAt(t);
  clipState.rafId = requestAnimationFrame(tickWaLoop);
}

async function startWaAt(offsetSec) {
  const ctx = ensureClipAudioCtxSync();
  if (!ctx) {
    if (waStatus) waStatus.textContent = 'TAP ··· -> OPEN IN SAFARI';
    return;
  }
  stopWaSource();
  clipState.offsetSec = Math.max(0, Number(offsetSec) || 0);
  if (waPlayBtn) waPlayBtn.disabled = true;
  if (waStatus) waStatus.textContent = clipState.buffer ? 'STARTING...' : 'LOADING AUDIO...';
  try {
    if (!clipState.buffer) {
      const ab = clipState.rawBytes || (await prefetchClipBytes());
      clipState.buffer = await new Promise((resolve, reject) => {
        const res = ctx.decodeAudioData(ab.slice(0), resolve, reject);
        if (res && typeof res.then === 'function') res.then(resolve, reject);
      });
      clipState.durationSec = clipState.buffer.duration || expectedDurationSec;
    }
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      await ctx.resume();
    }
    const startOff = Math.min(Math.max(0, clipState.offsetSec), Math.max(0, clipState.durationSec - 0.05));
    const src = ctx.createBufferSource();
    src.buffer = clipState.buffer;
    src.connect(ctx.destination);
    src.onended = () => {
      if (clipState.source !== src) return;
      clipState.playing = false;
      clipState.source = null;
      clipState.offsetSec = 0;
      if (clipState.rafId) { cancelAnimationFrame(clipState.rafId); clipState.rafId = 0; }
      if (waStatus) waStatus.textContent = 'FINISHED · TAP TO REPLAY';
      updateWaUi(0);
    };
    clipState.source = src;
    clipState.offsetSec = startOff;
    clipState.startedAtCtxSec = ctx.currentTime;
    clipState.playing = true;
    src.start(0, startOff);
    if (waStatus) waStatus.textContent = 'PLAYING';
    updateWaUi(startOff);
    tickWaLoop();
  } catch (err) {
    clipState.playing = false;
    if (waStatus) waStatus.textContent = 'TAP ··· -> OPEN IN SAFARI';
  } finally {
    if (waPlayBtn) waPlayBtn.disabled = false;
  }
}

function pauseWa() {
  if (!clipState.playing) return;
  clipState.offsetSec = currentWaTime();
  clipState.playing = false;
  stopWaSource();
  if (waStatus) waStatus.textContent = 'PAUSED';
  updateWaUi(clipState.offsetSec);
}

function activateWebAudioMode(autoStartSec = null, reasonNote = '') {
  if (clipState.mode === 'webaudio') {
    if (autoStartSec !== null) void startWaAt(autoStartSec);
    return;
  }
  clipState.mode = 'webaudio';
  try {
    audio.pause();
    audio.preload = 'none';
    audio.removeAttribute('src');
    audio.load();
  } catch {}
  audio.style.display = 'none';
  if (waPlayer) waPlayer.style.display = 'flex';
  if (inAppTip) inAppTip.style.display = 'flex';
  if (reasonNote && waStatus) waStatus.textContent = reasonNote;
  updateWaUi(autoStartSec !== null ? autoStartSec : 0);
  void prefetchClipBytes().catch(() => {});
  if (autoStartSec !== null) {
    void startWaAt(autoStartSec);
  }
}

if (isInAppWebView) {
  activateWebAudioMode(null, 'LOADING FOR X BROWSER...');
} else {
  // Desktop & Safari: load metadata cleanly so duration & scrub bar populate immediately
  audio.preload = 'metadata';
}

waPlayBtn?.addEventListener('click', () => {
  if (clipState.playing) pauseWa();
  else void startWaAt(clipState.offsetSec);
});
waSeek?.addEventListener('input', () => {
  clipState.seeking = true;
  const v = Number(waSeek.value || 0);
  if (waTime) waTime.textContent = fmtClipTime(v) + ' / ' + fmtClipTime(clipState.durationSec);
});
waSeek?.addEventListener('change', () => {
  clipState.seeking = false;
  const v = Number(waSeek.value || 0);
  if (clipState.playing) void startWaAt(v);
  else {
    clipState.offsetSec = v;
    updateWaUi(v);
    syncTranscriptAt(v);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && clipState.mode === 'webaudio' && clipState.playing && clipState.ctx) {
    if (clipState.ctx.state === 'suspended' || clipState.ctx.state === 'interrupted') {
      clipState.ctx.resume().catch(() => {});
    }
  }
});

tList.querySelectorAll('.t-line').forEach((el) => {
  el.addEventListener('click', () => {
    const sec = Number(el.getAttribute('data-start') || 0);
    if (clipState.mode === 'webaudio') {
      void startWaAt(sec);
    } else {
      setIosPlaybackAudioSession();
      audio.currentTime = sec;
      audio.play().catch(() => activateWebAudioMode(sec, 'SWITCHED TO WEB AUDIO'));
    }
  });
});

audio.addEventListener('play', () => {
  setIosPlaybackAudioSession();
  clipState.nativePlayStartedAt = Date.now();
});
audio.addEventListener('pause', () => {
  // If native <audio> gets killed by an unrecognized in-app WebView within 1.5s of pressing play,
  // seamlessly fall back to the Web Audio engine!
  const elapsedMs = Date.now() - clipState.nativePlayStartedAt;
  const nearEnd = Number.isFinite(audio.duration) && audio.duration > 2 && audio.currentTime >= audio.duration - 1;
  if (
    clipState.mode === 'native' &&
    isIos &&
    !nearEnd &&
    elapsedMs > 40 &&
    elapsedMs < 1500 &&
    audio.currentTime < 1.5 &&
    clipState.nativeAutoSwitchCount === 0
  ) {
    clipState.nativeAutoSwitchCount += 1;
    activateWebAudioMode(null, 'TAP PLAY (COMPAT MODE)');
  }
});
audio.addEventListener('error', () => {
  if (clipState.mode === 'native') {
    activateWebAudioMode(null, 'TAP PLAY (COMPAT MODE)');
  }
});
audio.addEventListener('timeupdate', () => {
  if (clipState.mode !== 'native') return;
  syncTranscriptAt(audio.currentTime);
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
    const r = await fetch('/api/now-playing?passive=1', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    const el = document.getElementById('liveNowTitle');
    if (el && d?.nowPlaying?.title) {
      const listeners = Number(d.listeners || 0);
      const lSuffix = listeners > 0 ? \` (\${listeners} listening)\` : '';
      el.innerHTML = linkifyX(\`\${d.nowPlaying.title}\${lSuffix}\`);
    }
  } catch {}
}
pollLiveBanner();
setInterval(pollLiveBanner, 15000);
</script>
</body>
</html>`;
}

export function renderLibraryPageHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="theme-color" content="#070b10">
<title>Broadcast Library | NIX/FM</title>
<link rel="canonical" href="${escHtml(stationOrigin)}/library">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/favicon.svg">
<link rel="manifest" href="/manifest.json">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700;800&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #070b10; --panel: #0e1620; --panel2: #121d2a; --border: #1e3144;
    --text: #e6f0f7; --muted: #8aa4b8; --mint: #00f5a0; --teal: #00c4cc; --amber: #ffb84d; --danger: #ff6b7a;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%; height: 100dvh; overflow: hidden;
    background: radial-gradient(circle at 18% 12%, #0e202e 0%, var(--bg) 56%);
    color: var(--text); font-family: 'Space Grotesk', system-ui, -apple-system, sans-serif;
    -webkit-text-size-adjust: 100%;
  }
  .shell {
    height: 100vh; height: 100dvh; max-width: 1460px; margin: 0 auto; padding: 12px 16px;
    display: grid; grid-template-rows: auto minmax(0, 1fr); gap: 10px;
    overflow: hidden;
  }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 9px 14px; background: var(--panel); border: 1.5px solid rgba(255, 184, 77, 0.45);
    border-radius: 10px; box-shadow: 0 0 22px rgba(255, 184, 77, 0.12);
    min-width: 0;
  }
  .hdr-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .logo {
    font-family: 'JetBrains Mono', monospace; font-weight: 800; font-size: 13px;
    padding: 3px 9px; border-radius: 6px; background: rgba(255, 184, 77, 0.16);
    border: 1px solid rgba(255, 184, 77, 0.6); color: var(--amber); letter-spacing: 0.5px;
    white-space: nowrap; flex-shrink: 0;
  }
  .hdr-title { font-family: 'JetBrains Mono', monospace; font-size: 13px; font-weight: 800; color: #ffffff; white-space: nowrap; }
  .hdr-cnt {
    font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700;
    color: var(--mint); background: rgba(0, 245, 160, 0.12); border: 1px solid rgba(0, 245, 160, 0.35);
    padding: 2px 8px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
  }
  .hdr-mode {
    font-family: 'JetBrains Mono', monospace; font-size: 10px; font-weight: 700;
    color: var(--teal); background: rgba(0, 196, 204, 0.12); border: 1px solid rgba(0, 196, 204, 0.35);
    padding: 2px 8px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
  }
  .hdr-mode.studio {
    color: var(--amber); background: rgba(255, 184, 77, 0.14); border-color: rgba(255, 184, 77, 0.5);
  }
  body.embedded .shell { padding: 8px 12px; gap: 8px; max-width: none; }
  body.embedded header { padding: 7px 11px; border-color: rgba(255, 184, 77, 0.28); box-shadow: none; }
  body.embedded .logo, body.embedded .hdr-title, body.embedded .back-btn { display: none; }
  body.embedded .search-inp { max-width: 480px; }
  body.tesla-lib .bm-card { flex-direction: row; align-items: center; gap: 12px; padding: 10px 12px; }
  body.tesla-lib .bm-thumb { width: 84px; height: 52px; border-radius: 8px; object-fit: cover; flex-shrink: 0; background: #070b10; border: 1px solid rgba(255,255,255,0.08); }
  body.tesla-lib .bm-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
  body.tesla-lib .bm-title { font-size: 15.5px; }
  body.tesla-lib .bm-meta { font-size: 12px; }
  body.tesla-lib .prev-art { width: 100%; height: 240px; border-radius: 10px; object-fit: contain; background: #05080d; border: 1px solid var(--border); flex-shrink: 0; }
  body.tesla-lib .prev-title { font-size: 18px; }
  body.tesla-lib .t-line { font-size: 15px; padding: 9px 12px; }
  .hdr-right { display: flex; align-items: center; gap: 8px; flex: 1; justify-content: flex-end; min-width: 0; }
  .search-inp {
    width: 100%; max-width: 360px; background: #060b10; border: 1px solid #264154; border-radius: 7px;
    color: var(--text); font-family: 'JetBrains Mono', monospace; font-size: 12px; padding: 6px 10px; outline: none; min-width: 0;
  }
  .search-inp:focus { border-color: var(--mint); }
  .back-btn {
    font-family: 'JetBrains Mono', monospace; font-size: 11.5px; font-weight: 700;
    color: var(--mint); text-decoration: none; border: 1px solid rgba(0, 245, 160, 0.45);
    padding: 6px 11px; border-radius: 7px; background: rgba(0, 245, 160, 0.08); white-space: nowrap; flex-shrink: 0;
  }
  .back-btn:hover { background: rgba(0, 245, 160, 0.18); }

  /* Mobile-only tab bar & back-to-list button (hidden on desktop) */
  .mob-tabs { display: none; }
  .mob-back-list { display: none; }

  .grid {
    display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(340px, 0.85fr); gap: 12px; min-height: 0; min-width: 0;
  }
  .pane {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
    padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; min-height: 0; min-width: 0; overflow: hidden;
  }
  .pane-hdr {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    font-family: 'JetBrains Mono', monospace; font-size: 11px; font-weight: 700;
    color: var(--muted); text-transform: uppercase; letter-spacing: 0.6px; flex-shrink: 0; min-width: 0;
  }
  .scroll-box {
    overflow-y: auto; -webkit-overflow-scrolling: touch; flex: 1; min-height: 0; min-width: 0;
    display: flex; flex-direction: column; gap: 8px; padding-right: 4px;
    scrollbar-width: thin; scrollbar-color: #254055 transparent;
  }
  .scroll-box::-webkit-scrollbar { width: 6px; }
  .scroll-box::-webkit-scrollbar-track { background: transparent; }
  .scroll-box::-webkit-scrollbar-thumb { background: #254055; border-radius: 999px; }
  .bm-card {
    background: var(--panel2); border: 1px solid var(--border); border-radius: 9px;
    padding: 10px 12px; display: flex; flex-direction: column; gap: 7px; cursor: pointer;
    transition: border-color .15s, background .15s; min-width: 0;
  }
  .bm-card:hover { border-color: rgba(0, 245, 160, 0.5); }
  .bm-card.active { border-color: var(--amber); background: rgba(255, 184, 77, 0.08); box-shadow: 0 0 16px rgba(255, 184, 77, 0.14); }
  .bm-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; min-width: 0; }
  .bm-title { font-size: 14px; font-weight: 700; color: #ffffff; line-height: 1.3; word-break: break-word; overflow-wrap: anywhere; }
  .bm-meta {
    display: flex; align-items: center; gap: 7px; flex-wrap: wrap;
    font-family: 'JetBrains Mono', monospace; font-size: 10.5px; color: var(--muted);
  }
  .tag-handle { color: var(--teal); font-weight: 700; }
  .x-handle-pill {
    display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; margin: 0 1px;
    border-radius: 999px; background: linear-gradient(135deg, rgba(0, 245, 160, 0.2), rgba(0, 196, 204, 0.26));
    border: 1px solid rgba(0, 245, 160, 0.65); color: #8dffdf !important;
    font-family: 'JetBrains Mono', monospace; font-size: 0.92em; font-weight: 800;
    text-decoration: none !important; line-height: 1.32; box-shadow: 0 0 10px rgba(0, 245, 160, 0.16);
    transition: transform .12s, background .12s, border-color .12s;
  }
  .x-handle-pill:hover {
    background: linear-gradient(135deg, #00f5a0, #18e0e6); color: #04120e !important;
    border-color: #ffffff; transform: translateY(-1px);
  }
  .x-url-link { color: #70e8ff; text-decoration: underline; text-underline-offset: 2px; }
  .tag-mp4 {
    padding: 1px 6px; border-radius: 4px; font-size: 9.5px; font-weight: 800;
    background: rgba(0, 245, 160, 0.14); border: 1px solid rgba(0, 245, 160, 0.45); color: var(--mint);
  }
  .tag-ondemand {
    padding: 1px 6px; border-radius: 4px; font-size: 9.5px; font-weight: 700;
    background: rgba(255, 184, 77, 0.10); border: 1px solid rgba(255, 184, 77, 0.35); color: var(--amber);
  }
  .bm-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .bm-share-split {
    display: inline-flex; gap: 6px; flex: 1 1 230px; min-width: 0; align-items: stretch;
  }
  .bm-share-split > .btn {
    flex: 1 1 0; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    overflow: hidden; text-overflow: ellipsis;
  }
  .btn {
    font-family: 'JetBrains Mono', monospace; font-size: 10.5px; font-weight: 800;
    padding: 5px 9px; border-radius: 6px; border: 1px solid #264154; background: #0c1722;
    color: var(--text); text-decoration: none; cursor: pointer; white-space: nowrap;
  }
  .btn:hover:not(:disabled) { border-color: var(--mint); color: var(--mint); }
  .btn:disabled { opacity: 0.6; cursor: wait; }
  .btn.x-primary {
    background: linear-gradient(90deg, #ffffff, var(--mint)); color: #04120e; border: none;
  }
  .btn.x-primary:hover:not(:disabled) { filter: brightness(1.06); color: #04120e; }
  .btn.copy-seg {
    border-color: rgba(0, 196, 204, 0.58);
    background: linear-gradient(90deg, rgba(0, 196, 204, 0.16), rgba(0, 245, 160, 0.14));
    color: #8df5ff;
  }
  .btn.copy-seg:hover:not(:disabled) {
    background: linear-gradient(90deg, rgba(0, 196, 204, 0.30), rgba(0, 245, 160, 0.24));
    border-color: var(--mint); color: #ffffff;
  }
  .btn.copy-seg.copied {
    background: rgba(0, 245, 160, 0.24); border-color: var(--mint); color: var(--mint);
  }
  .btn.mp4 { border-color: rgba(255, 184, 77, 0.55); background: rgba(255, 184, 77, 0.13); color: var(--amber); }
  .btn.mp4:hover:not(:disabled) { background: var(--amber); color: #170d00; border-color: #ffffff; }
  .btn.del { border-color: rgba(255, 107, 122, 0.4); color: var(--danger); margin-left: auto; }
  .btn.del:hover:not(:disabled) { background: rgba(255, 107, 122, 0.2); border-color: var(--danger); color: #ffffff; }

  .prev-empty {
    margin: auto; text-align: center; color: var(--muted); font-family: 'JetBrains Mono', monospace; font-size: 12px;
    padding: 24px; line-height: 1.6;
  }
  .prev-title { font-size: 16px; font-weight: 800; color: #ffffff; line-height: 1.3; word-break: break-word; overflow-wrap: anywhere; }
  .prev-sub { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--muted); word-break: break-word; }
  audio { width: 100%; height: 38px; flex-shrink: 0; }
  .x-preview {
    background: #071019; border: 1px solid #1e3547; border-radius: 8px; padding: 8px 10px;
    font-family: 'JetBrains Mono', monospace; font-size: 11px; color: #cbe0ee;
    white-space: pre-wrap; word-break: break-word; line-height: 1.45; flex-shrink: 0; max-height: 132px; overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .status-line {
    font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--mint); min-height: 15px; flex-shrink: 0;
  }
  .t-line {
    padding: 6px 9px; border-radius: 7px; background: rgba(18, 29, 42, 0.72);
    border: 1px solid transparent; font-size: 12.5px; line-height: 1.4; cursor: pointer;
    word-break: break-word; overflow-wrap: anywhere;
  }
  .t-line.active { background: rgba(0, 245, 160, 0.12); border-color: rgba(0, 245, 160, 0.45); }
  .t-spk { font-family: 'JetBrains Mono', monospace; font-size: 10.5px; font-weight: 800; color: var(--mint); margin-bottom: 1px; }
  .t-spk.h2 { color: var(--amber); }

  @media (max-width: 900px) {
    .shell {
      padding: max(8px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left));
      gap: 7px;
      grid-template-rows: auto auto minmax(0, 1fr);
    }
    header {
      flex-direction: column; align-items: stretch; gap: 7px; padding: 8px 10px; border-radius: 9px;
    }
    .hdr-left { justify-content: space-between; gap: 6px; }
    .hdr-title { display: none; }
    .logo { font-size: 11.5px; padding: 3px 7px; }
    .hdr-cnt { font-size: 10.5px; }
    .hdr-mode { font-size: 9.5px; padding: 2px 6px; }
    .hdr-right { width: 100%; justify-content: space-between; gap: 6px; }
    /* 16px font prevents iOS Safari automatic zoom on search focus */
    .search-inp { max-width: none; font-size: 16px; padding: 8px 10px; flex: 1; }
    .back-btn { font-size: 11px; padding: 8px 10px; }

    .mob-tabs {
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 9px; padding: 4px;
      flex-shrink: 0;
    }
    .mob-tab {
      border: none; border-radius: 6px; background: transparent; color: var(--muted);
      font-family: 'JetBrains Mono', monospace; font-size: 11.5px; font-weight: 800;
      padding: 8px 6px; cursor: pointer; letter-spacing: 0.3px;
    }
    .mob-tab.active {
      background: rgba(255, 184, 77, 0.16); color: var(--amber);
      box-shadow: inset 0 0 0 1px rgba(255, 184, 77, 0.45);
    }

    .grid { display: flex; flex-direction: column; min-height: 0; gap: 0; }
    .pane { flex: 1; padding: 10px; border-radius: 9px; }
    .grid[data-mob-tab="list"] #previewPane { display: none; }
    .grid[data-mob-tab="preview"] #listPane { display: none; }

    .mob-back-list {
      display: inline-flex; align-items: center; gap: 4px;
      font-family: 'JetBrains Mono', monospace; font-size: 10.5px; font-weight: 800;
      padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(0, 245, 160, 0.4);
      background: rgba(0, 245, 160, 0.10); color: var(--mint); cursor: pointer;
    }

    .bm-card { padding: 11px; gap: 8px; }
    .bm-title { font-size: 14.5px; }
    .bm-actions { gap: 6px; }
    .btn { padding: 9px 11px; font-size: 11px; min-height: 38px; display: inline-flex; align-items: center; justify-content: center; }
    .bm-actions .bm-share-split { flex: 1 1 220px; }
    .bm-actions .bm-share-split > .btn { flex: 1 1 0; padding: 9px 8px; }
    .prev-title { font-size: 15px; }
    .x-preview { max-height: 108px; font-size: 11px; }
    .t-line { font-size: 13px; padding: 8px 10px; }
  }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div class="hdr-left">
      <img src="/v2/brand/nixfred-favicon.svg" alt="NixNet" width="28" height="28" style="display:block;border-radius:6px;flex-shrink:0">
      <span class="logo">&#9733; NIX/FM LIBRARY</span>
      <span class="hdr-title">BROADCAST ARCHIVE</span>
      <span id="libCount" class="hdr-cnt">0 saved</span>
      <span id="libModeBadge" class="hdr-mode">PUBLIC · READ-ONLY</span>
    </div>
    <div class="hdr-right">
      <input id="searchInp" class="search-inp" type="search" placeholder="Filter title, @handle, transcript...">
      <a class="back-btn" href="/">&larr; STUDIO</a>
    </div>
  </header>

  <nav class="mob-tabs" aria-label="Library sections">
    <button type="button" class="mob-tab active" data-mob-tab="list">&#9733; SAVED (<span id="mobTabCnt">0</span>)</button>
    <button type="button" class="mob-tab" data-mob-tab="preview">&#9654; PREVIEW &amp; MP4</button>
  </nav>

  <div id="libGrid" class="grid" data-mob-tab="list">
    <section class="pane" id="listPane">
      <div class="pane-hdr">
        <span>Saved Segments</span>
        <span id="listMeta">Loading...</span>
      </div>
      <div id="bmList" class="scroll-box"></div>
    </section>

    <section class="pane" id="previewPane">
      <div class="pane-hdr">
        <button type="button" class="mob-back-list" id="mobBackBtn">&larr; SAVED</button>
        <span>Preview &amp; MP4 Export</span>
        <span id="prevDur">--</span>
      </div>
      <div id="prevBody" class="prev-empty">Tap any bookmarked segment to play, inspect its synced transcript, or export its 1280x720 X Audiogram MP4.</div>
    </section>
  </div>
</div>
<div id="libCommentModal" style="display:none;position:fixed;inset:0;z-index:999;background:rgba(2,7,12,0.82);backdrop-filter:blur(8px);align-items:center;justify-content:center;padding:16px">
  <div style="width:min(520px,100%);background:#0b141e;border:1.5px solid rgba(255,184,77,0.72);border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:10px;box-shadow:0 22px 60px rgba(0,0,0,0.8)">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <span style="font-family:'JetBrains Mono',monospace;font-size:11.5px;font-weight:800;color:#ffb84d">&#128172; COMMENT ON PAST SEGMENT (RGMS STUDIO LINE)</span>
      <button type="button" id="libCommentClose" class="btn" style="padding:4px 9px">&#10005;</button>
    </div>
    <div id="libCommentTarget" style="font-size:13px;font-weight:800;color:#ffffff"></div>
    <div style="font-size:11.5px;color:#9eb5c7">RGMS pulls the exact transcript &amp; date from this past broadcast and puts Larry + the active anchor on air reacting directly to your comment next.</div>
    <input id="libCommentInp" type="text" maxlength="400" placeholder="Hey guys, following up on what you said in this segment..." style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid #2b4459;background:#060c13;color:#fff;font-size:16px;outline:none">
    <button type="button" id="libCommentSubmit" class="btn x-primary" style="justify-content:center;padding:10px;background:linear-gradient(90deg,#ff9900,#ffb84d);color:#170d00">SEND COMMENT TO STUDIO &rarr;</button>
    <div id="libCommentStatus" style="font-family:'JetBrains Mono',monospace;font-size:11px;color:#00f5a0;min-height:16px;text-align:center"></div>
  </div>
</div>
<script>
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const linkifyX = (raw) => String(raw || '').split(/(https?:\\/\\/[^\\s"'<>]+)/gi).map((part) => {
  if (/^https?:\\/\\//i.test(part)) {
    const u = part.replace(/[.,!?;:)\\]]+$/, '');
    const tr = part.slice(u.length);
    return '<a class="x-url-link" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">' + esc(u.replace(/^https?:\\/\\/(?:www\\.)?/i, '').slice(0, 48)) + '</a>' + esc(tr);
  }
  return esc(part).replace(/(^|[^a-zA-Z0-9_./])@([A-Za-z0-9_]{1,15})(?=$|[^a-zA-Z0-9_.])/g,
    (_, pre, h) => pre + '<a class="x-handle-pill" href="https://x.com/' + encodeURIComponent(h) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="View @' + esc(h) + ' on X"><span class="x-ico" aria-hidden="true">&#120143;</span>@' + esc(h) + '</a>');
}).join('');
const xHandlePill = (h) => h ? '<a class="x-handle-pill" href="https://x.com/' + encodeURIComponent(String(h).replace(/^@+/, '')) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="View @' + esc(String(h).replace(/^@+/, '')) + ' on X"><span class="x-ico" aria-hidden="true">&#120143;</span>@' + esc(String(h).replace(/^@+/, '')) + '</a>' : '';
const fmtDur = (s) => {
  const n = Math.max(0, Math.round(Number(s) || 0));
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
};
const titleSlug = (t, fb) => String(t || fb || 'clip').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || String(fb || 'clip');
function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
async function copyTextSafe(txt) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(txt); return true; }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = txt; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.top = '-9999px';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch { return false; }
}

function setMobTab(tab) {
  const grid = document.getElementById('libGrid');
  if (grid) grid.setAttribute('data-mob-tab', tab);
  document.querySelectorAll('.mob-tab').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-mob-tab') === tab);
  });
}
document.querySelectorAll('.mob-tab').forEach((b) => {
  b.addEventListener('click', () => setMobTab(b.getAttribute('data-mob-tab') || 'list'));
});

let allBookmarks = [];
let selectedClipId = null;
let canManageBookmarks = false;
const isEmbed = new URLSearchParams(location.search).get('embed') === '1' && window.parent && window.parent !== window;
const isTeslaLib = new URLSearchParams(location.search).get('tesla') === '1' || /\\bTesla\\/|\\bQtCarBrowser\\b|\\bTeslaCar\\b/i.test(navigator.userAgent || '');
if (isTeslaLib) document.body.classList.add('tesla-lib');
if (isEmbed) {
  document.body.classList.add('embedded');
  document.querySelector('.back-btn')?.addEventListener('click', (e) => {
    e.preventDefault();
    window.parent.postMessage({ type: 'nixfm-lib-close' }, window.location.origin);
  });
}
function notifyParent(payload) {
  if (!isEmbed) return;
  try { window.parent.postMessage(payload, window.location.origin); } catch {}
}

function updateCounts() {
  document.getElementById('libCount').textContent = allBookmarks.length + ' saved';
  const mt = document.getElementById('mobTabCnt');
  if (mt) mt.textContent = String(allBookmarks.length);
  const badge = document.getElementById('libModeBadge');
  if (badge) {
    badge.classList.toggle('studio', canManageBookmarks);
    badge.textContent = canManageBookmarks ? 'STUDIO · MANAGE' : 'PUBLIC · READ-ONLY';
  }
  notifyParent({ type: 'nixfm-lib-meta', count: allBookmarks.length, canManage: canManageBookmarks });
}

async function loadBookmarks() {
  const r = await fetch('/api/bookmarks', { cache: 'no-store' });
  const d = await r.json();
  if (!r.ok || !d.ok) {
    document.getElementById('bmList').innerHTML = '<div class="prev-empty">' + esc(d.error || 'Could not load bookmarks') + '</div>';
    return;
  }
  canManageBookmarks = Boolean(d.canManage);
  allBookmarks = d.bookmarks || [];
  updateCounts();
  renderList();
  if (selectedClipId) {
    const still = allBookmarks.find((b) => b.clipId === selectedClipId);
    if (still) renderPreview(still, false);
    else if (allBookmarks[0]) renderPreview(allBookmarks[0], false);
    else clearPreview();
  } else if (allBookmarks[0]) {
    renderPreview(allBookmarks[0], false);
  } else {
    clearPreview();
  }
}

function getFiltered() {
  const q = (document.getElementById('searchInp').value || '').trim().toLowerCase();
  if (!q) return allBookmarks;
  return allBookmarks.filter((b) => {
    const hay = [
      b.title, b.subtitle, b.xHandle || '', b.sourceUrl || '',
      ...(b.lines || []).map((l) => l.text || ''),
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

function renderList() {
  const list = getFiltered();
  document.getElementById('listMeta').textContent = list.length + ' of ' + allBookmarks.length + ' shown';
  const box = document.getElementById('bmList');
  if (!list.length) {
    box.innerHTML = '<div class="prev-empty">' + (allBookmarks.length ? 'No saved clips match your filter.' : (canManageBookmarks ? 'No bookmarks yet. Tap ★ SAVE on any live or aired segment in the NIX/FM studio to freeze it here for MP4 export later.' : 'No saved broadcasts in the Library yet.')) + '</div>';
    return;
  }
  box.innerHTML = list.map((b) => {
    const dt = new Date(b.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const active = b.clipId === selectedClipId ? ' active' : '';
    if (isTeslaLib) {
      return \`
        <div class="bm-card\${active}" data-select="\${esc(b.clipId)}">
          <img class="bm-thumb" loading="lazy" src="\${esc(b.artUrl || '/v2/studio-hero-default.jpg')}" alt="">
          <div class="bm-body">
            <div class="bm-title">\${esc(b.title)}</div>
            <div class="bm-meta">
              <span>\${fmtDur(b.durationSec)}</span>
              <span>&middot;</span>
              <span>\${esc(dt)}</span>
            </div>
          </div>
          \${canManageBookmarks ? \`<button type="button" class="btn del" data-del="\${esc(b.clipId)}" title="Remove from Library">&#10005;</button>\` : ''}
        </div>
      \`;
    }
    return \`
      <div class="bm-card\${active}" data-select="\${esc(b.clipId)}">
        <div class="bm-top">
          <div class="bm-title">\${linkifyX(b.title)}</div>
        </div>
        <div class="bm-meta">
          \${b.xHandle ? xHandlePill(b.xHandle) : ''}
          <span>\${fmtDur(b.durationSec)}</span>
          <span>Saved \${esc(dt)}</span>
          <span class="\${b.hasMp4 ? 'tag-mp4' : 'tag-ondemand'}">\${b.hasMp4 ? 'MP4 READY' : 'MP4 ON CLICK'}</span>
        </div>
        <div class="bm-actions">
          <div class="bm-share-split">
            <button type="button" class="btn x-primary" data-postx="\${esc(b.clipId)}">\${b.xStatusId ? '&#8617; REPLY ON &#120143; &nearr;' : '&#9986; POST TO &#120143; &nearr;'}</button>
            <button type="button" class="btn copy-seg" data-copyseg="\${esc(b.clipId)}" title="Copy full segment link to clipboard"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="1.6"/><path d="M11 5V3.6A1.6 1.6 0 0 0 9.4 2H3.6A1.6 1.6 0 0 0 2 3.6v5.8A1.6 1.6 0 0 0 3.6 11H5"/></svg> COPY SEGMENT</button>
          </div>
          <button type="button" class="btn mp4" data-mp4="\${esc(b.clipId)}">&darr; MP4</button>
          <a class="btn" href="\${esc(b.shareUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">CLIP &nearr;</a>
          \${canManageBookmarks ? \`<button type="button" class="btn mp4" data-comment="\${esc(b.clipId)}" title="Comment on this past segment live on air (Studio Mode)">&#128172; COMMENT ON AIR</button>\` : ''}
          \${canManageBookmarks ? \`<button type="button" class="btn del" data-del="\${esc(b.clipId)}" title="Remove from Library">&#10005;</button>\` : ''}
        </div>
      </div>
    \`;
  }).join('');
}

function clearPreview() {
  const prevA = document.getElementById('prevAudio');
  if (prevA && !prevA.paused) { try { prevA.pause(); } catch {} notifyParent({ type: 'nixfm-lib-clip-stop' }); }
  selectedClipId = null;
  document.getElementById('previewPane').innerHTML = \`
    <div class="pane-hdr">
      <button type="button" class="mob-back-list" id="mobBackBtn">&larr; SAVED</button>
      <span>Preview &amp; MP4 Export</span>
      <span id="prevDur">--</span>
    </div>
    <div class="prev-empty">\${isTeslaLib ? 'Tap any saved broadcast to play and read along.' : 'Tap any bookmarked segment to play, inspect its synced transcript, or export its 1280x720 X Audiogram MP4.'}</div>
  \`;
  document.getElementById('mobBackBtn')?.addEventListener('click', () => setMobTab('list'));
}

function renderPreview(b, switchOnMobile = true) {
  const prevA = document.getElementById('prevAudio');
  if (prevA && !prevA.paused) { try { prevA.pause(); } catch {} notifyParent({ type: 'nixfm-lib-clip-stop' }); }
  selectedClipId = b.clipId;
  renderList();
  const hostMap = {};
  (b.hosts || []).forEach((h) => {
    if (h && typeof h === 'object' && h.name) {
      const k = (h.slot || h.id || '').toLowerCase();
      if (k) hostMap[k] = h.name;
    }
  });
  const pane = document.getElementById('previewPane');
  if (isTeslaLib) {
    pane.innerHTML = \`
      <div class="pane-hdr">
        <button type="button" class="mob-back-list" id="mobBackBtn">&larr; SAVED</button>
        <span>Now Playing from Library</span>
        <span id="prevDur">\${fmtDur(b.durationSec)}</span>
      </div>
      <img class="prev-art" src="\${esc(b.artUrl || '/v2/studio-hero-default.jpg')}" alt="">
      <div class="prev-title">\${esc(b.title)}</div>
      <audio id="prevAudio" controls preload="metadata" src="\${esc(b.mp3Url)}"></audio>
      <div id="prevTranscript" class="scroll-box"></div>
    \`;
  } else {
    pane.innerHTML = \`
      <div class="pane-hdr">
        <button type="button" class="mob-back-list" id="mobBackBtn">&larr; SAVED</button>
        <span>Preview &amp; MP4</span>
        <span id="prevDur">\${fmtDur(b.durationSec)} (\${b.lines.length}t)</span>
      </div>
      <div class="prev-title">\${linkifyX(b.title)}</div>
      <div class="prev-sub">\${b.xHandle ? xHandlePill(b.xHandle) + ' &middot; ' : ''}\${linkifyX(b.subtitle)}</div>
      <audio id="prevAudio" controls preload="metadata" src="\${esc(b.mp3Url)}"></audio>
      <div class="bm-actions">
        <div class="bm-share-split">
          <button type="button" class="btn x-primary" id="prevPostX">\${b.xStatusId ? '&#8617; REPLY ON &#120143; + MP4 &nearr;' : '&#9986; POST TO &#120143; + MP4 &nearr;'}</button>
          <button type="button" class="btn copy-seg" id="prevCopySeg" title="Copy full segment link to clipboard"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="1.6"/><path d="M11 5V3.6A1.6 1.6 0 0 0 9.4 2H3.6A1.6 1.6 0 0 0 2 3.6v5.8A1.6 1.6 0 0 0 3.6 11H5"/></svg> COPY SEGMENT</button>
        </div>
        <button type="button" class="btn mp4" id="prevDlMp4">&darr; FULL MP4</button>
        \${b.durationSec > 68 ? '<button type="button" class="btn" id="prevTeaserMp4" title="Download punchy 60-second X autoplay teaser MP4">&#9889; 60s TEASER</button>' : ''}
        <button type="button" class="btn" id="prevCopyX">COPY X TEXT</button>
        \${canManageBookmarks ? '<button type="button" class="btn mp4" id="prevCommentOnAir" title="Have Larry &amp; crew react to your comment on this past segment live on air!">&#128172; COMMENT ON AIR</button>' : ''}
        \${b.sourceUrl ? \`<a class="btn" href="\${esc(b.sourceUrl)}" target="_blank" rel="noopener">STORY &nearr;</a>\` : ''}
      </div>
      <div id="prevStatus" class="status-line"></div>
      <div class="x-preview">\${linkifyX(b.xShareText)}</div>
      <div id="prevTranscript" class="scroll-box"></div>
    \`;
  }
  document.getElementById('mobBackBtn')?.addEventListener('click', () => setMobTab('list'));
  const tBox = document.getElementById('prevTranscript');
  const audio = document.getElementById('prevAudio');
  (b.lines || []).forEach((l, i) => {
    const raw = String(l.speaker || 'NIX/FM');
    const name = (hostMap[raw.toLowerCase()] || raw).toUpperCase();
    const div = document.createElement('div');
    div.className = 't-line';
    div.id = 'pt-' + i;
    div.innerHTML = \`<div class="t-spk \${name.includes('LARRY') ? '' : 'h2'}">\${esc(name)}</div><div>\${linkifyX(l.text)}</div>\`;
    div.addEventListener('click', () => { audio.currentTime = l.startSec || 0; audio.play().catch(() => {}); });
    tBox.appendChild(div);
  });
  let lastIdx = -1;
  audio.addEventListener('play', () => {
    notifyParent({ type: 'nixfm-lib-clip-play', clipId: b.clipId, title: b.title || '' });
  });
  audio.addEventListener('pause', () => {
    notifyParent({ type: 'nixfm-lib-clip-stop', clipId: b.clipId });
  });
  audio.addEventListener('ended', () => {
    notifyParent({ type: 'nixfm-lib-clip-stop', clipId: b.clipId });
  });
  audio.addEventListener('timeupdate', () => {
    const t = audio.currentTime;
    (b.lines || []).forEach((l, i) => {
      const el = document.getElementById('pt-' + i);
      if (!el) return;
      const act = t >= l.startSec && t <= l.endSec + 0.4;
      el.classList.toggle('active', act);
      if (act && i !== lastIdx) {
        lastIdx = i;
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });
  document.getElementById('prevPostX')?.addEventListener('click', (e) => postToXWithMp4(b, e.currentTarget));
  document.getElementById('prevReplyX')?.addEventListener('click', (e) => replyToXWithMp4(b, e.currentTarget));
  document.getElementById('prevCopySeg')?.addEventListener('click', (e) => copySegmentLink(b, e.currentTarget));
  document.getElementById('prevDlMp4')?.addEventListener('click', (e) => downloadMp4(b, e.currentTarget, 0));
  document.getElementById('prevTeaserMp4')?.addEventListener('click', (e) => downloadMp4(b, e.currentTarget, 60));
  document.getElementById('prevCopyX')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const ok = await copyTextSafe(b.xShareText);
    btn.textContent = ok ? 'COPIED!' : 'COPY FAILED';
    setTimeout(() => { btn.textContent = 'COPY X TEXT'; }, 1800);
  });
  document.getElementById('prevCommentOnAir')?.addEventListener('click', () => openLibCommentModal(b));
  if (switchOnMobile && window.matchMedia('(max-width: 900px)').matches) {
    setMobTab('preview');
  }
}

async function downloadMp4(b, btnEl, teaserSec = 0) {
  const orig = btnEl ? btnEl.textContent : '';
  const st = document.getElementById('prevStatus');
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'RENDERING...'; }
  if (st) st.textContent = teaserSec ? 'Rendering punchy 60s X Teaser MP4...' : 'Rendering 1280x720 X Audiogram MP4 (waveform + captions)...';
  try {
    const r = await fetch('/api/clip-video', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(teaserSec ? { clipId: b.clipId, teaserSec } : { clipId: b.clipId }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || 'MP4 render failed');
    triggerDownload(d.downloadUrl, 'nixfm-' + titleSlug(b.title, b.clipId) + (teaserSec ? '-60s-teaser.mp4' : '-x-video.mp4'));
    b.hasMp4 = true;
    renderList();
    if (st) st.textContent = 'X Video (.mp4) downloaded! Attach it to your X post.';
    if (btnEl) btnEl.textContent = 'SAVED!';
    setTimeout(() => { if (btnEl) btnEl.textContent = orig; }, 2000);
  } catch (err) {
    if (st) st.textContent = err?.message || 'MP4 render failed';
    if (btnEl) btnEl.textContent = orig;
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

async function copySegmentLink(b, btnEl) {
  let segUrl = String(b.shareUrl || '');
  try { segUrl = new URL(segUrl, window.location.origin).href; } catch {}
  const ok = await copyTextSafe(segUrl);
  const st = document.getElementById('prevStatus');
  if (st && b.clipId === selectedClipId) {
    st.textContent = ok ? ('Copied segment link: ' + segUrl) : 'Clipboard copy blocked by browser.';
  }
  if (btnEl) {
    const origHtml = btnEl.dataset.origHtml || btnEl.innerHTML;
    btnEl.dataset.origHtml = origHtml;
    btnEl.classList.toggle('copied', ok);
    btnEl.innerHTML = ok ? '&#10003; COPIED!' : 'COPY FAILED';
    clearTimeout(Number(btnEl.dataset.copyTimer || 0));
    btnEl.dataset.copyTimer = String(setTimeout(() => {
      btnEl.classList.remove('copied');
      btnEl.innerHTML = origHtml;
    }, 1800));
  }
}

async function postToXWithMp4(b, btnEl) {
  window.open(b.xShareUrl, '_blank', 'noopener,noreferrer');
  await downloadMp4(b, btnEl);
}

async function replyToXWithMp4(b, btnEl) {
  window.open(b.xReplyUrl || b.xShareUrl, '_blank', 'noopener,noreferrer');
  await downloadMp4(b, btnEl);
}

document.getElementById('bmList').addEventListener('click', async (e) => {
  const postBtn = e.target.closest?.('[data-postx]');
  if (postBtn) {
    e.stopPropagation();
    const b = allBookmarks.find((x) => x.clipId === postBtn.getAttribute('data-postx'));
    if (b) { renderPreview(b, false); postToXWithMp4(b, postBtn); }
    return;
  }
  const repBtn = e.target.closest?.('[data-replyx]');
  if (repBtn) {
    e.stopPropagation();
    const b = allBookmarks.find((x) => x.clipId === repBtn.getAttribute('data-replyx'));
    if (b) { renderPreview(b, false); replyToXWithMp4(b, repBtn); }
    return;
  }
  const copySegBtn = e.target.closest?.('[data-copyseg]');
  if (copySegBtn) {
    e.stopPropagation();
    const b = allBookmarks.find((x) => x.clipId === copySegBtn.getAttribute('data-copyseg'));
    if (b) await copySegmentLink(b, copySegBtn);
    return;
  }
  const mp4Btn = e.target.closest?.('[data-mp4]');
  if (mp4Btn) {
    e.stopPropagation();
    const b = allBookmarks.find((x) => x.clipId === mp4Btn.getAttribute('data-mp4'));
    if (b) { renderPreview(b, false); downloadMp4(b, mp4Btn); }
    return;
  }
  const cmtBtn = e.target.closest?.('[data-comment]');
  if (cmtBtn) {
    e.stopPropagation();
    const b = allBookmarks.find((x) => x.clipId === cmtBtn.getAttribute('data-comment'));
    if (b) openLibCommentModal(b);
    return;
  }
  const delBtn = e.target.closest?.('[data-del]');
  if (delBtn) {
    e.stopPropagation();
    const id = delBtn.getAttribute('data-del');
    delBtn.disabled = true;
    await fetch('/api/bookmarks/' + encodeURIComponent(id), { method: 'DELETE' });
    allBookmarks = allBookmarks.filter((x) => x.clipId !== id);
    updateCounts();
    if (selectedClipId === id) {
      if (allBookmarks[0]) renderPreview(allBookmarks[0], false);
      else clearPreview();
    } else {
      renderList();
    }
    return;
  }
  const card = e.target.closest?.('[data-select]');
  if (card) {
    const b = allBookmarks.find((x) => x.clipId === card.getAttribute('data-select'));
    if (b) renderPreview(b, true);
  }
});

document.getElementById('searchInp').addEventListener('input', renderList);

// Studio Mode: Comment on any past Library segment live on air via RGMS!
let commentTargetClip = null;
function openLibCommentModal(b) {
  if (!canManageBookmarks || !b) return;
  commentTargetClip = b;
  const m = document.getElementById('libCommentModal');
  document.getElementById('libCommentTarget').textContent = b.title || b.clipId;
  document.getElementById('libCommentInp').value = '';
  document.getElementById('libCommentStatus').textContent = '';
  m.style.display = 'flex';
  setTimeout(() => document.getElementById('libCommentInp').focus(), 40);
}
function closeLibCommentModal() {
  document.getElementById('libCommentModal').style.display = 'none';
  commentTargetClip = null;
}
async function submitLibComment() {
  if (!commentTargetClip) return;
  const inp = document.getElementById('libCommentInp');
  const st = document.getElementById('libCommentStatus');
  const text = (inp.value || '').trim();
  if (text.length < 3) { st.textContent = 'Type a quick comment first.'; return; }
  st.textContent = 'Queueing your comment via RGMS for Larry & crew...';
  try {
    const r = await fetch('/api/comment-segment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clipId: commentTargetClip.clipId, comment: text }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || 'Failed to queue comment');
    st.textContent = d.message || 'Queued! Larry & crew will react to this past segment next.';
    setTimeout(closeLibCommentModal, 1500);
  } catch (err) {
    st.textContent = err?.message || 'Could not send comment';
  }
}
document.getElementById('libCommentClose')?.addEventListener('click', closeLibCommentModal);
document.getElementById('libCommentSubmit')?.addEventListener('click', submitLibComment);
document.getElementById('libCommentInp')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLibComment(); });
document.getElementById('libCommentModal')?.addEventListener('click', (e) => { if (e.target.id === 'libCommentModal') closeLibCommentModal(); });
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const cm = document.getElementById('libCommentModal');
  if (cm && cm.style.display === 'flex') {
    e.preventDefault();
    closeLibCommentModal();
    return;
  }
  if (isEmbed) {
    e.preventDefault();
    notifyParent({ type: 'nixfm-lib-close' });
  }
});
window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin || !e.data || typeof e.data !== 'object') return;
  if (e.data.type === 'nixfm-lib-pause-clip') {
    const a = document.getElementById('prevAudio');
    if (a && !a.paused) { try { a.pause(); } catch {} }
  } else if (e.data.type === 'nixfm-lib-refresh') {
    loadBookmarks();
  }
});

loadBookmarks();
</script>
</body>
</html>`;
}
