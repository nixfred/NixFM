/**
 * NIX/FM Channel 2: Official Omarchy Radio - Behind the Music (33 -> 1 Countdown)
 * + Rotation 2: NIX/FM B-SIDES (Beyond the 33 - 69 community tracks)
 * Hosted by DJ nixfred (ElevenLabs v4 cloned voice).
 *
 * Dual-purpose module:
 *  1. Pure helpers imported by src/server.ts to compute live CH 2 state, two-rotation schedule,
 *     and share/download URLs with zero CPU overhead.
 *  2. Standalone 24/7 broadcaster daemon (`bun run src/omarchy-ch2.ts`) that streams the
 *     pre-mastered 192k 44.1kHz stereo loop straight to Icecast /omarchy.mp3 using FFmpeg
 *     `-c:a copy` (~0.3% CPU, 0% GPU) and tracks exact millisecond position from `out_time_us`.
 */

import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stationPage } from './station-links.ts';

export type Ch2Rotation = 'countdown' | 'bsides';
export type Ch2BlockId = 'bsides-1' | 'countdown-1' | 'bsides-2' | 'countdown-2';

export interface Ch2ManifestTrack {
  track: number;
  milestone: string | null;
  title: string;
  artist: string;
  theme: string;
  style: string;
  explicit: boolean;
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
}

export interface Ch2ManifestSweeper {
  id: string;
  title: string;
  file: string;
  durationSec: number;
  captionText: string;
}

export interface Ch2Manifest {
  version: number;
  builtAt: string;
  voiceName: string;
  modelId: string;
  countdownOrder: number[];
  sweeperAfterTracks: Record<string, string>;
  opener: {
    id: string;
    title: string;
    file: string;
    durationSec: number;
    mp3Bytes: number;
    captionText: string;
  };
  sweepers: Ch2ManifestSweeper[];
  tracks: Ch2ManifestTrack[];
}

export interface Ch2BsideManifestTrack {
  bside: number;
  milestone: string | null;
  title: string;
  artist: string;
  xHandle?: string | null;
  xStatusId?: string | null;
  pr?: number | null;
  theme: string;
  style: string;
  explicit: boolean;
  spokenStart?: boolean;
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
}

export interface Ch2BsidesManifest {
  version: number;
  rotation: 'bsides';
  rotationName?: string;
  builtAt: string;
  voiceName: string;
  modelId: string;
  bsidesOrder: number[];
  sweeperAfterBsides: Record<string, string>;
  opener: {
    id: string;
    title: string;
    file: string;
    durationSec: number;
    mp3Bytes: number;
    captionText: string;
  };
  sweepers: Ch2ManifestSweeper[];
  tracks: Ch2BsideManifestTrack[];
}

export interface Ch2LoreTrack {
  track: number;
  title: string;
  artist: string;
  xHandle?: string | null;
  creatorBio: string;
  creatorLinks: string[];
  theme: string;
  style: string;
  origin: string;
  backstory: string;
  lyricHighlight: string;
  djHook: string;
  explicit: boolean;
  coverUrl: string;
}

export interface Ch2BsideLoreTrack {
  bside: number;
  title: string;
  artist: string;
  xHandle?: string | null;
  xStatusId?: string | null;
  pr?: number | null;
  spokenStart?: boolean;
  creatorBio: string;
  creatorLinks: string[];
  theme: string;
  style: string;
  origin: string;
  backstory: string;
  lyricHighlight: string;
  djHook: string;
  explicit: boolean;
  coverUrl: string;
}

export interface Ch2ScheduleItem {
  index: number;
  rotation: Ch2Rotation;
  block: Ch2BlockId;
  kind: 'opener' | 'track' | 'sweeper';
  id: string;
  track: number | null;
  bside: number | null;
  milestone: string | null;
  title: string;
  artist: string;
  file: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  introDurationSec: number;
  captionText: string;
}

export interface Ch2ClockState {
  running: boolean;
  updatedAtMs: number;
  outTimeSec: number;
  cycleDurationSec: number;
  rotationCount: number;
  streamUrl?: string;
}

export function safeTrackNumber(raw: string | number | null | undefined): number | null {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  return n >= 1 && n <= 33 ? n : null;
}

export function safeBsideNumber(raw: string | number | null | undefined): number | null {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  return n >= 1 && n <= 99 ? n : null;
}

export function trackSlug(track: number, title: string): string {
  const pad = String(track).padStart(2, '0');
  const clean = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `nixfm-omarchy-${pad}-${clean || 'track'}`;
}

export function bsideSlug(bside: number, title: string): string {
  const pad = String(bside).padStart(2, '0');
  const clean = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `nixfm-omarchy-bside-${pad}-${clean || 'track'}`;
}

