import { describe, expect, test } from 'bun:test';
import {
  buildCh2TrackXShareUrl,
  buildCountdownSchedule,
  computeLiveCh2State,
  computeRangeSlice,
  pickResumeStartIndex,
  safeTrackNumber,
  trackSlug,
  type Ch2LoreTrack,
  type Ch2Manifest,
} from './omarchy-ch2.ts';

const sampleManifest: Ch2Manifest = {
  version: 1,
  builtAt: '2026-12-02T05:00:00Z',
  voiceName: 'Fred W. Nix (nixfred)',
  modelId: 'eleven_v4',
  countdownOrder: [33, 32, 2, 1],
  sweeperAfterTracks: { '32': 'sweeper-1' },
  opener: {
    id: 'opener',
    title: 'Countdown Kickoff',
    file: 'episodes/opener.mp3',
    durationSec: 40,
    mp3Bytes: 960000,
    captionText: 'Welcome to Channel 2!',
  },
  sweepers: [
    {
      id: 'sweeper-1',
      title: 'Station ID 1',
      file: 'episodes/sweeper-1.mp3',
      durationSec: 20,
      captionText: 'Follow @nixfred on X!',
    },
  ],
  tracks: [
    {
      track: 33, milestone: 'COUNTDOWN KICKOFF #33', title: 'Track 33', artist: 'Artist 33',
      theme: 'Doctrine', style: 'Gospel', explicit: false, coverUrl: '/art/bumper-cover-33.jpg',
      episodeFile: 'episodes/episode-33.mp3', videoFile: 'videos/video-33.mp4',
      introDurationSec: 30, songDurationSec: 150, overlapSec: 3.8, totalDurationSec: 180,
      mp3Bytes: 4000000, mp4Bytes: 18000000, captionText: 'Intro 33',
    },
    {
      track: 32, milestone: null, title: 'Track 32', artist: 'Artist 32',
      theme: 'Party', style: 'House', explicit: false, coverUrl: '/art/bumper-cover-32.jpg',
      episodeFile: 'episodes/episode-32.mp3', videoFile: 'videos/video-32.mp4',
      introDurationSec: 25, songDurationSec: 175, overlapSec: 3.8, totalDurationSec: 200,
      mp3Bytes: 4500000, mp4Bytes: 20000000, captionText: 'Intro 32',
    },
    {
      track: 2, milestone: 'RUNNER-UP #02', title: 'Still Licensed', artist: 'Michel Krapf',
      theme: 'Comedy', style: 'Ballad', explicit: false, coverUrl: '/art/bumper-cover-02.jpg',
      episodeFile: 'episodes/episode-02.mp3', videoFile: 'videos/video-02.mp4',
      introDurationSec: 60, songDurationSec: 280, overlapSec: 0, totalDurationSec: 340,
      mp3Bytes: 8000000, mp4Bytes: 30000000, captionText: 'Intro 2',
    },
    {
      track: 1, milestone: 'THE #1 SONG', title: 'Omarchy Oligarchy', artist: 'YZL81',
      theme: 'Satire', style: 'Synthwave', explicit: false, coverUrl: '/art/bumper-cover-01.jpg',
      episodeFile: 'episodes/episode-01.mp3', videoFile: 'videos/video-01.mp4',
      introDurationSec: 50, songDurationSec: 270, overlapSec: 3.8, totalDurationSec: 320,
      mp3Bytes: 7500000, mp4Bytes: 28000000, captionText: 'Intro 1',
    },
  ],
};

const sampleLore: Ch2LoreTrack[] = sampleManifest.tracks.map((t) => ({
  track: t.track,
  title: t.title,
  artist: t.artist,
  creatorBio: `${t.artist} bio`,
  creatorLinks: ['https://radio.omarchy.org'],
  theme: t.theme,
  style: t.style,
  origin: 'Sept 1, 2026',
  backstory: `${t.title} backstory`,
  lyricHighlight: `${t.title} highlight`,
  djHook: `${t.title} hook`,
  explicit: t.explicit,
  coverUrl: t.coverUrl,
}));

