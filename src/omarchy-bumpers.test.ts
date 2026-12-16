import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeBumperSeekStart, loadOmarchyBumperTracks } from './omarchy-bumpers.ts';
import { bsideCoverId, isPermanentArtId } from './segment-art.ts';

describe('loadOmarchyBumperTracks (Sequential Countdown + B-Sides Bumper Catalog)', () => {
  test('indexes both clean Countdown tracks and clean B-Sides in strict sequential order and skips explicit tracks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bumpers-'));
    const musicDir = join(dir, 'omarchy-music');
    const ch2Dir = join(dir, 'omarchy-ch2');
    try {
      await mkdir(musicDir, { recursive: true });
      await mkdir(join(ch2Dir, 'episodes'), { recursive: true });

      await writeFile(
        join(musicDir, 'playlist.json'),
        JSON.stringify({
          tracks: [
            { title: 'First Track', artist: 'Artist One', file: 'a.mp3' },
            { title: 'Second Track', artist: 'Artist Two', file: 'b.mp3' },
            { title: 'Explicit Track', artist: 'Artist Three', file: 'c.mp3', explicit: true },
          ],
        }),
      );
      await writeFile(join(musicDir, '01 First Track.mp3'), 'dummy');
      await writeFile(join(musicDir, '02 Second Track.mp3'), 'dummy');
      await writeFile(join(musicDir, '03 Explicit Track.mp3'), 'dummy');
      // Track #6 excluded by CH1_BUMPER_EXCLUDED_TRACK_NUMS
      await writeFile(join(musicDir, '06 Fucking Fork O Clock.mp3'), 'dummy');

      await writeFile(
        join(ch2Dir, 'bsides-manifest.json'),
        JSON.stringify({
          bsidesOrder: [1, 2, 3],
          tracks: [
            { bside: 1, title: 'Oh, David', artist: 'Latent Leak', explicit: false, episodeFile: 'episodes/bside-01.mp3', introDurationSec: 34.04 },
            { bside: 2, title: 'Explicit B-Side', artist: 'Tester', explicit: true, episodeFile: 'episodes/bside-02.mp3', introDurationSec: 25.0 },
            { bside: 3, title: 'O-MAR-CHY!', artist: 'Community', explicit: false, episodeFile: 'episodes/bside-03.mp3', introDurationSec: 25.08 },
          ],
        }),
      );
      await writeFile(join(ch2Dir, 'episodes/bside-01.mp3'), 'dummy');
      await writeFile(join(ch2Dir, 'episodes/bside-02.mp3'), 'dummy');
      await writeFile(join(ch2Dir, 'episodes/bside-03.mp3'), 'dummy');

      const tracks = await loadOmarchyBumperTracks(musicDir, ch2Dir);
      expect(tracks.map((t) => `${t.sourceCollection}:${t.title}`)).toEqual([
        'countdown:First Track',
        'countdown:Second Track',
        'bsides:Oh, David',
        'bsides:O-MAR-CHY!',
      ]);

      expect(tracks[0]!.songStartOffsetSec).toBe(0);
      expect(tracks[0]!.coverId).toBe('bumper-cover-01');
      expect(tracks[2]!.songStartOffsetSec).toBe(34.54);
      expect(tracks[2]!.coverId).toBe('bside-cover-01');
      expect(bsideCoverId(3)).toBe('bside-cover-03');
      expect(isPermanentArtId('bside-cover-03')).toBe(true);
      expect(isPermanentArtId('bumper-cover-01')).toBe(true);

      // Verify seek offset always starts AFTER spoken B-Side intro
      const seek = computeBumperSeekStart(tracks[2]!, 247.8, 12, () => 0);
      expect(seek).toBeGreaterThanOrEqual(34.54 + 25);
      expect(seek + 12).toBeLessThan(247.8);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
