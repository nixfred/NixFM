#!/usr/bin/env bun
/**
 * NIX/FM Broadcast MP4 Archive Renderer (runs on larry, zero load on VM 130).
 *
 * Keeps /home/pi/nas/NixFm permanently stocked with broadcast-grade 1280x720 audiogram MP4s:
 *   1. Priority 1: Season 2 Launch Pack (NX-001..NX-010) in both clips/YYYY-MM-DD/ and season2-mp4s/
 *   2. Priority 2: Every bookmarked /library clip missing an .mp4 in clips/YYYY-MM-DD/
 *   3. Priority 3: 1 canonical MP4 per unique Season 2 episode (NX-001..NX-500, never re-rendering
 *                  Orbit Cycle 2+ repeats) in season2-mp4s/NX-NNN-<slug>.mp4 + index.json
 *
 * Uses the exact same ClipEngine audiogram pipeline (renderAudiogramMp4File in src/clip-engine.ts),
 * verifies every MP4 with ffprobe + SHA-256, guards ZFS tank free space (>= MIN_FREE_GB),
 * and lets nixfm-archive-media.sh mirror every MP4 automatically to gdrive:NixFm (29 TB free).
 */

import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { cpus, hostname, loadavg } from 'node:os';
import { stationHasHeadroom } from '../src/maint-llm.ts';
import { renderAudiogramMp4File, type ClipRecord } from '../src/clip-engine.ts';

export interface Season2IndexEntry {
  code: string;
  filename: string;
  title: string;
  segmentId: string;
  durationSec: number;
  bytes: number;
  sha256: string;
  renderedAt: string;
  sourceKind: 'clip' | 'episode';
}

export interface RenderJob {
  kind: 'premiere-clip' | 'bookmark-clip' | 'season2-episode';
  priority: number;
  id: string;
  season2Code: string | null;
  jsonPath: string;
  mp3Path: string;
  artPath: string | null;
  outMp4Path: string;
  season2MirrorPath?: string;
  dateDir: string;
  title: string;
}

const SEASON2_CODE_RE = /(?:^|[-_])(?:station-nx|sub-nd)-(\d{3})(?:[-_.]|$)/i;
const SAFE_SLUG_RE = /[^a-z0-9]+/g;

export function extractSeason2Code(nameOrId: string): string | null {
  const s = String(nameOrId || '');
  const polar = /(?:^|[-_])polar-pl-(\d{4})(?:[-_.]|$)/i.exec(s);
  if (polar && Number(polar[1]) > 0 && Number(polar[1]) <= 4000) return 'PL-' + polar[1];
  const m = SEASON2_CODE_RE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 1 || n > 999) return null;
  const prefix = /sub-nd-/i.test(s) ? 'ND' : 'NX';
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

