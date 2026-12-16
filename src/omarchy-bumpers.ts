// Sequential Official Omarchy Radio Bumper Catalog (Countdown #1..33 + B-Sides #1..69).
// Plays every clean track in strict order before wrapping back to #1.

import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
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