describe('NIX/FM Channel 2 Countdown Engine', () => {
  test('safeTrackNumber accepts 1..33 and blocks traversal/invalid input', () => {
    expect(safeTrackNumber('1')).toBe(1);
    expect(safeTrackNumber('02')).toBe(2);
    expect(safeTrackNumber(33)).toBe(33);
    expect(safeTrackNumber('0')).toBeNull();
    expect(safeTrackNumber('34')).toBeNull();
    expect(safeTrackNumber('../02')).toBeNull();
    expect(safeTrackNumber('2.5')).toBeNull();
  });

  test('buildCountdownSchedule interleaves opener, countdown tracks, and sweepers accurately', () => {
    const { items, totalDurationSec } = buildCountdownSchedule(sampleManifest);
    expect(items.map((i) => i.id)).toEqual(['opener', 'track-33', 'track-32', 'sweeper-1', 'track-02', 'track-01']);
    expect(totalDurationSec).toBe(40 + 180 + 200 + 20 + 340 + 320);
  });

  test('computeLiveCh2State distinguishes opener, DJ intro, song, sweeper, and wraps cleanly across rotations', () => {
    const nowMs = 1_700_000_000_000;
    // t=15s -> opener
    const sOpener = computeLiveCh2State(sampleManifest, sampleLore, {
      running: true, updatedAtMs: nowMs, outTimeSec: 15, cycleDurationSec: 1100, rotationCount: 1,
    }, 'https://radio.nixfred.com', nowMs);
    expect(sOpener.live).toBe(true);
    expect(sOpener.now.phase).toBe('opener');
    expect(sOpener.next?.track).toBe(33);

    // t=50s -> Track #33 during DJ intro (40..70s)
    const sIntro = computeLiveCh2State(sampleManifest, sampleLore, {
      running: true, updatedAtMs: nowMs, outTimeSec: 50, cycleDurationSec: 1100, rotationCount: 1,
    }, 'https://radio.nixfred.com', nowMs);
    expect(sIntro.now.track).toBe(33);
    expect(sIntro.now.phase).toBe('intro');

    // t=100s -> Track #33 during song (70..220s)
    const sSong = computeLiveCh2State(sampleManifest, sampleLore, {
      running: true, updatedAtMs: nowMs, outTimeSec: 100, cycleDurationSec: 1100, rotationCount: 1,
    }, 'https://radio.nixfred.com', nowMs);
    expect(sSong.now.track).toBe(33);
    expect(sSong.now.phase).toBe('song');
    expect(sSong.now.downloadMp4Url).toBe('/api/ch2/track/33/download.mp4');

    // t=425s -> sweeper-1 (420..440s)
    const sSweeper = computeLiveCh2State(sampleManifest, sampleLore, {
      running: true, updatedAtMs: nowMs, outTimeSec: 425, cycleDurationSec: 1100, rotationCount: 1,
    }, 'https://radio.nixfred.com', nowMs);
    expect(sSweeper.now.phase).toBe('sweeper');
    expect(sSweeper.next?.track).toBe(2);

    // t=1150s -> wraps cleanly to rotation #2, Track #33 intro!
    const sWrap = computeLiveCh2State(sampleManifest, sampleLore, {
      running: true, updatedAtMs: nowMs, outTimeSec: 1150, cycleDurationSec: 1100, rotationCount: 2,
    }, 'https://radio.nixfred.com', nowMs);
    expect(sWrap.rotationCount).toBe(2);
    expect(sWrap.now.track).toBe(33);
    expect(sWrap.now.phase).toBe('intro');
  });

  test('trackSlug and X share URL format cleanly', () => {
    expect(trackSlug(2, 'Still Licensed')).toBe('nixfm-omarchy-02-still-licensed');
    const url = buildCh2TrackXShareUrl({ track: 2, title: 'Still Licensed', artist: 'Michel Krapf' }, 'https://radio.nixfred.com');
    expect(url).toContain('x.com/intent/tweet');
    expect(url).toContain(encodeURIComponent('@nixfred'));
    expect(url).toContain(encodeURIComponent('https://radio.nixfred.com/?ch=2&track=2'));
  });

  test('computeRangeSlice handles prefix, suffix (bytes=-500), open-ended, and 416 out-of-bounds cleanly', () => {
    expect(computeRangeSlice(null, 1000)).toEqual({ status: 200 });
    expect(computeRangeSlice('bytes=0-99', 1000)).toEqual({ status: 206, start: 0, end: 99 });
    expect(computeRangeSlice('bytes=500-', 1000)).toEqual({ status: 206, start: 500, end: 999 });
    expect(computeRangeSlice('bytes=-500', 1000)).toEqual({ status: 206, start: 500, end: 999 });
    expect(computeRangeSlice('bytes=-5000', 1000)).toEqual({ status: 206, start: 0, end: 999 });
    expect(computeRangeSlice('bytes=1000-1200', 1000)).toEqual({ status: 416 });
    expect(computeRangeSlice('bytes=600-500', 1000)).toEqual({ status: 416 });
    expect(computeRangeSlice('bytes=-0', 1000)).toEqual({ status: 416 });
  });

  test('pickResumeStartIndex resumes from the saved countdown track across restarts', () => {
    const { items, totalDurationSec } = buildCountdownSchedule(sampleManifest);
    expect(pickResumeStartIndex(items, 0, totalDurationSec)).toEqual({ startIndex: 0, baseOffsetSec: 0 });
    // t=500s falls inside track-02 (440..780s, index 4)
    expect(pickResumeStartIndex(items, 500, totalDurationSec)).toEqual({ startIndex: 4, baseOffsetSec: 440 });
    // t=1150s wraps into rotation 2 -> track-33 (40..220s, index 1)
    expect(pickResumeStartIndex(items, 1150, totalDurationSec)).toEqual({ startIndex: 1, baseOffsetSec: 40 });
  });
});
