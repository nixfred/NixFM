// Sequential Official Omarchy Radio Bumper Catalog (Countdown #1..33 + B-Sides #1..69).
// Plays every clean track in strict order before wrapping back to #1.

import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bsideCoverId, bumperCoverId } from './segment-art.ts';

export const CH1_BUMPER_EXCLUDED_TRACK_NUMS = new Set<number>([6, 30]);
export const CH1_BUMPER_EXCLUDED_TITLE_RE = /\b(prodimarchy|fucking\s+fork\s+o\s*clock)\b/i;

export interface OmarchyBumperTrack {
  title: string;
  artist: string;
  file: string;
  fullPath: string;
  order: number;
  coverId: string;
  /** Seconds to skip at file start (e.g. CH 2 B-Side spoken intro) before pure music begins. */
  songStartOffsetSec: number;
  sourceCollection: 'countdown' | 'bsides';
}

interface PlaylistEntry {
  title: string;
  artist: string;
  file: string;
  explicit?: boolean;
}

interface BsideManifestEntry {
  bside: number;
  title: string;
  artist: string;
  explicit?: boolean;
  episodeFile?: string;
  introDurationSec?: number;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function loadOmarchyBumperTracks(
  musicDir: string,
  ch2Dir: string,
): Promise<OmarchyBumperTrack[]> {
  const found: OmarchyBumperTrack[] = [];

  // 1. Official 33 Countdown MP3s in musicDir
  try {
    const raw = await readFile(join(musicDir, 'playlist.json'), 'utf8');
    const parsed = JSON.parse(raw) as { tracks?: PlaylistEntry[] };
    const playlist = Array.isArray(parsed.tracks) ? parsed.tracks : [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.name.toLowerCase().endsWith('.mp3')) {
          const numMatch = /^(\d{1,3})\s+/.exec(e.name);
          const trackNum = numMatch ? Number(numMatch[1]) : 0;
          const byNum = trackNum >= 1 && trackNum <= playlist.length ? playlist[trackNum - 1] : undefined;
          const cleanStem = e.name.replace(/^\d+\s+/, '').replace(/\.mp3$/i, '').toLowerCase();
          const m =
            byNum ||
            playlist.find((t) => t.title.toLowerCase().replace(/[<>:"/\\|?*]/g, '-') === cleanStem);
          const title = m?.title || e.name.replace(/^\d+\s+/, '').replace(/\.mp3$/i, '');
          if (m?.explicit || CH1_BUMPER_EXCLUDED_TRACK_NUMS.has(trackNum) || CH1_BUMPER_EXCLUDED_TITLE_RE.test(title)) {
            continue;
          }
          const order = trackNum >= 1 ? trackNum : 999;
          found.push({
            title,
            artist: m?.artist || 'Omarchy Community',
            file: e.name,
            fullPath: full,
            order,
            coverId: bumperCoverId(order),
            songStartOffsetSec: 0,
            sourceCollection: 'countdown',
          });
        }
      }
    };
    await walk(musicDir);
  } catch {}

  // 2. Official B-Sides ("Beyond the 33") in ch2Dir/bsides-manifest.json
  try {
    const bRaw = await readFile(join(ch2Dir, 'bsides-manifest.json'), 'utf8');
    const bParsed = JSON.parse(bRaw) as {
      bsidesOrder?: number[];
      tracks?: BsideManifestEntry[];
    };
    const bTracks = Array.isArray(bParsed.tracks) ? bParsed.tracks : [];
    const byNum = new Map<number, BsideManifestEntry>();
    for (const t of bTracks) {
      if (typeof t?.bside === 'number') byNum.set(t.bside, t);
    }
    const orderedNums =
      Array.isArray(bParsed.bsidesOrder) && bParsed.bsidesOrder.length
        ? bParsed.bsidesOrder
        : bTracks.map((t) => t.bside);
    const seenBside = new Set<number>();
    for (const num of orderedNums) {
      if (seenBside.has(num)) continue;
      seenBside.add(num);
      const t = byNum.get(num);
      if (!t || t.explicit || CH1_BUMPER_EXCLUDED_TITLE_RE.test(String(t.title || ''))) {
        continue;
      }
      const relPath = t.episodeFile || `episodes/bside-${String(t.bside).padStart(2, '0')}.mp3`;
      const fullPath = join(ch2Dir, relPath);
      if (!(await fileExists(fullPath))) continue;
      const introSec = Math.max(0, Number(t.introDurationSec || 0));
      found.push({
        title: t.title,
        artist: t.artist || 'Omarchy Community',
        file: relPath,
        fullPath,
        order: 1000 + t.bside,
        coverId: bsideCoverId(t.bside),
        songStartOffsetSec: introSec > 0 ? Number((introSec + 0.5).toFixed(2)) : 0,
        sourceCollection: 'bsides',
      });
    }
  } catch {}

  found.sort((a, b) => a.order - b.order || a.file.localeCompare(b.file, undefined, { numeric: true }));
  return found;
}

export function computeBumperSeekStart(
  track: Pick<OmarchyBumperTrack, 'songStartOffsetSec'>,
  totalDur: number,
  seconds: number,
  randFn: () => number = Math.random,
): number {
  const base = Math.max(0, Number(track.songStartOffsetSec || 0));
  const maxSongOffset = Math.max(0, totalDur - base - seconds - 5);
  const hookOffset =
    maxSongOffset > 25 ? 25 + Math.floor(randFn() * Math.min(30, maxSongOffset - 25)) : 0;
  return Number((base + hookOffset).toFixed(2));
}

export function normalizeArtistKey(artist: string): string {
  return String(artist || 'unknown').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function canonicalBumperTrackKey(track: Pick<OmarchyBumperTrack, 'coverId' | 'title' | 'artist'>): string {
  return (
    String(track.coverId || '').trim().toLowerCase() ||
    `${String(track.title || '').trim().toLowerCase()}::${normalizeArtistKey(track.artist)}`
  );
}

/**
 * Deterministically spreads tracks across artists and mixes Countdown + B-Sides evenly
 * so listeners NEVER hear 3-6 back-to-back songs by the same artist (e.g. Daniel Brynych,
 * simoz, Rex Suit) or loop a single sub-collection block.
 */
export function interleaveBumperTracks<T extends Pick<OmarchyBumperTrack, 'artist' | 'title' | 'coverId' | 'sourceCollection'>>(
  tracks: readonly T[],
): T[] {
  if (tracks.length <= 2) return [...tracks];
  const buckets = new Map<string, T[]>();
  for (const t of tracks) {
    const key = normalizeArtistKey(t.artist);
    const list = buckets.get(key) || [];
    list.push(t);
    buckets.set(key, list);
  }
  // Round-robin largest artist buckets first with a greedy last-artist avoidance check
  const out: T[] = [];
  let lastArtist = '';
  let lastCollection = '';
  const remaining = [...buckets.entries()];

  while (out.length < tracks.length) {
    remaining.sort((a, b) => {
      const aCount = a[1].length;
      const bCount = b[1].length;
      if (aCount === 0 && bCount === 0) return 0;
      if (aCount === 0) return 1;
      if (bCount === 0) return -1;
      const aSameArtist = a[0] === lastArtist ? 1 : 0;
      const bSameArtist = b[0] === lastArtist ? 1 : 0;
      if (aSameArtist !== bSameArtist) return aSameArtist - bSameArtist;
      if (bCount !== aCount) return bCount - aCount;
      const aDiffCol = a[1][0]?.sourceCollection !== lastCollection ? 0 : 1;
      const bDiffCol = b[1][0]?.sourceCollection !== lastCollection ? 0 : 1;
      if (aDiffCol !== bDiffCol) return aDiffCol - bDiffCol;
      return a[0].localeCompare(b[0]);
    });
    const best = remaining[0];
    if (!best || best[1].length === 0) break;
    const picked = best[1].shift()!;
    out.push(picked);
    lastArtist = best[0];
    lastCollection = picked.sourceCollection;
  }
  return out;
}

export interface SharedMusicHistoryEntry {
  key: string;
  title: string;
  artist: string;
  lane: 'bumper' | 'buffer';
  at: string;
}

export async function readSharedMusicHistory(stateDir: string): Promise<SharedMusicHistoryEntry[]> {
  try {
    const raw = await readFile(join(stateDir, 'music-played-history.json'), 'utf8');
    const parsed = JSON.parse(raw) as { entries?: SharedMusicHistoryEntry[] };
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

export async function recordSharedMusicPlay(
  stateDir: string,
  entry: Omit<SharedMusicHistoryEntry, 'at'>,
  maxEntries = 96,
): Promise<void> {
  const path = join(stateDir, 'music-played-history.json');
  const existing = await readSharedMusicHistory(stateDir);
  const next: SharedMusicHistoryEntry[] = [
    ...existing.filter((e) => e.key !== entry.key),
    { ...entry, at: new Date().toISOString() },
  ].slice(-maxEntries);
  await mkdir(dirname(path), { recursive: true }).catch(() => {});
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), entries: next }, null, 2) + '\n', 'utf8');
  await rename(tmp, path);
}

/**
 * Picks the next track from `tracks` starting at `cursor` that has NOT played in the
 * shared recent window (across BOTH 12s bumpers and full buffer songs) and avoids repeating
 * the immediately previous artist.
 */
export function pickNextNonRepeatingBumper<T extends Pick<OmarchyBumperTrack, 'coverId' | 'title' | 'artist'>>(
  tracks: readonly T[],
  cursor: number,
  recentHistory: readonly Pick<SharedMusicHistoryEntry, 'key' | 'artist'>[],
  opts: { noRepeatWindow?: number; protectedKeys?: ReadonlySet<string> } = {},
): { track: T; pickedIndex: number; nextCursor: number } {
  const n = tracks.length;
  if (n === 0) throw new Error('No bumper tracks available');
  const win = Math.min(Math.max(1, opts.noRepeatWindow ?? Math.floor(n * 0.65)), Math.max(1, n - 1));
  const recentSlice = recentHistory.slice(-win);
  const recentKeys = new Set(recentSlice.map((e) => e.key));
  for (const key of opts.protectedKeys ?? []) recentKeys.add(key);
  const lastArtist = recentHistory.length > 0 ? normalizeArtistKey(recentHistory[recentHistory.length - 1]!.artist) : '';
  const start = ((Math.floor(cursor) % n) + n) % n;

  // Pass 1: Not in recent window AND different artist from immediately preceding song
  for (let off = 0; off < n; off++) {
    const idx = (start + off) % n;
    const t = tracks[idx]!;
    if (!recentKeys.has(canonicalBumperTrackKey(t)) && normalizeArtistKey(t.artist) !== lastArtist) {
      return { track: t, pickedIndex: idx, nextCursor: (idx + 1) % n };
    }
  }
  // Pass 2: Not in recent window (any artist)
  for (let off = 0; off < n; off++) {
    const idx = (start + off) % n;
    const t = tracks[idx]!;
    if (!recentKeys.has(canonicalBumperTrackKey(t))) {
      return { track: t, pickedIndex: idx, nextCursor: (idx + 1) % n };
    }
  }
  // A busy reserve can fill the soft cooldown. Keep the short breaks
  // protected even then, and choose the oldest eligible full song.
  if (opts.protectedKeys?.size) {
    const age = new Map(recentSlice.map((e,i) => [e.key,i]));
    let best = -1, oldest = Infinity;
    for (let idx = 0; idx < n; idx++) {
      const key = canonicalBumperTrackKey(tracks[idx]!);
      const at = age.get(key) ?? -1;
      if (!opts.protectedKeys.has(key) && at < oldest) { best = idx; oldest = at; }
    }
    if (best >= 0) return { track:tracks[best]!, pickedIndex:best, nextCursor:(best+1)%n };
  }
  // Tiny or legacy catalogues still keep the station on air.
  return { track: tracks[start]!, pickedIndex: start, nextCursor: (start + 1) % n };
}

// The full-song reserve has its own cursor. A prefetch on that lane is not
// a short break, and must never advance, skip or reorder one of these slots.
export interface BreakIndex {
  cursor: number;
  order?: string[];
  seq?: number;
}

export function breakSeconds(requested: number) {
  // Leave room for MP3 framing at 44.1 kHz.
  return Math.max(8, Math.min(11.94, Number.isFinite(requested) ? requested : 10));
}

export function resumeBreaks(
  catalogue: readonly OmarchyBumperTrack[],
  saved: Partial<BreakIndex>,
  published: readonly {seq: number; title: string; id: string}[],
) {
  const byKey = new Map(catalogue.map(t => [canonicalBumperTrackKey(t), t]));
  const ordered = interleaveBumperTracks([...byKey.values()]);
  const n = ordered.length;
  if (!n) return { tracks: ordered, cursor: 0 };
  const cursor = Number.isSafeInteger(saved.cursor) ? ((saved.cursor! % n) + n) % n : 0;
  const byTitle = new Map(ordered.map(t => [t.title + ' — ' + t.artist, canonicalBumperTrackKey(t)]));
  const recent = published.filter(e => /^\d+-bumper-\d+$/.test(e.id) && byTitle.has(e.title))
    .sort((a,b) => a.seq - b.seq);
  const last = recent.at(-1);
  const keys = Array.isArray(saved.order) ? saved.order : [];
  if (keys.length === n && new Set(keys).size === n && keys.every(k => byKey.has(k))) {
    // A process may exit between publishing the queue JSON and writing the
    // index. The published song wins in that case, even before it goes on air.
    const recovered = last && last.seq > (saved.seq ?? -1)
      ? (keys.indexOf(byTitle.get(last.title)!) + 1) % n : cursor;
    return { tracks: keys.map(k => byKey.get(k)!), cursor: recovered };
  }

  // Migrate the old windowed picker or a changed library once. Keep the most
  // recent distinct breaks at the back so the switch itself cannot replay them.
  const played = new Set<string>();
  for (const entry of recent) {
    const key = byTitle.get(entry.title)!;
    played.delete(key);
    played.add(key);
  }
  const fromCursor = ordered.slice(cursor).concat(ordered.slice(0, cursor));
  const upcoming = fromCursor.filter(t => !played.has(canonicalBumperTrackKey(t)))
    .concat([...played].map(k => byKey.get(k)!));
  return { tracks: upcoming.slice(n - cursor).concat(upcoming.slice(0, n - cursor)), cursor };
}

// The reserve may be prefetched well before it plays. Keep a wide margin
// on both sides of the producer's cursor, including across the 97 -> 1 wrap.
export function nearbyBreaks(index: Partial<BreakIndex>): Set<string> {
  const held = new Set<string>();
  if (!Array.isArray(index?.order) || !Number.isSafeInteger(index.cursor)) return held;
  const n = index.order.length;
  const radius = Math.min(16, Math.floor((n - 1) / 2));
  for (let offset = -radius; offset < radius; offset++) {
    held.add(index.order[((index.cursor! + offset) % n + n) % n]!);
  }
  return held;
}

export function reserveMatches(track: Pick<OmarchyBumperTrack, 'title' | 'artist'>,
  now: {segment?: {id:string; title:string}; precedingReserve?:string} | null) {
  const title = track.title + ' — ' + track.artist;
  return now?.segment?.id?.startsWith('buffer-song-') ? now.segment.title === title
    : now?.precedingReserve === title;
}
