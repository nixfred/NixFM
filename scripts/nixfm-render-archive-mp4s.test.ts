import { describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSeason2Mp4Filename,
  extractSeason2Code,
  isTankFreeSpaceSafe,
  planArchiveMp4Jobs,
} from './nixfm-render-archive-mp4s.ts';

describe('nixfm-render-archive-mp4s', () => {
  test('extractSeason2Code extracts NX-001..NX-500 cleanly and rejects cruise/other IDs', () => {
    expect(extractSeason2Code('clip-019642-station-nx-001-1797350258833')).toBe('NX-001');
    expect(extractSeason2Code('019674-station-nx-048-1797352790115.json')).toBe('NX-048');
    expect(extractSeason2Code('020500-station-nx-500-1799999999999.mp3')).toBe('NX-500');
    expect(extractSeason2Code('019447-talk-cruise-oc-085-1797336132666.mp3')).toBeNull();
    expect(extractSeason2Code('019643-bumper-1797350452684.mp3')).toBeNull();
  });

  test('buildSeason2Mp4Filename strips redundant premiere prefix and builds clean Finder/X slugs', () => {
    expect(
      buildSeason2Mp4Filename(
        'NX-001',
        'SEASON 2 PREMIERE (Part 1/5): LIVE AT THE AUCTION! Fred Buys a 1998 Space Station for $14,200',
      ),
    ).toBe('NX-001-live-at-the-auction-fred-buys-a-1998-space-station-for-14-200.mp4');
    expect(buildSeason2Mp4Filename('nx-019', 'Velcro Territory Lines!')).toBe('NX-019-velcro-territory-lines.mp4');
  });

  test('isTankFreeSpaceSafe enforces disk safety floor', () => {
    expect(isTankFreeSpaceSafe(120, 25)).toBe(true);
    expect(isTankFreeSpaceSafe(25, 25)).toBe(true);
    expect(isTankFreeSpaceSafe(24.9, 25)).toBe(false);
    expect(isTankFreeSpaceSafe(NaN, 25)).toBe(false);
  });

  test('planArchiveMp4Jobs prioritizes premiere pack, skips already-rendered MP4s, and deduplicates Orbit Cycle 2+ repeats', async () => {
    const dir = join(tmpdir(), `nixfm-mp4-plan-test-${Date.now()}`);
    try {
      await mkdir(join(dir, 'clips', '2026-12-15'), { recursive: true });
      await mkdir(join(dir, 'episodes', '2026-12-15'), { recursive: true });
      await mkdir(join(dir, 'episodes', '2026-12-16'), { recursive: true });
      await mkdir(join(dir, 'season2-mp4s'), { recursive: true });
      await mkdir(join(dir, 'art'), { recursive: true });

      const dummyMp3 = Buffer.alloc(8192, 0xaa);
      const dummyMp4 = Buffer.alloc(32768, 0xbb);

      // NX-001 clip (missing MP4 -> should be Priority 1 with season2MirrorPath)
      await writeFile(join(dir, 'clips', '2026-12-15', 'clip-019642-station-nx-001-1.mp3'), dummyMp3);
      await writeFile(
        join(dir, 'clips', '2026-12-15', 'clip-019642-station-nx-001-1.json'),
        JSON.stringify({ clipId: 'clip-019642-station-nx-001-1', segmentId: '019642-station-nx-001-1', title: 'Live at the Auction', durationSec: 220 }),
      );

      // Regular bookmark clip (missing MP4 -> Priority 2)
      await writeFile(join(dir, 'clips', '2026-12-15', 'clip-000000-boss-opener-1.mp3'), dummyMp3);
      await writeFile(
        join(dir, 'clips', '2026-12-15', 'clip-000000-boss-opener-1.json'),
        JSON.stringify({ clipId: 'clip-000000-boss-opener-1', segmentId: '000000-boss-opener-1', title: 'Grand Opener', durationSec: 300 }),
      );

      // Already-rendered NX-002 clip MP4 -> should become a direct copy (not re-rendered!)
      await writeFile(join(dir, 'clips', '2026-12-15', 'clip-019644-station-nx-002-1.mp3'), dummyMp3);
      await writeFile(join(dir, 'clips', '2026-12-15', 'clip-019644-station-nx-002-1.mp4'), dummyMp4);
      await writeFile(
        join(dir, 'clips', '2026-12-15', 'clip-019644-station-nx-002-1.json'),
        JSON.stringify({ clipId: 'clip-019644-station-nx-002-1', segmentId: '019644-station-nx-002-1', title: 'Suiting Up', durationSec: 200 }),
      );

      // Already-archived season2-mp4s/NX-015 -> must NOT be scheduled again!
      await writeFile(join(dir, 'season2-mp4s', 'NX-015-already-done.mp4'), dummyMp4);

      // Nix Deep uses the same archive directory. Both the direct copy and
      // render paths must respect the existing file, even with a new slug.
      await writeFile(join(dir, 'season2-mp4s', 'ND-011-original.mp4'), dummyMp4);
      const deep = 'clip-020011-sub-nd-011-1';
      await writeFile(join(dir, 'clips', '2026-12-15', deep + '.mp3'), dummyMp3);
      await writeFile(join(dir, 'clips', '2026-12-15', deep + '.mp4'), dummyMp4);
      await writeFile(join(dir, 'clips', '2026-12-15', deep + '.json'), JSON.stringify({ title: 'Later title' }));

      // Episodes: NX-015 (already archived), NX-022 aired TWICE (Cycle 1 + Cycle 2 -> only 1 job!)
      for (const [date, file] of [
        ['2026-12-15', '020011-sub-nd-011-1'],
        ['2026-12-15', '019670-station-nx-015-1'],
        ['2026-12-15', '019672-station-nx-022-1'],
        ['2026-12-16', '020500-station-nx-022-2'],
      ] as const) {
        await writeFile(join(dir, 'episodes', date, `${file}.mp3`), dummyMp3);
        await writeFile(
          join(dir, 'episodes', date, `${file}.json`),
          JSON.stringify({ id: file, title: `Episode ${file}`, durationSec: 180 }),
        );
      }

      const plan = await planArchiveMp4Jobs({
        dstRoot: dir,
        bookmarkIds: new Set([
          deep,
          'clip-019642-station-nx-001-1',
          'clip-019644-station-nx-002-1',
          'clip-000000-boss-opener-1',
        ]),
      });

      expect(plan.existingSeason2Codes.has('ND-011')).toBe(true);
      expect(plan.directSeason2Copies.map((c) => c.code)).toEqual(['NX-002']);
      expect(plan.jobs.map((j) => `${j.kind}:${j.season2Code || j.id}`)).toEqual([
        'premiere-clip:NX-001',
        'bookmark-clip:clip-000000-boss-opener-1',
        'season2-episode:NX-022',
      ]);
      expect(plan.jobs[0]!.season2MirrorPath).toContain('NX-001-live-at-the-auction.mp4');
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
