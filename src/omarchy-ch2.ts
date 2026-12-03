/**
 * NIX/FM Channel 2: Official Omarchy Radio - Behind the Music (33 -> 1 Countdown)
 * Hosted by DJ nixfred (ElevenLabs v4 cloned voice).
 *
 * Dual-purpose module:
 *  1. Pure helpers imported by src/server.ts to compute live CH 2 state, countdown schedule,
 *     and share/download URLs with zero CPU overhead.
 *  2. Standalone 24/7 broadcaster daemon (`bun run src/omarchy-ch2.ts`) that streams the
 *     pre-mastered 192k 44.1kHz stereo countdown loop straight to Icecast /omarchy.mp3
 *     using FFmpeg `-c:a copy` (~0.3% CPU, 0% GPU) and tracks exact millisecond position
 *     from FFmpeg's `out_time_us` progress pipe.
 */

import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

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

export interface Ch2LoreTrack {
  track: number;
  title: string;
  artist: string;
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
  kind: 'opener' | 'track' | 'sweeper';
  id: string;
  track: number | null;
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

export function trackSlug(track: number, title: string): string {
  const pad = String(track).padStart(2, '0');
  const clean = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `nixfm-omarchy-${pad}-${clean || 'track'}`;
}

function extractTrackXHandle(track: { xHandle?: string | null; creatorBio?: string; creatorLinks?: string[] }): string | null {
  const explicit = String(track.xHandle || '').trim().replace(/^@+/, '');
  if (/^[A-Za-z0-9_]{1,25}$/.test(explicit) && explicit.toLowerCase() !== 'nixfred') return explicit;
  for (const link of track.creatorLinks || []) {
    const lm = /^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,25})(?:\/|$|\?)/i.exec(String(link || '').trim());
    if (lm?.[1] && !['nixfred', 'i', 'intent', 'share', 'home'].includes(lm[1].toLowerCase())) return lm[1];
  }
  const bio = String(track.creatorBio || '');
  // Match explicit X handles ("GitHub/X @handle", "X @handle", "x.com/handle", or secondary "/ @handle")
  const m =
    /(?:GitHub\/X|X(?:\s+handle)?|Twitter)\s*@([A-Za-z0-9_]{2,25})\b/i.exec(bio) ||
    /x\.com\/([A-Za-z0-9_]{2,25})\b/i.exec(bio) ||
    /GitHub\s+@[A-Za-z0-9_-]+\s*\/\s*@([A-Za-z0-9_]{2,25})\b/i.exec(bio);
  if (m?.[1] && m[1].toLowerCase() !== 'nixfred') return m[1];
  return null;
}