export function buildSeason2Mp4Filename(code: string, title: string): string {
  const cleanCode = code.toUpperCase();
  const stripped = String(title || '')
    .replace(/^SEASON\s*\d+\s*PREMIERE\s*\(Part\s*\d+\/\d+\)\s*:\s*/i, '')
    .trim();
  const slug = stripped
    .toLowerCase()
    .replace(SAFE_SLUG_RE, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  const fallbackSlug = cleanCode.startsWith('PL-') ? 'nix-pole-1' : cleanCode.startsWith('ND-') ? 'nix-deep-1' : 'station-nix1';
  return `${cleanCode}-${slug || fallbackSlug}.mp4`;
}

export async function getFreeSpaceGb(dirPath: string): Promise<number> {
  const sf = await statfs(dirPath);
  const availBytes = Number(sf.bavail) * Number(sf.bsize);
  return availBytes / (1024 ** 3);
}

export function isTankFreeSpaceSafe(freeGb: number, minFreeGb: number): boolean {
  return Number.isFinite(freeGb) && freeGb >= minFreeGb;
}

async function sha256File(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

async function probeMp4Valid(filePath: string): Promise<{ ok: boolean; durationSec: number; hasVideo: boolean; hasAudio: boolean }> {
  const proc = Bun.spawn(
    [
      'ffprobe',
      '-v', 'error',
      '-show_entries', 'stream=codec_type:format=duration',
      '-of', 'json',
      filePath,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) return { ok: false, durationSec: 0, hasVideo: false, hasAudio: false };
  try {
    const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string }>; format?: { duration?: string } };
    const streams = parsed.streams || [];
    const hasVideo = streams.some((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    const durationSec = Number.parseFloat(parsed.format?.duration || '0') || 0;
    return { ok: hasVideo && hasAudio && durationSec > 1, durationSec, hasVideo, hasAudio };
  } catch {
    return { ok: false, durationSec: 0, hasVideo: false, hasAudio: false };
  }
}

async function copyFileAtomic(src: string, dst: string): Promise<void> {
  await mkdir(dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    await copyFile(src, tmp);
    await rename(tmp, dst);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function fileExistsValid(path: string, minBytes = 16_384): Promise<boolean> {
  const st = await stat(path).catch(() => null);
  return Boolean(st && st.isFile() && st.size >= minBytes);
}

async function loadClipRecordFromJson(jsonPath: string, mp3Path: string): Promise<ClipRecord> {
  const raw = JSON.parse(await readFile(jsonPath, 'utf8')) as Record<string, any>;
  const stem = basename(jsonPath, '.json');
  const segmentId = String(raw.segmentId || raw.id || stem.replace(/^clip-/, ''));
  const clipId = String(raw.clipId || (stem.startsWith('clip-') ? stem : `clip-${segmentId}`));
  return {
    clipId,
    segmentId,
    title: String(raw.title || segmentId),
    subtitle: String(raw.subtitle || 'STATION NIX-1 · Low Earth Orbit · NixFM.com'),
    sourceUrl: String(raw.sourceUrl || ''),
    sourceLabel: String(raw.sourceLabel || ''),
    xHandle: typeof raw.xHandle === 'string' ? raw.xHandle : null,
    introBumperTitle: String(raw.introBumperTitle || ''),
    outroBumperTitle: String(raw.outroBumperTitle || ''),
    introSec: Number(raw.introSec || 0),
    segmentSec: Number(raw.segmentSec || raw.durationSec || 0),
    outroSec: Number(raw.outroSec || 0),
    durationSec: Number(raw.durationSec || 0),
    createdAt: String(raw.createdAt || new Date().toISOString()),
    artUrl: typeof raw.artUrl === 'string' ? raw.artUrl : undefined,
    hosts: Array.isArray(raw.hosts) ? raw.hosts : [],
    lines: Array.isArray(raw.lines) ? raw.lines : [],
    mp3Path,
  };
}

function findArtCandidate(artDir: string, segmentId: string, artUrl?: string): string | null {
  if (artUrl) {
    const m = /\/art\/([^/?#]+)/.exec(artUrl);
    if (m?.[1]) return join(artDir, m[1]);
  }
  return join(artDir, `${segmentId}.jpg`);
}

async function scanDateSubdirs(rootDir: string): Promise<Array<{ dateDir: string; file: string; fullPath: string }>> {
  const out: Array<{ dateDir: string; file: string; fullPath: string }> = [];
  const dates = await readdir(rootDir).catch(() => [] as string[]);
  for (const d of dates.sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const sub = join(rootDir, d);
    const files = await readdir(sub).catch(() => [] as string[]);
    for (const f of files.sort()) {
      out.push({ dateDir: d, file: f, fullPath: join(sub, f) });
    }
  }
  return out;
}

async function fetchLiveBookmarkIds(webUrl: string): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const res = await fetch(`${webUrl.replace(/\/+$/, '')}/api/bookmarks`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return ids;
    const data = (await res.json()) as { bookmarks?: Array<{ clipId?: string }> };
    for (const b of data.bookmarks || []) {
      if (b?.clipId) ids.add(String(b.clipId));
    }
  } catch {
    // Non-fatal: fallback scans archived clips directly
  }
  return ids;
}

export async function readSeason2Index(season2Dir: string): Promise<Record<string, Season2IndexEntry>> {
  const idxPath = join(season2Dir, 'index.json');
  try {
    const raw = JSON.parse(await readFile(idxPath, 'utf8')) as { episodes?: Record<string, Season2IndexEntry> };
    return raw?.episodes && typeof raw.episodes === 'object' ? raw.episodes : {};
  } catch {
    return {};
  }
}

async function writeSeason2Index(season2Dir: string, episodes: Record<string, Season2IndexEntry>): Promise<void> {
  await mkdir(season2Dir, { recursive: true });
  const sortedKeys = Object.keys(episodes).sort();
  const ordered: Record<string, Season2IndexEntry> = {};
  for (const k of sortedKeys) ordered[k] = episodes[k]!;
  const payload = JSON.stringify(
    {
      station: basename(season2Dir)==='season4-mp4s' ? 'NIX-POLE 1 (NIX/FM Season 4)' : 'STATION NIX-1 (NIX/FM Season 2)',
      totalUniqueRendered: sortedKeys.length,
      updatedAt: new Date().toISOString(),
      episodes: ordered,
    },
    null,
    2,
  );
  const idxPath = join(season2Dir, 'index.json');
  const tmp = `${idxPath}.${process.pid}.tmp`;
  await writeFile(tmp, payload + '\n');
  await rename(tmp, idxPath);
}

export async function planArchiveMp4Jobs(opts: {
  dstRoot: string;
  bookmarkIds: Set<string>;
  includeBookmarks?: boolean;
  includeSeason2?: boolean;
  premiereOnly?: boolean;
}): Promise<{
  jobs: RenderJob[];
  directSeason2Copies: Array<{ code: string; srcMp4: string; dstMp4: string; title: string; segmentId: string; durationSec: number }>;
  existingSeason2Codes: Set<string>;
}> {
  const { dstRoot, bookmarkIds } = opts;
  const includeBookmarks = opts.includeBookmarks ?? true;
  const includeSeason2 = opts.includeSeason2 ?? true;
  const premiereOnly = opts.premiereOnly ?? false;

  const clipsRoot = join(dstRoot, 'clips');
  const episodesRoot = join(dstRoot, 'episodes');
  const artDir = join(dstRoot, 'art');
  const season2Dir = join(dstRoot, 'season2-mp4s');

  const season4Dir = join(dstRoot, 'season4-mp4s');
  const episodeDir = (code:string) => code.startsWith('PL-') ? season4Dir : season2Dir;
  const existingSeason2Files = await readdir(season2Dir).catch(() => [] as string[]);
  const existingSeason2Codes = new Set<string>();
  for (const f of existingSeason2Files) {
    if (!f.endsWith('.mp4')) continue;
    const m = /^(N[XD]-\d{3})(?:-|\.mp4$)/i.exec(f);
    if (m && (await fileExistsValid(join(season2Dir, f)))) {
      existingSeason2Codes.add(m[1]!.toUpperCase());
    }
  }

  for (const f of await readdir(season4Dir).catch(() => [] as string[])) {
    const m = /^(PL-\d{4})(?:-|\.mp4)/i.exec(f);
    if (m && f.endsWith('.mp4') && await fileExistsValid(join(season4Dir,f))) existingSeason2Codes.add(m[1]!.toUpperCase());
  }

  const clipEntries = await scanDateSubdirs(clipsRoot);
  const clipMp4ById = new Map<string, string>();
  const clipJsonById = new Map<string, { dateDir: string; jsonPath: string; mp3Path: string }>();

  for (const e of clipEntries) {
    if (e.file.endsWith('.mp4') && !e.file.endsWith('-60s.mp4')) {
      const id = e.file.slice(0, -4);
      if (await fileExistsValid(e.fullPath)) clipMp4ById.set(id, e.fullPath);
    }
  }
  for (const e of clipEntries) {
    if (!e.file.endsWith('.json')) continue;
    const id = e.file.slice(0, -5);
    const mp3Path = join(dirname(e.fullPath), `${id}.mp3`);
    if (await fileExistsValid(mp3Path, 4096)) {
      clipJsonById.set(id, { dateDir: e.dateDir, jsonPath: e.fullPath, mp3Path });
    }
  }

  const jobs: RenderJob[] = [];
  const directSeason2Copies: Array<{ code: string; srcMp4: string; dstMp4: string; title: string; segmentId: string; durationSec: number }> = [];
  const plannedSeason2Codes = new Set<string>(existingSeason2Codes);

  // Pass 1 & 2: Bookmarked /library clips (Premiere NX-001..NX-010 first, then remaining bookmarks)
  if (includeBookmarks) {
    const targetIds = bookmarkIds.size > 0 ? Array.from(bookmarkIds) : Array.from(clipJsonById.keys());
    for (const clipId of targetIds) {
      const loc = clipJsonById.get(clipId);
      if (!loc) continue;
      const s2Code = extractSeason2Code(clipId);
      const isPremiere = Boolean(s2Code && Number(s2Code.slice(3)) <= 10);
      if (premiereOnly && !isPremiere) continue;

      let title = clipId;
      let artUrl: string | undefined;
      let segmentId = clipId.replace(/^clip-/, '');
      let durationSec = 0;
      try {
        const meta = JSON.parse(await readFile(loc.jsonPath, 'utf8')) as Record<string, any>;
        title = String(meta.title || clipId);
        artUrl = typeof meta.artUrl === 'string' ? meta.artUrl : undefined;
        segmentId = String(meta.segmentId || segmentId);
        durationSec = Number(meta.durationSec || 0);
      } catch {}

      const existingMp4 = clipMp4ById.get(clipId);
      if (existingMp4) {
        // Clip MP4 already exists; if it's a Season 2 episode not yet in season2-mp4s/, copy without re-rendering!
        if (includeSeason2 && s2Code && !plannedSeason2Codes.has(s2Code)) {
          plannedSeason2Codes.add(s2Code);
          directSeason2Copies.push({
            code: s2Code,
            srcMp4: existingMp4,
            dstMp4: join(episodeDir(s2Code), buildSeason2Mp4Filename(s2Code, title)),
            title,
            segmentId,
            durationSec,
          });
        }
        continue;
      }

      let season2MirrorPath: string | undefined;
      if (includeSeason2 && s2Code && !plannedSeason2Codes.has(s2Code)) {
        plannedSeason2Codes.add(s2Code);
        season2MirrorPath = join(episodeDir(s2Code), buildSeason2Mp4Filename(s2Code, title));
      }

      jobs.push({
        kind: isPremiere ? 'premiere-clip' : 'bookmark-clip',
        priority: isPremiere ? 10 + Number(s2Code!.slice(3)) : 100,
        id: clipId,
        season2Code: s2Code,
        jsonPath: loc.jsonPath,
        mp3Path: loc.mp3Path,
        artPath: findArtCandidate(artDir, segmentId, artUrl),
        outMp4Path: join(clipsRoot, loc.dateDir, `${clipId}.mp4`),
        season2MirrorPath,
        dateDir: loc.dateDir,
        title,
      });
    }
  }

  // Pass 3: Unique Season 2 episodes (NX-001..NX-500, strictly 1 canonical MP4 per code!)
  if (includeSeason2 && !premiereOnly) {
    const epEntries = await scanDateSubdirs(episodesRoot);
    const firstByCode = new Map<string, { dateDir: string; jsonPath: string; mp3Path: string; stem: string }>();
    for (const e of epEntries) {
      if (!e.file.endsWith('.json')) continue;
      const code = extractSeason2Code(e.file);
      if (!code || plannedSeason2Codes.has(code) || firstByCode.has(code)) continue;
      const stem = e.file.slice(0, -5);
      const mp3Path = join(dirname(e.fullPath), `${stem}.mp3`);
      if (!(await fileExistsValid(mp3Path, 4096))) continue;
      firstByCode.set(code, { dateDir: e.dateDir, jsonPath: e.fullPath, mp3Path, stem });
    }

    for (const code of Array.from(firstByCode.keys()).sort()) {
      const loc = firstByCode.get(code)!;
      let title = code;
      let artUrl: string | undefined;
      let segmentId = loc.stem;
      try {
        const meta = JSON.parse(await readFile(loc.jsonPath, 'utf8')) as Record<string, any>;
        title = String(meta.title || code);
        artUrl = typeof meta.artUrl === 'string' ? meta.artUrl : undefined;
        segmentId = String(meta.id || loc.stem);
      } catch {}

      plannedSeason2Codes.add(code);
      jobs.push({
        kind: 'season2-episode',
        priority: 200 + Number(code.slice(3)),
        id: segmentId,
        season2Code: code,
        jsonPath: loc.jsonPath,
        mp3Path: loc.mp3Path,
        artPath: findArtCandidate(artDir, segmentId, artUrl),
        outMp4Path: join(episodeDir(code), buildSeason2Mp4Filename(code, title)),
        dateDir: loc.dateDir,
        title,
      });
    }
  }

  jobs.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  return { jobs, directSeason2Copies, existingSeason2Codes };
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  let maxPerRun = 0; // 0 = unlimited
  let concurrency = 2;
  let minFreeGb = Number(process.env.NIXFM_MIN_FREE_GB || '25');
  let dstRoot = process.env.DST_ROOT || '/home/pi/nas/NixFm';
  let webUrl = process.env.NIXFM_WEB_URL || 'http://10.0.0.46:7700';
  let dryRun = false;
  let premiereOnly = false;
  let bookmarksOnly = false;
  let season2Only = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--max' && args[i + 1]) maxPerRun = Math.max(0, Number(args[++i]) || 0);
    else if (a === '--concurrency' && args[i + 1]) concurrency = Math.max(1, Math.min(6, Number(args[++i]) || 2));
    else if (a === '--min-free-gb' && args[i + 1]) minFreeGb = Math.max(5, Number(args[++i]) || 25);
    else if (a === '--dst' && args[i + 1]) dstRoot = args[++i]!;
    else if (a === '--web-url' && args[i + 1]) webUrl = args[++i]!;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--premiere-only') premiereOnly = true;
    else if (a === '--bookmarks-only') bookmarksOnly = true;
    else if (a === '--season2-only') season2Only = true;
  }

  const freeGb = await getFreeSpaceGb(dstRoot);
  if (!isTankFreeSpaceSafe(freeGb, minFreeGb)) {
    console.warn(
      `[nixfm-mp4-archive] WARNING: NAS free space ${freeGb.toFixed(1)} GB < safety floor ${minFreeGb} GB; skipping MP4 renders to protect tank!`,
    );
    return;
  }

  const season2Dir = join(dstRoot, 'season2-mp4s');
  const manifestPath = join(dstRoot, 'archive-manifest.jsonl');
  const tmpDir = '/tmp/nixfm-archive-mp4-work';
  await mkdir(season2Dir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });

  const bookmarkIds = season2Only ? new Set<string>() : await fetchLiveBookmarkIds(webUrl);
  const { jobs, directSeason2Copies, existingSeason2Codes } = await planArchiveMp4Jobs({
    dstRoot,
    bookmarkIds,
    includeBookmarks: !season2Only,
    includeSeason2: !bookmarksOnly,
    premiereOnly,
  });

  const s2Index = await readSeason2Index(season2Dir);
  const season4Dir = join(dstRoot,'season4-mp4s');
  const polarIndex = await readSeason2Index(season4Dir);
  const dirty = new Set<string>();
  function indexFor(code:string) {
    const polar = code.startsWith('PL-');
    dirty.add(polar ? season4Dir : season2Dir);
    return polar ? polarIndex : s2Index;
  }

  // Instant zero-encode copies for Season 2 clips that already have an .mp4 in clips/
  for (const cp of directSeason2Copies) {
    if (dryRun) {
      console.log(`[nixfm-mp4-archive] DRY-RUN copy ${cp.code} -> ${basename(cp.dstMp4)}`);
      continue;
    }
    await copyFileAtomic(cp.srcMp4, cp.dstMp4);
    const st = await stat(cp.dstMp4);
    const sha = await sha256File(cp.dstMp4);
    indexFor(cp.code)[cp.code] = {
      code: cp.code,
      filename: basename(cp.dstMp4),
      title: cp.title,
      segmentId: cp.segmentId,
      durationSec: cp.durationSec,
      bytes: st.size,
      sha256: sha,
      renderedAt: new Date().toISOString(),
      sourceKind: 'clip',
    };
    console.log(`[nixfm-mp4-archive] synced existing MP4 ${cp.code} -> ${basename(dirname(cp.dstMp4))}/${basename(cp.dstMp4)} (${(st.size / 1048576).toFixed(1)} MB)`);
  }

  const batch = maxPerRun > 0 ? jobs.slice(0, maxPerRun) : jobs;
  console.log(
    `[nixfm-mp4-archive] plan: ${batch.length}/${jobs.length} MP4 job(s) to render (${directSeason2Copies.length} direct copies, ${existingSeason2Codes.size} unique Season 2 MP4s already archived, NAS free=${freeGb.toFixed(1)} GB)`,
  );

  if (dryRun) {
    for (const j of batch) {
      console.log(`  [DRY-RUN] [${j.kind}] ${j.season2Code || j.id} -> ${j.outMp4Path}`);
    }
    return;
  }

  let completed = 0;
  let failed = 0;
  let totalBytes = 0;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const idx = cursor++;
      const job = batch[idx];
      if (!job) return;

      // Backup still runs when playout or the scheduled review needs CPU.
      if (process.env.NIXFM_LOCAL_STATE === '1') {
        const mem = await readFile('/proc/meminfo', 'utf8');
        const review = Bun.spawnSync(['systemctl', 'show', '-p', 'ActiveState', '--value', 'nixfm-maint-batch.service']);
        // Load is VM-wide. availableParallelism() counts this service's
        // fractional CPU quota as one core even on a four-core station.
        if (!review.success || !['inactive', 'failed'].includes(review.stdout.toString().trim())
          || !stationHasHeadroom(hostname(), mem, loadavg()[0]!, cpus().length)) {
          console.log('[nixfm-mp4-archive] Deferring pending renders until the station has headroom');
          return;
        }
      }
      // Re-check tank free space before every single render!
      const curFreeGb = await getFreeSpaceGb(dstRoot).catch(() => 0);
      if (!isTankFreeSpaceSafe(curFreeGb, minFreeGb)) {
        console.warn(`[nixfm-mp4-archive] stopping worker: NAS free space dropped to ${curFreeGb.toFixed(1)} GB (< ${minFreeGb} GB)`);
        return;
      }

      try {
        const clip = await loadClipRecordFromJson(job.jsonPath, job.mp3Path);
        const t0 = Date.now();
        const { bytes, durationSec } = await renderAudiogramMp4File({
          clip,
          artPath: job.artPath,
          outMp4Path: job.outMp4Path,
          tmpDir,
          threads: process.env.NIXFM_LOCAL_STATE === '1' ? 1 : 3,
          niceLevel: 15,
        });

        const probe = await probeMp4Valid(job.outMp4Path);
        if (!probe.ok) {
          await rm(job.outMp4Path, { force: true }).catch(() => {});
          throw new Error(`ffprobe validation failed (video=${probe.hasVideo} audio=${probe.hasAudio} dur=${probe.durationSec})`);
        }

        const sha = await sha256File(job.outMp4Path);
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        totalBytes += bytes;
        completed += 1;

        await appendFile(
          manifestPath,
          JSON.stringify({
            archivedAt: new Date().toISOString(),
            kind: job.kind === 'season2-episode' ? 'season2-mp4-rendered' : 'clip-mp4-rendered',
            code: job.season2Code,
            date: job.dateDir,
            file: basename(job.outMp4Path),
            bytes,
            durationSec: Number(probe.durationSec.toFixed(1)),
            sha256: sha,
            nasPath: job.outMp4Path,
          }) + '\n',
        );

        if (job.season2MirrorPath && job.season2Code) {
          await copyFileAtomic(job.outMp4Path, job.season2MirrorPath);
          indexFor(job.season2Code)[job.season2Code] = {
            code: job.season2Code,
            filename: basename(job.season2MirrorPath),
            title: job.title,
            segmentId: clip.segmentId,
            durationSec: Number(probe.durationSec.toFixed(1)),
            bytes,
            sha256: sha,
            renderedAt: new Date().toISOString(),
            sourceKind: 'clip',
          };
        } else if (job.kind === 'season2-episode' && job.season2Code) {
          indexFor(job.season2Code)[job.season2Code] = {
            code: job.season2Code,
            filename: basename(job.outMp4Path),
            title: job.title,
            segmentId: clip.segmentId,
            durationSec: Number(probe.durationSec.toFixed(1)),
            bytes,
            sha256: sha,
            renderedAt: new Date().toISOString(),
            sourceKind: 'episode',
          };
        }

        console.log(
          `[nixfm-mp4-archive] OK [${completed}/${batch.length}] [${job.kind}] ${job.season2Code || job.id} -> ${basename(job.outMp4Path)} (${(bytes / 1048576).toFixed(1)} MB, ${durationSec.toFixed(1)}s, rendered in ${elapsed}s)`,
        );
      } catch (err) {
        failed += 1;
        console.error(`[nixfm-mp4-archive] ERROR ${job.id}: ${(err as Error).message}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, batch.length)) }, () => worker()));

  for (const dir of dirty) await writeSeason2Index(dir, dir===season4Dir ? polarIndex : s2Index);

  const endFreeGb = await getFreeSpaceGb(dstRoot).catch(() => freeGb);
  console.log(
    `[nixfm-mp4-archive] done: rendered=${completed}, failed=${failed}, copied=${directSeason2Copies.length}, added=${(totalBytes / 1048576).toFixed(1)} MB, uniqueSeason2Total=${Object.keys(s2Index).length}, NAS free=${endFreeGb.toFixed(1)} GB`,
  );
  if (failed > 0 && completed === 0) process.exitCode = 1;
}

if (import.meta.main) {
  await runCli();
}