export function extractTrackXHandle(track: { xHandle?: string | null; creatorBio?: string; creatorLinks?: string[] }): string | null {
  const explicit = String(track.xHandle || '').trim().replace(/^@+/, '');
  if (/^[A-Za-z0-9_]{1,25}$/.test(explicit) && explicit.toLowerCase() !== 'nixfred') return explicit;
  for (const link of track.creatorLinks || []) {
    const lm = /^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,25})(?:\/|$|\?)/i.exec(String(link || '').trim());
    if (lm?.[1] && !['nixfred', 'i', 'intent', 'share', 'home'].includes(lm[1].toLowerCase())) return lm[1];
  }
  const bio = String(track.creatorBio || '');
  const m =
    /(?:GitHub\/X|X(?:\s+handle)?|Twitter)\s*@([A-Za-z0-9_]{2,25})\b/i.exec(bio) ||
    /x\.com\/([A-Za-z0-9_]{2,25})\b/i.exec(bio) ||
    /GitHub\s+@[A-Za-z0-9_-]+\s*\/\s*@([A-Za-z0-9_]{2,25})\b/i.exec(bio);
  if (m?.[1] && m[1].toLowerCase() !== 'nixfred') return m[1];
  return null;
}

export function extractXStatusId(raw?: { xStatusId?: string | null; creatorLinks?: string[] } | null): string | null {
  const direct = String(raw?.xStatusId || '').trim();
  if (/^\d{10,25}$/.test(direct)) return direct;
  for (const link of raw?.creatorLinks || []) {
    const m = /^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]+\/status(?:es)?\/(\d{10,25})\b/i.exec(String(link || '').trim());
    if (m?.[1]) return m[1];
  }
  return null;
}