export function buildCh2TrackXShareUrl(
  track: { track: number; title: string; artist: string; xHandle?: string | null; creatorBio?: string; creatorLinks?: string[] },
  publicOrigin: string,
): string {
  const pad = String(track.track).padStart(2, '0');
  const shareLink = `${publicOrigin.replace(/\/$/, '')}/?ch=2&track=${track.track}`;
  const xHandle = extractTrackXHandle(track);
  const artistCredit = xHandle ? `${track.artist} (@${xHandle})` : track.artist;
  const text = `Listening to #${pad} "${track.title}" by ${artistCredit} on NIX/FM Channel 2: Official Omarchy Radio Behind the Music (hosted by @nixfred)! Full 33 to 1 countdown + free MP4 downloads:\n\n${shareLink}`;
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

export function buildCountdownSchedule(manifest: Ch2Manifest): {
  items: Ch2ScheduleItem[];
  totalDurationSec: number;
} {
  const trackByNum = new Map<number, Ch2ManifestTrack>(manifest.tracks.map((t) => [t.track, t]));
  const sweeperById = new Map<string, Ch2ManifestSweeper>(manifest.sweepers.map((s) => [s.id, s]));

  const items: Ch2ScheduleItem[] = [];
  let cursor = 0;

  // 1. Top-of-rotation Show Opener
  const opDur = Math.max(1, Number(manifest.opener.durationSec) || 35);
  items.push({
    index: items.length,
    kind: 'opener',
    id: manifest.opener.id,
    track: null,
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

  // 2. Countdown #33 -> #01 with rotating Re-Explainer Sweepers every ~5 tracks
  for (const num of manifest.countdownOrder) {
    const tr = trackByNum.get(num);
    if (!tr) continue;
    const dur = Math.max(1, Number(tr.totalDurationSec) || 180);
    items.push({
      index: items.length,
      kind: 'track',
      id: `track-${String(num).padStart(2, '0')}`,
      track: num,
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
          kind: 'sweeper',
          id: sw.id,
          track: null,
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

  return { items, totalDurationSec: Number(cursor.toFixed(2)) };
}

export function computeLiveCh2State(
  manifest: Ch2Manifest,
  loreTracks: Ch2LoreTrack[],
  clock: Ch2ClockState | null,
  publicOrigin: string,
  nowMs = Date.now(),
) {
  const { items, totalDurationSec } = buildCountdownSchedule(manifest);
  const loreByNum = new Map<number, Ch2LoreTrack>(loreTracks.map((t) => [t.track, t]));
  const manifestByNum = new Map<number, Ch2ManifestTrack>(manifest.tracks.map((t) => [t.track, t]));

  // Extrapolate smooth elapsed seconds from the last FFmpeg out_time_us heartbeat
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

  // Find next upcoming music track
  let nextTrackItem: Ch2ScheduleItem | null = null;
  for (let offset = 1; offset <= items.length; offset++) {
    const cand = items[(active.index + offset) % items.length]!;
    if (cand.kind === 'track') {
      nextTrackItem = cand;
      break;
    }
  }

  const activeLore = active.track != null ? loreByNum.get(active.track) || null : null;
  const activeManifest = active.track != null ? manifestByNum.get(active.track) || null : null;

  const vault = manifest.countdownOrder
    .map((num, idx) => {
      const m = manifestByNum.get(num);
      const l = loreByNum.get(num);
      if (!m || !l) return null;
      return {
        countdownPosition: idx + 1,
        track: num,
        milestone: m.milestone,
        title: l.title,
        artist: l.artist,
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
        xShareUrl: buildCh2TrackXShareUrl({ track: num, title: l.title, artist: l.artist, creatorBio: l.creatorBio, creatorLinks: l.creatorLinks }, publicOrigin),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return {
    available: true,
    live,
    channelName: 'NIX/FM CH 2 · Official Omarchy Radio (Behind the Music)',
    host: 'DJ nixfred',
    hostX: '@nixfred',
    streamUrl: '/omarchy.mp3',
    totalTracks: vault.length,
    cycleDurationSec: totalDurationSec,
    rotationCount,
    now: {
      kind: active.kind,
      phase,
      id: active.id,
      track: active.track,
      milestone: active.milestone,
      title: active.title,
      artist: active.artist,
      coverUrl: activeLore?.coverUrl || '/art/bumper-cover-01.jpg',
      explicit: activeLore?.explicit || false,
      theme: activeLore?.theme || 'Behind the Music',
      style: activeLore?.style || 'Hosted by DJ nixfred',
      creatorBio: activeLore?.creatorBio || 'Hosted by Fred "nixfred" Nix (@nixfred)',
      creatorLinks: activeLore?.creatorLinks || ['https://x.com/nixfred', 'https://radio.omarchy.org'],
      origin: activeLore?.origin || 'NIX/FM Channel 2 · 33 to 1 Countdown',
      backstory: activeLore?.backstory || active.captionText,
      lyricHighlight: activeLore?.lyricHighlight || '',
      captionText: active.captionText,
      elapsedSec: Number(elapsedSec.toFixed(1)),
      remainingSec: Number(remainingSec.toFixed(1)),
      introDurationSec: Number(active.introDurationSec.toFixed(1)),
      durationSec: Number(active.durationSec.toFixed(1)),
      progressPct: Number(Math.min(100, (elapsedSec / Math.max(1, active.durationSec)) * 100).toFixed(1)),
      downloadMp4Url: active.track != null ? `/api/ch2/track/${active.track}/download.mp4` : null,
      videoUrl: active.track != null ? `/api/ch2/track/${active.track}/video.mp4` : null,
      audioUrl: active.track != null ? `/api/ch2/track/${active.track}/audio.mp3` : null,
      mp4Bytes: activeManifest?.mp4Bytes || 0,
      xShareUrl: active.track != null
        ? buildCh2TrackXShareUrl({ track: active.track, title: active.title, artist: active.artist, creatorBio: activeLore?.creatorBio, creatorLinks: activeLore?.creatorLinks }, publicOrigin)
        : `https://x.com/intent/tweet?text=${encodeURIComponent(`Tuning into NIX/FM Channel 2: Official Omarchy Radio Behind the Music (33 to 1 countdown hosted by @nixfred)!\n\n${publicOrigin.replace(/\/$/, '')}/?ch=2`)}`,
    },
    next: nextTrackItem
      ? {
          track: nextTrackItem.track,
          milestone: nextTrackItem.milestone,
          title: nextTrackItem.title,
          artist: nextTrackItem.artist,
          coverUrl: (nextTrackItem.track != null ? loreByNum.get(nextTrackItem.track)?.coverUrl : null) || '/art/bumper-cover-01.jpg',
        }
      : null,
    tracks: vault,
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
    // Suffix byte range: bytes=-500 -> last 500 bytes of file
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
 * Streams the 40-item countdown loop directly to Icecast /omarchy.mp3 via FFmpeg `-c:a copy`
 * (0% GPU, <0.5% CPU, zero listener drops across loop wraps) and updates ch2-clock.json every 1s.
 * - Uses `-f tee` with `onfail=ignore` so a hiccup on one Icecast target never drops the other.
 * - Resumes from the last saved track position across restarts instead of resetting to #33.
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
    const { items, totalDurationSec } = buildCountdownSchedule(manifest);

    // Resume smoothly from last saved countdown position instead of resetting to #33!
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

    // Build ffconcat playlist with absolute paths starting from resume position
    const concatPath = join(ch2Dir, 'cycle.ffconcat');
    const concatLines = ['ffconcat version 1.0'];
    for (const item of rotated) {
      const abs = resolve(ch2Dir, item.file).replace(/'/g, "'\\''");
      concatLines.push(`file '${abs}'`);
    }
    await writeAtomic(concatPath, concatLines.join('\n') + '\n');

    const localUrl = `icecast://source:${icecastPass}@${localHost}:${port}${mount}`;
    const edgeUrl = edgeHost ? `icecast://source:${icecastPass}@${edgeHost}:${port}${mount}` : '';

    // NOTE: Omit colon-containing URLs inside tee option strings (FFmpeg uses ':' as tee separator);
    // keep onfail=ignore on each slave so a glitch on local Icecast never drops public Edge listeners!
    const teeSlaveOpts = [
      'f=mp3',
      'onfail=ignore',
      'content_type=audio/mpeg',
      'ice_name=NIX/FM CH 2 - Official Omarchy Radio (Behind the Music)',
      'ice_description=33 to 1 Official Omarchy Radio Countdown hosted by DJ nixfred (@nixfred)',
      'ice_genre=Omarchy Radio',
    ].join(':');

    const outputArgs = edgeUrl
      ? [
          '-map', '0:a',
          '-c:a', 'copy',
          '-f', 'tee',
          `[${teeSlaveOpts}]${edgeUrl}|[${teeSlaveOpts}]${localUrl}`,
        ]
      : [
          '-map', '0:a',
          '-c:a', 'copy',
          '-content_type', 'audio/mpeg',
          '-ice_name', 'NIX/FM CH 2 - Official Omarchy Radio (Behind the Music)',
          '-ice_description', '33 to 1 Official Omarchy Radio Countdown hosted by DJ nixfred (@nixfred)',
          '-ice_genre', 'Omarchy Radio',
          '-ice_url', 'https://radio.nixfred.com/?ch=2',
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

    console.log(`[ch2] Launching resilient zero-transcode Icecast pusher (${items.length} items, resumeIdx=${startIndex}, baseOffset=${baseOffsetSec.toFixed(1)}s, cycle=${totalDurationSec.toFixed(1)}s)`);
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
