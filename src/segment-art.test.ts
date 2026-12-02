import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bumperCoverId, isPermanentArtId, SegmentArtEngine } from './segment-art.ts';

describe('permanent bumper album cover cache', () => {
  test('bumperCoverId formats deterministic zero-padded track IDs', () => {
    expect(bumperCoverId(1)).toBe('bumper-cover-01');
    expect(bumperCoverId(9)).toBe('bumper-cover-09');
    expect(bumperCoverId(33)).toBe('bumper-cover-33');
    expect(isPermanentArtId('bumper-cover-01')).toBe(true);
    expect(isPermanentArtId('004309-bumper-1796178057521')).toBe(false);
  });

  test('getCachedBumperCover returns instant 0s hit for slotted cover and null when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-art-test-'));
    try {
      const engine = new SegmentArtEngine(dir);
      await engine.init();

      const miss = await engine.getCachedBumperCover('bumper-cover-01', 'Omarchy Oligarchy — YZL81');
      expect(miss).toBeNull();

      // Tiny corrupt file (< 4KB) should still miss
      await writeFile(join(dir, 'art', 'bumper-cover-01.jpg'), Buffer.alloc(1024, 0xff));
      expect(await engine.getCachedBumperCover('bumper-cover-01', 'Omarchy Oligarchy — YZL81')).toBeNull();

      // Real cover (> 4KB) hits immediately with 0s GPU render time
      await writeFile(join(dir, 'art', 'bumper-cover-01.jpg'), Buffer.alloc(16384, 0xaa));
      const hit = await engine.getCachedBumperCover('bumper-cover-01', 'Omarchy Oligarchy — YZL81');
      expect(hit).not.toBeNull();
      expect(hit!.renderSec).toBe(0);
      expect(hit!.model).toBe('ALBUM COVER');
      expect(hit!.artUrl).toMatch(/^\/art\/bumper-cover-01\.jpg\?v=\d+$/);
      expect(hit!.stampLabel).toBe('Omarchy Oligarchy — YZL81');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('pruneOldArt never deletes permanent bumper-cover-* files even above 200 images', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-art-prune-'));
    try {
      const engine = new SegmentArtEngine(dir);
      await engine.init();
      const artDir = join(dir, 'art');
      await mkdir(artDir, { recursive: true });

      const dummy = Buffer.alloc(5000, 0x42);
      // Write 3 permanent bumper covers first (oldest mtimes!)
      for (let i = 1; i <= 3; i++) {
        await writeFile(join(artDir, `${bumperCoverId(i)}.jpg`), dummy);
      }
      // Write 210 ephemeral segment covers
      for (let i = 1; i <= 210; i++) {
        await writeFile(join(artDir, `000${String(i).padStart(3, '0')}-talk-1700000${i}.jpg`), dummy);
      }

      await engine.pruneOldArt();
      const remaining = new Set(await readdir(artDir));
      expect(remaining.has('bumper-cover-01.jpg')).toBe(true);
      expect(remaining.has('bumper-cover-02.jpg')).toBe(true);
      expect(remaining.has('bumper-cover-03.jpg')).toBe(true);
      // 3 permanent + 200 ephemeral = 203 files max
      expect(remaining.size).toBe(203);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