export function buildCh2TrackXShareUrl(
  track: { track: number; title: string; artist: string; xHandle?: string | null; creatorBio?: string; creatorLinks?: string[] },
  publicOrigin: string,
  totalTracks = 33,
): string {
  const pad = String(track.track).padStart(2, '0');
  const shareLink = stationPage(true, track.track, null, publicOrigin);
  const xHandle = extractTrackXHandle(track);
  const artistCredit = xHandle ? `${track.artist} (@${xHandle})` : track.artist;
  const text = `Listening to #${pad} "${track.title}" by ${artistCredit} on NIX/FM Channel 2: Official Omarchy Radio Behind the Music (hosted by @nixfred)! Full ${totalTracks} to 1 countdown + free MP4 downloads:\n\n${shareLink}`;
  const statusId = extractXStatusId(track);
  if (statusId) {
    return `https://x.com/intent/tweet?in_reply_to=${encodeURIComponent(statusId)}&text=${encodeURIComponent(text)}`;
  }
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

export function buildCh2BsideXShareUrl(
  track: { bside: number; title: string; artist: string; xHandle?: string | null; xStatusId?: string | null; creatorBio?: string; creatorLinks?: string[] },
  publicOrigin: string,
  totalBsides = 69,
): string {
  const pad = String(track.bside).padStart(2, '0');
  const shareLink = stationPage(true, null, track.bside, publicOrigin);
  const xHandle = extractTrackXHandle(track);
  const statusId = extractXStatusId(track);
  const artistCredit = xHandle ? `${track.artist} (@${xHandle})` : track.artist;
  if (statusId) {
    const replyText = `Spinning "${track.title}" right now on NIX/FM Channel 2 B-SIDES (B-Side #${pad} of ${totalBsides}, hosted by @nixfred) with a custom DJ intro & free 1280x720 MP4 download!\n\n${shareLink}`;
    return `https://x.com/intent/tweet?in_reply_to=${encodeURIComponent(statusId)}&text=${encodeURIComponent(replyText)}`;
  }
  const text = `Spinning B-Side #${pad} "${track.title}" by ${artistCredit} on NIX/FM Channel 2 B-SIDES: Beyond the 33 (hosted by @nixfred)! All ${totalBsides} community tracks + free MP4 downloads:\n\n${shareLink}`;
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

export function buildCountdownSchedule(
  manifest: Ch2Manifest,
  bsidesManifest?: Ch2BsidesManifest | null,
): {
  items: Ch2ScheduleItem[];
  totalDurationSec: number;
  countdownDurationSec: number;
  bsidesDurationSec: number;
} {
  const trackByNum = new Map<number, Ch2ManifestTrack>(manifest.tracks.map((t) => [t.track, t]));
  const sweeperById = new Map<string, Ch2ManifestSweeper>(manifest.sweepers.map((s) => [s.id, s]));

  const items: Ch2ScheduleItem[] = [];
  let cursor = 0;
  let countdownDurationSec = 0;
  let bsidesDurationSec = 0;

  const appendCountdownBlock = (block: 'countdown-1' | 'countdown-2'): void => {
    const startCursor = cursor;
    const opDur = Math.max(1, Number(manifest.opener.durationSec) || 35);
    items.push({
      index: items.length,
      rotation: 'countdown',
      block,
      kind: 'opener',
      id: manifest.opener.id,
      track: null,
      bside: null,
      milestone: 'COUNTDOWN OPENER',
      title: manifest.opener.title,
      artist: 'DJ nixfred',
      file: manifest.opener.file,
      startSec: cursor,
      endSec: cursor + opDur,
      durationSec: opDur,
      introDurationSec: opDur,
      captionText: manifest.opener.captionText,
    });
    cursor += opDur;

    for (const num of manifest.countdownOrder) {
      const tr = trackByNum.get(num);
      if (!tr) continue;
      const dur = Math.max(1, Number(tr.totalDurationSec) || 180);
      items.push({
        index: items.length,
        rotation: 'countdown',
        block,
        kind: 'track',
        id: `track-${String(num).padStart(2, '0')}`,
        track: num,
        bside: null,
        milestone: tr.milestone,
        title: tr.title,
        artist: tr.artist,
        file: tr.episodeFile,
        startSec: cursor,
        endSec: cursor + dur,
        durationSec: dur,
        introDurationSec: Math.min(dur, Math.max(0, Number(tr.introDurationSec) || 0)),
        captionText: tr.captionText,
      });
      cursor += dur;

      const swId = manifest.sweeperAfterTracks?.[String(num)];
      if (swId) {
        const sw = sweeperById.get(swId);
        if (sw) {
          const swDur = Math.max(1, Number(sw.durationSec) || 18);
          items.push({
            index: items.length,
            rotation: 'countdown',
            block,
            kind: 'sweeper',
            id: sw.id,
            track: null,
            bside: null,
            milestone: 'STATION ID',
            title: sw.title,
            artist: 'DJ nixfred',
            file: sw.file,
            startSec: cursor,
            endSec: cursor + swDur,
            durationSec: swDur,
            introDurationSec: swDur,
            captionText: sw.captionText,
          });
          cursor += swDur;
        }
      }
    }
    countdownDurationSec = Number((countdownDurationSec + (cursor - startCursor)).toFixed(2));
  };

  const hasBsides = Boolean(bsidesManifest && Array.isArray(bsidesManifest.tracks) && bsidesManifest.tracks.length > 0);
  if (!hasBsides) {
    appendCountdownBlock('countdown-1');
    return {
      items,
      totalDurationSec: Number(cursor.toFixed(2)),
      countdownDurationSec,
      bsidesDurationSec: 0,
    };
  }

  // Master 4-block rotation:
  //   1. B-Sides Half 1 (in order: B01..B35)
  //   2. Official 33-to-1 Countdown (100% unbroken)
  //   3. B-Sides Half 2 (in order: B36..B69)
  //   4. Official 33-to-1 Countdown (100% unbroken)
  //   -> repeats from B-Sides Half 1!
  const bsideByNum = new Map<number, Ch2BsideManifestTrack>(bsidesManifest!.tracks.map((t) => [t.bside, t]));
  const bSwById = new Map<string, Ch2ManifestSweeper>((bsidesManifest!.sweepers || []).map((s) => [s.id, s]));
  const fullBsideOrder = (bsidesManifest!.bsidesOrder || []).filter((n) => bsideByNum.has(n));
  const splitIdx = Math.ceil(fullBsideOrder.length / 2);
  const firstHalf = fullBsideOrder.slice(0, splitIdx);
  const secondHalf = fullBsideOrder.slice(splitIdx);

  const appendBsidesHalf = (
    block: 'bsides-1' | 'bsides-2',
    nums: number[],
    leadItem: { kind: 'opener' | 'sweeper'; id: string; milestone: string; title: string; file: string; durationSec: number; captionText: string } | null,
    skipSweeperId?: string,
  ): void => {
    const startCursor = cursor;
    if (leadItem) {
      const lDur = Math.max(1, Number(leadItem.durationSec) || 24);
      items.push({
        index: items.length,
        rotation: 'bsides',
        block,
        kind: leadItem.kind,
        id: leadItem.id,
        track: null,
        bside: null,
        milestone: leadItem.milestone,
        title: leadItem.title,
        artist: 'DJ nixfred',
        file: leadItem.file,
        startSec: cursor,
        endSec: cursor + lDur,
        durationSec: lDur,
        introDurationSec: lDur,
        captionText: leadItem.captionText,
      });
      cursor += lDur;
    }

    for (const num of nums) {
      const bt = bsideByNum.get(num);
      if (!bt) continue;
      const dur = Math.max(1, Number(bt.totalDurationSec) || 180);
      items.push({
        index: items.length,
        rotation: 'bsides',
        block,
        kind: 'track',
        id: `bside-${String(num).padStart(2, '0')}`,
        track: null,
        bside: num,
        milestone: bt.milestone,
        title: bt.title,
        artist: bt.artist,
        file: bt.episodeFile,
        startSec: cursor,
        endSec: cursor + dur,
        durationSec: dur,
        introDurationSec: Math.min(dur, Math.max(0, Number(bt.introDurationSec) || 0)),
        captionText: bt.captionText,
      });
      cursor += dur;

      const swId = bsidesManifest!.sweeperAfterBsides?.[String(num)];
      if (swId && swId !== skipSweeperId) {
        const sw = bSwById.get(swId);
        if (sw) {
          const swDur = Math.max(1, Number(sw.durationSec) || 18);
          items.push({
            index: items.length,
            rotation: 'bsides',
            block,
            kind: 'sweeper',
            id: sw.id,
            track: null,
            bside: null,
            milestone: 'B-SIDES ID',
            title: sw.title,
            artist: 'DJ nixfred',
            file: sw.file,
            startSec: cursor,
            endSec: cursor + swDur,
            durationSec: swDur,
            introDurationSec: swDur,
            captionText: sw.captionText,
          });
          cursor += swDur;
        }
      }
    }
    bsidesDurationSec = Number((bsidesDurationSec + (cursor - startCursor)).toFixed(2));
  };

  // Block 1: First half of B-Sides (B01..B35 in order)
  const lead1 = bsidesManifest!.opener
    ? {
        kind: 'opener' as const,
        id: bsidesManifest!.opener.id,
        milestone: 'B-SIDES PT 1 (B01-B35)',
        title: bsidesManifest!.opener.title,
        file: bsidesManifest!.opener.file,
        durationSec: bsidesManifest!.opener.durationSec,
        captionText: bsidesManifest!.opener.captionText,
      }
    : null;
  appendBsidesHalf('bsides-1', firstHalf, lead1);

  // Block 2: Full Official 33-to-1 Countdown (#33..#01)
  appendCountdownBlock('countdown-1');

  // Block 3: Second half of B-Sides (B36..B69 in order), opened by the "Halfway through 69" sweeper if present
  const halfwaySweeper = bSwById.get('bsides-sweeper-3') || null;
  const lead2 = halfwaySweeper
    ? {
        kind: 'sweeper' as const,
        id: halfwaySweeper.id,
        milestone: 'B-SIDES PT 2 (B36-B69)',
        title: halfwaySweeper.title,
        file: halfwaySweeper.file,
        durationSec: halfwaySweeper.durationSec,
        captionText: halfwaySweeper.captionText,
      }
    : null;
  appendBsidesHalf('bsides-2', secondHalf, lead2, halfwaySweeper?.id);

  // Block 4: Full Official 33-to-1 Countdown (#33..#01)
  appendCountdownBlock('countdown-2');

  const totalDurationSec = Number(cursor.toFixed(2));
  return { items, totalDurationSec, countdownDurationSec, bsidesDurationSec };
}

export function computeLiveCh2State(
  manifest: Ch2Manifest,
  loreTracks: Ch2LoreTrack[],
  clock: Ch2ClockState | null,
  publicOrigin: string,
  nowMs = Date.now(),
  bsidesManifest: Ch2BsidesManifest | null = null,
  bsidesLore: Ch2BsideLoreTrack[] = [],
) {
  const { items, totalDurationSec, countdownDurationSec, bsidesDurationSec } = buildCountdownSchedule(manifest, bsidesManifest);
  const loreByNum = new Map<number, Ch2LoreTrack>(loreTracks.map((t) => [t.track, t]));
  const manifestByNum = new Map<number, Ch2ManifestTrack>(manifest.tracks.map((t) => [t.track, t]));

  const bsideLoreByNum = new Map<number, Ch2BsideLoreTrack>(bsidesLore.map((t) => [t.bside, t]));
  const bsideManifestByNum = new Map<number, Ch2BsideManifestTrack>((bsidesManifest?.tracks || []).map((t) => [t.bside, t]));

  let cyclePos = 0;
  let rotationCount = 1;
  let live = false;
  if (clock && clock.running && totalDurationSec > 0) {
    const staleSec = Math.max(0, (nowMs - clock.updatedAtMs) / 1000);
    live = staleSec < 25;
    const rawSec = Math.max(0, clock.outTimeSec + (live ? staleSec : 0));
    rotationCount = Math.floor(rawSec / totalDurationSec) + 1;
    cyclePos = rawSec % totalDurationSec;
  }

  let active = items[0]!;
  for (const item of items) {
    if (cyclePos >= item.startSec && cyclePos < item.endSec) {
      active = item;
      break;
    }
  }

  const elapsedSec = Math.max(0, cyclePos - active.startSec);
  const remainingSec = Math.max(0, active.endSec - cyclePos);
  const phase: 'opener' | 'sweeper' | 'intro' | 'song' =
    active.kind === 'opener'
      ? 'opener'
      : active.kind === 'sweeper'
        ? 'sweeper'
        : elapsedSec < active.introDurationSec
          ? 'intro'
          : 'song';

  let nextTrackItem: Ch2ScheduleItem | null = null;
  for (let offset = 1; offset <= items.length; offset++) {
    const cand = items[(active.index + offset) % items.length]!;
    if (cand.kind === 'track') {
      nextTrackItem = cand;
      break;
    }
  }

  const totalTracksCount = manifest.countdownOrder.length;
  const vault = manifest.countdownOrder
    .map((num, idx) => {
      const m = manifestByNum.get(num);
      const l = loreByNum.get(num);
      if (!m || !l) return null;
      const xHandle = extractTrackXHandle(l);
      const xStatusId = extractXStatusId(l);
      return {
        rotation: 'countdown' as const,
        countdownPosition: idx + 1,
        track: num,
        bside: null as number | null,
        milestone: m.milestone,
        title: l.title,
        artist: l.artist,
        xHandle,
        xStatusId,
        isXReply: Boolean(xStatusId),
        creatorBio: l.creatorBio,
        creatorLinks: l.creatorLinks,
        theme: l.theme,
        style: l.style,
        origin: l.origin,
        backstory: l.backstory,
        lyricHighlight: l.lyricHighlight,
        djHook: l.djHook,
        captionText: m.captionText,
        explicit: l.explicit,
        coverUrl: l.coverUrl,
        introDurationSec: m.introDurationSec,
        songDurationSec: m.songDurationSec,
        totalDurationSec: m.totalDurationSec,
        mp3Bytes: m.mp3Bytes,
        mp4Bytes: m.mp4Bytes,
        hasMp4: m.mp4Bytes > 0,
        downloadMp4Url: `/api/ch2/track/${num}/download.mp4`,
        videoUrl: `/api/ch2/track/${num}/video.mp4`,
        audioUrl: `/api/ch2/track/${num}/audio.mp3`,
        xShareUrl: buildCh2TrackXShareUrl({ track: num, title: l.title, artist: l.artist, xHandle, creatorBio: l.creatorBio, creatorLinks: l.creatorLinks }, publicOrigin, totalTracksCount),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const bsideOrder = bsidesManifest?.bsidesOrder?.length
    ? bsidesManifest.bsidesOrder
    : bsidesLore.map((t) => t.bside);
  const totalBsidesCount = bsideOrder.length;
  const bsidesVault = bsideOrder
    .map((num, idx) => {
      const m = bsideManifestByNum.get(num) || null;
      const l = bsideLoreByNum.get(num) || null;
      if (!l && !m) return null;
      const title = l?.title || m?.title || `B-Side #${num}`;
      const artist = l?.artist || m?.artist || 'Omarchy Community';
      const xHandle = extractTrackXHandle({ xHandle: l?.xHandle || m?.xHandle, creatorBio: l?.creatorBio, creatorLinks: l?.creatorLinks });
      const xStatusId = extractXStatusId({ xStatusId: l?.xStatusId || m?.xStatusId, creatorLinks: l?.creatorLinks });
      const hasEpisode = Boolean(m && m.mp3Bytes > 0);
      return {
        rotation: 'bsides' as const,
        position: idx + 1,
        track: null as number | null,
        bside: num,
        pr: l?.pr ?? m?.pr ?? null,
        milestone: m?.milestone || (l?.pr ? `PR #${l.pr}` : null),
        title,
        artist,
        xHandle,
        xStatusId,
        isXReply: Boolean(xStatusId),
        creatorBio: l?.creatorBio || artist,
        creatorLinks: l?.creatorLinks || [],
        theme: l?.theme || m?.theme || 'NIX/FM B-Sides',
        style: l?.style || m?.style || 'Community Track',
        origin: l?.origin || 'NIX/FM B-Sides: Beyond the 33',
        backstory: l?.backstory || m?.captionText || '',
        lyricHighlight: l?.lyricHighlight || '',
        djHook: l?.djHook || '',
        captionText: m?.captionText || l?.backstory || '',
        explicit: Boolean(l?.explicit ?? m?.explicit),
        coverUrl: l?.coverUrl || m?.coverUrl || `/art/bside-cover-${String(num).padStart(2, '0')}.jpg`,
        introDurationSec: m?.introDurationSec || 0,
        songDurationSec: m?.songDurationSec || 0,
        totalDurationSec: m?.totalDurationSec || 0,
        mp3Bytes: m?.mp3Bytes || 0,
        mp4Bytes: m?.mp4Bytes || 0,
        hasMp4: Boolean(m && m.mp4Bytes > 0),
        downloadMp4Url: m && m.mp4Bytes > 0 ? `/api/ch2/bside/${num}/download.mp4` : null,
        videoUrl: m && m.mp4Bytes > 0 ? `/api/ch2/bside/${num}/video.mp4` : null,
        audioUrl: hasEpisode ? `/api/ch2/bside/${num}/audio.mp3` : null,
        xShareUrl: buildCh2BsideXShareUrl(
          { bside: num, title, artist, xHandle, xStatusId, creatorBio: l?.creatorBio, creatorLinks: l?.creatorLinks },
          publicOrigin,
          totalBsidesCount || 69,
        ),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const isActiveBside = active.rotation === 'bsides';
  const activeTrackLore = !isActiveBside && active.track != null ? loreByNum.get(active.track) || null : null;
  const activeTrackManifest = !isActiveBside && active.track != null ? manifestByNum.get(active.track) || null : null;
  const activeBsideLore = isActiveBside && active.bside != null ? bsideLoreByNum.get(active.bside) || null : null;
  const activeBsideManifest = isActiveBside && active.bside != null ? bsideManifestByNum.get(active.bside) || null : null;

  const activeXHandle = activeBsideLore
    ? extractTrackXHandle(activeBsideLore)
    : activeTrackLore
      ? extractTrackXHandle(activeTrackLore)
      : 'nixfred';
  const activeXStatusId = activeBsideLore
    ? extractXStatusId(activeBsideLore)
    : activeTrackLore
      ? extractXStatusId(activeTrackLore)
      : null;

  const nextIsBside = nextTrackItem?.rotation === 'bsides';
  const nextTrackLore = nextTrackItem && !nextIsBside && nextTrackItem.track != null ? loreByNum.get(nextTrackItem.track) || null : null;
  const nextBsideLore = nextTrackItem && nextIsBside && nextTrackItem.bside != null ? bsideLoreByNum.get(nextTrackItem.bside) || null : null;

  const activeShareUrl =
    isActiveBside && active.bside != null
      ? buildCh2BsideXShareUrl(
          {
            bside: active.bside,
            title: active.title,
            artist: active.artist,
            xHandle: activeXHandle,
            xStatusId: activeXStatusId,
            creatorBio: activeBsideLore?.creatorBio,
            creatorLinks: activeBsideLore?.creatorLinks,
          },
          publicOrigin,
          bsidesVault.length || 69,
        )
      : !isActiveBside && active.track != null
        ? buildCh2TrackXShareUrl(
            {
              track: active.track,
              title: active.title,
              artist: active.artist,
              xHandle: activeXHandle,
              creatorBio: activeTrackLore?.creatorBio,
              creatorLinks: activeTrackLore?.creatorLinks,
            },
            publicOrigin,
            vault.length,
          )
        : `https://x.com/intent/tweet?text=${encodeURIComponent(
            isActiveBside
              ? `Tuning into NIX/FM Channel 2 Rotation 2: NIX/FM B-SIDES (${bsidesVault.length} community Omarchy tracks hosted by @nixfred)!\n\n${stationPage(true, null, null, publicOrigin)}`
              : `Tuning into NIX/FM Channel 2: Official Omarchy Radio Behind the Music (${vault.length} to 1 countdown hosted by @nixfred)!\n\n${stationPage(true, null, null, publicOrigin)}`,
          )}`;

  return {
    available: true,
    live,
    channelName: 'NIX/FM CH 2 · Official Omarchy Radio + B-Sides',
    host: 'DJ nixfred',
    hostX: '@nixfred',
    streamUrl: '/omarchy.mp3',
    totalTracks: vault.length,
    totalBsides: bsidesVault.length,
    hasBsides: Boolean(bsidesManifest && bsidesManifest.tracks.length > 0),
    countdownDurationSec,
    bsidesDurationSec,
    cycleDurationSec: totalDurationSec,
    rotationCount,
    now: {
      rotation: active.rotation,
      block: active.block,
      kind: active.kind,
      phase,
      id: active.id,
      track: active.track,
      bside: active.bside,
      pr: activeBsideLore?.pr ?? activeBsideManifest?.pr ?? null,
      milestone: active.milestone,
      title: active.title,
      artist: active.artist,
      xHandle: activeXHandle,
      xStatusId: activeXStatusId,
      isXReply: Boolean(activeXStatusId),
      coverUrl: activeBsideLore?.coverUrl || activeTrackLore?.coverUrl || (isActiveBside ? '/art/bside-cover-01.jpg' : '/art/bumper-cover-01.jpg'),
      explicit: Boolean(activeBsideLore?.explicit ?? activeTrackLore?.explicit ?? false),
      theme: activeBsideLore?.theme || activeTrackLore?.theme || (isActiveBside ? 'NIX/FM B-Sides: Beyond the 33' : 'Behind the Music'),
      style: activeBsideLore?.style || activeTrackLore?.style || 'Hosted by DJ nixfred',
      creatorBio: activeBsideLore?.creatorBio || activeTrackLore?.creatorBio || 'Hosted by Fred "nixfred" Nix (@nixfred)',
      creatorLinks: activeBsideLore?.creatorLinks || activeTrackLore?.creatorLinks || ['https://x.com/nixfred', 'https://radio.omarchy.org'],
      origin: activeBsideLore?.origin || activeTrackLore?.origin || (isActiveBside ? `NIX/FM Channel 2 · B-SIDES (${bsidesVault.length} tracks)` : `NIX/FM Channel 2 · ${vault.length} to 1 Countdown`),
      backstory: activeBsideLore?.backstory || activeTrackLore?.backstory || active.captionText,
      lyricHighlight: activeBsideLore?.lyricHighlight || activeTrackLore?.lyricHighlight || '',
      captionText: active.captionText,
      elapsedSec: Number(elapsedSec.toFixed(1)),
      remainingSec: Number(remainingSec.toFixed(1)),
      introDurationSec: Number(active.introDurationSec.toFixed(1)),
      durationSec: Number(active.durationSec.toFixed(1)),
      progressPct: Number(Math.min(100, (elapsedSec / Math.max(1, active.durationSec)) * 100).toFixed(1)),
      downloadMp4Url: isActiveBside
        ? (active.bside != null && (activeBsideManifest?.mp4Bytes || 0) > 0 ? `/api/ch2/bside/${active.bside}/download.mp4` : null)
        : (active.track != null ? `/api/ch2/track/${active.track}/download.mp4` : null),
      videoUrl: isActiveBside
        ? (active.bside != null && (activeBsideManifest?.mp4Bytes || 0) > 0 ? `/api/ch2/bside/${active.bside}/video.mp4` : null)
        : (active.track != null ? `/api/ch2/track/${active.track}/video.mp4` : null),
      audioUrl: isActiveBside
        ? (active.bside != null ? `/api/ch2/bside/${active.bside}/audio.mp3` : null)
        : (active.track != null ? `/api/ch2/track/${active.track}/audio.mp3` : null),
      mp4Bytes: isActiveBside ? (activeBsideManifest?.mp4Bytes || 0) : (activeTrackManifest?.mp4Bytes || 0),
      xShareUrl: activeShareUrl,
    },
    next: nextTrackItem
      ? {
          rotation: nextTrackItem.rotation,
          track: nextTrackItem.track,
          bside: nextTrackItem.bside,
          milestone: nextTrackItem.milestone,
          title: nextTrackItem.title,
          artist: nextTrackItem.artist,
          xHandle: nextBsideLore
            ? extractTrackXHandle(nextBsideLore)
            : nextTrackLore
              ? extractTrackXHandle(nextTrackLore)
              : null,
          coverUrl: nextBsideLore?.coverUrl || nextTrackLore?.coverUrl || '/art/bumper-cover-01.jpg',
        }
      : null,
    tracks: vault,
    bsides: bsidesVault,
  };
}

export function computeRangeSlice(
  rangeHeader: string | null,
  size: number,
): { status: 200 } | { status: 206; start: number; end: number } | { status: 416 } {
  if (!rangeHeader || size <= 0) return { status: 200 };
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!m) return { status: 200 };
  const rawStart = m[1] || '';
  const rawEnd = m[2] || '';
  if (!rawStart && !rawEnd) return { status: 416 };
  let start: number;
  let end: number;
  if (!rawStart && rawEnd) {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { status: 416 };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Math.min(size - 1, Number.parseInt(rawEnd, 10)) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
      return { status: 416 };
    }
  }
  return { status: 206, start, end };
}

export function pickResumeStartIndex(
  items: Ch2ScheduleItem[],
  lastOutTimeSec: number,
  totalDurationSec: number,
): { startIndex: number; baseOffsetSec: number } {
  if (items.length === 0 || totalDurationSec <= 0 || !Number.isFinite(lastOutTimeSec) || lastOutTimeSec <= 0) {
    return { startIndex: 0, baseOffsetSec: 0 };
  }
  const pos = lastOutTimeSec % totalDurationSec;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (pos >= it.startSec && pos < it.endSec) {
      return { startIndex: i, baseOffsetSec: it.startSec };
    }
  }
  return { startIndex: 0, baseOffsetSec: 0 };
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, filePath);
}

/**
 * 24/7 Broadcaster Daemon:
 * Streams Rotation 1 (Official 33-to-1 Countdown, 100% intact) followed by Rotation 2
 * (NIX/FM B-SIDES: Beyond the 33, when bsides-manifest.json is staged) directly to Icecast
 * /omarchy.mp3 via FFmpeg `-c:a copy` (0% GPU, <0.5% CPU, zero listener drops across wraps).
 */
async function runBroadcasterDaemon(): Promise<void> {
  const stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
  const ch2Dir = process.env.NIXFM_CH2_DIR || join(stateDir, 'omarchy-ch2');
  const clockFile = join(stateDir, 'ch2-clock.json');
  const icecastPass = (process.env.ICECAST_SOURCE_PASSWORD || '').trim();
  if (!icecastPass) {
    throw new Error('ICECAST_SOURCE_PASSWORD must be set in environment (refusing insecure default)');
  }
  const edgeHost = (process.env.EDGE_ICECAST_HOST || '').trim();
  const localHost = (process.env.LOCAL_ICECAST_HOST || '127.0.0.1').trim();
  const port = Number(process.env.ICECAST_PORT || 8000);
  const mount = '/omarchy.mp3';

  console.log(`[ch2] Starting NIX/FM Channel 2 broadcaster (dir=${ch2Dir}, edge=${edgeHost || 'none'})`);

  while (true) {
    const manifestPath = join(ch2Dir, 'manifest.json');
    const exists = await stat(manifestPath).catch(() => null);
    if (!exists) {
      console.log(`[ch2] Waiting for ${manifestPath}...`);
      await Bun.sleep(5000);
      continue;
    }

    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Ch2Manifest;
    let bsidesManifest: Ch2BsidesManifest | null = null;
    try {
      const bPath = join(ch2Dir, 'bsides-manifest.json');
      if (await stat(bPath).catch(() => null)) {
        bsidesManifest = JSON.parse(await readFile(bPath, 'utf8')) as Ch2BsidesManifest;
      }
    } catch (err) {
      console.warn('[ch2] Could not read bsides-manifest.json, running Countdown only:', err);
    }

    const { items, totalDurationSec, countdownDurationSec, bsidesDurationSec } = buildCountdownSchedule(manifest, bsidesManifest);

    let prevClock: Ch2ClockState | null = null;
    try {
      prevClock = JSON.parse(await readFile(clockFile, 'utf8')) as Ch2ClockState;
    } catch {}
    const { startIndex, baseOffsetSec } = pickResumeStartIndex(
      items,
      prevClock?.outTimeSec || 0,
      totalDurationSec,
    );
    const prevRotationsBase = prevClock && totalDurationSec > 0
      ? Math.floor(Math.max(0, prevClock.outTimeSec) / totalDurationSec) * totalDurationSec
      : 0;
    const rotated = [...items.slice(startIndex), ...items.slice(0, startIndex)];

    const concatPath = join(ch2Dir, 'cycle.ffconcat');
    const concatLines = ['ffconcat version 1.0'];
    for (const item of rotated) {
      const abs = resolve(ch2Dir, item.file).replace(/'/g, "'\\''");
      concatLines.push(`file '${abs}'`);
    }
    await writeAtomic(concatPath, concatLines.join('\n') + '\n');

    const localUrl = `icecast://source:${icecastPass}@${localHost}:${port}${mount}`;
    const edgeUrl = edgeHost ? `icecast://source:${icecastPass}@${edgeHost}:${port}${mount}` : '';

    // Decoupled Edge relay: push primary ffmpeg to local Icecast ONLY, and run an independent
    // zero-transcode HTTP->Icecast relay to Edge that auto-reconnects forever on any Edge hiccup
    // (eliminates ffmpeg tee onfail=ignore permanently disabling Edge after a 1s blip!).
    let edgeRelayStopped = false;
    let edgeRelayProc: ReturnType<typeof Bun.spawn> | null = null;
    if (edgeUrl) {
      const localReadUrl = `http://${localHost}:${port}${mount}`;
      void (async () => {
        await Bun.sleep(1500);
        while (!edgeRelayStopped) {
          edgeRelayProc = Bun.spawn(
            [
              'ffmpeg', '-hide_banner', '-loglevel', 'warning',
              '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
              '-i', localReadUrl,
              '-map', '0:a', '-c:a', 'copy',
              '-content_type', 'audio/mpeg',
              '-ice_name', 'NIX/FM CH 2 - Official Omarchy Radio + B-Sides',
              '-ice_description', '33 to 1 Official Omarchy Radio Countdown + 69 B-Sides hosted by DJ nixfred (@nixfred)',
              '-ice_genre', 'Omarchy Radio',
              '-ice_url', 'https://NixFM.com/?ch=2',
              '-f', 'mp3',
              edgeUrl,
            ],
            { stdout: 'ignore', stderr: 'inherit' },
          );
          const rc = await edgeRelayProc.exited;
          edgeRelayProc = null;
          if (edgeRelayStopped) break;
          console.warn(`[ch2-edge-relay] Edge Icecast relay exited (rc=${rc}); reconnecting in 3s (local mount untouched)`);
          await Bun.sleep(3000);
        }
      })();
    }

    const outputArgs = [
      '-map', '0:a',
      '-c:a', 'copy',
      '-content_type', 'audio/mpeg',
      '-ice_name', 'NIX/FM CH 2 - Official Omarchy Radio + B-Sides',
      '-ice_description', '33 to 1 Official Omarchy Radio Countdown + 69 B-Sides hosted by DJ nixfred (@nixfred)',
      '-ice_genre', 'Omarchy Radio',
      '-ice_url', 'https://NixFM.com/?ch=2',
      '-f', 'mp3',
      localUrl,
    ];

    const args = [
      'ffmpeg', '-hide_banner', '-loglevel', 'warning',
      '-re', '-stream_loop', '-1',
      '-f', 'concat', '-safe', '0', '-i', concatPath,
      '-progress', 'pipe:1', '-nostats',
      ...outputArgs,
    ];

    console.log(
      `[ch2] Launching resilient zero-transcode Icecast pusher (${items.length} items, countdown=${countdownDurationSec}s, bsides=${bsidesDurationSec}s, resumeIdx=${startIndex}, baseOffset=${baseOffsetSec.toFixed(1)}s, cycle=${totalDurationSec.toFixed(1)}s)`,
    );
    const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'inherit' });

    let lastWriteMs = 0;
    let lastKnownTotalSec = prevRotationsBase + baseOffsetSec;
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf('\n');
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.startsWith('out_time_us=')) {
            const us = Number(line.slice('out_time_us='.length));
            const now = Date.now();
            if (Number.isFinite(us) && us >= 0 && now - lastWriteMs >= 1000) {
              lastWriteMs = now;
              lastKnownTotalSec = prevRotationsBase + baseOffsetSec + us / 1_000_000;
              const clock: Ch2ClockState = {
                running: true,
                updatedAtMs: now,
                outTimeSec: Number(lastKnownTotalSec.toFixed(2)),
                cycleDurationSec: totalDurationSec,
                rotationCount: Math.floor(lastKnownTotalSec / Math.max(1, totalDurationSec)) + 1,
              };
              await writeAtomic(clockFile, JSON.stringify(clock) + '\n').catch(() => {});
            }
          }
          nl = buf.indexOf('\n');
        }
      }
    } finally {
      reader.releaseLock();
    }

    const code = await proc.exited;
    edgeRelayStopped = true;
    try { edgeRelayProc?.kill('SIGTERM'); } catch {}
    console.warn(`[ch2] FFmpeg exited with code ${code}; preserving position ${lastKnownTotalSec.toFixed(1)}s and restarting in 2s...`);
    await writeAtomic(clockFile, JSON.stringify({
      running: false,
      updatedAtMs: Date.now(),
      outTimeSec: Number(lastKnownTotalSec.toFixed(2)),
      cycleDurationSec: totalDurationSec,
      rotationCount: Math.floor(lastKnownTotalSec / Math.max(1, totalDurationSec)) + 1,
    }) + '\n').catch(() => {});
    await Bun.sleep(2000);
  }
}

if (import.meta.main) {
  runBroadcasterDaemon().catch((err) => {
    console.error('[ch2] Fatal error:', err);
    process.exit(1);
  });
}
