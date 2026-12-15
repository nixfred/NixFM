import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildActiveStudioBannerPromptBlock,
  buildStudioNoteQueueRecord,
  extractXHandlesFromText,
  readActiveStudioBanner,
  shouldSkipDuplicateStudioNoteReadout,
  type StudioBannerRecord,
} from './studio-note.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await rm(d, { recursive: true, force: true });
  }
});

describe('studio-note', () => {
  test('extractXHandlesFromText extracts unique handles and ignores emails', () => {
    const handles = extractXHandlesFromText(
      'Shout out to @latentleak and @OldJobobo! Also @LATENTLEAK rocks. Ignore test@example.com.',
    );
    expect(handles).toEqual(['@latentleak', '@OldJobobo']);
  });

  test('buildStudioNoteQueueRecord creates verified boss Studio Note cue with URLs and handles', () => {
    const rec: StudioBannerRecord = {
      id: 'sb-1796346928166',
      text: 'Upgrading modem to 2gbps soon! Shout out @MarcoPorro — check https://radio.nixfred.com/library WATTBA!',
      postedAt: '2026-12-04T01:15:28.166Z',
      expiresAt: '2026-12-04T02:15:28.166Z',
      durationMin: 60,
    };
    const q = buildStudioNoteQueueRecord(rec);
    expect(q.verifiedFred).toBe(true);
    expect(q.isStudioNote).toBe(true);
    expect(q.studioNoteId).toBe('sb-1796346928166');
    expect(q.studioNoteDurationMin).toBe(60);
    expect(q.question).toBe(rec.text);
    expect(q.sources).toEqual(['https://radio.nixfred.com/library']);
    expect(q.facts.some((f) => f.includes('2gbps'))).toBe(true);
    expect(q.facts.some((f) => f.includes('@MarcoPorro'))).toBe(true);
    expect(q.facts.some((f) => f.includes('https://radio.nixfred.com/library'))).toBe(true);
  });

  test('readActiveStudioBanner returns active banner and ignores expired banner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-note-test-'));
    tempDirs.push(dir);

    const nowMs = Date.parse('2026-12-04T01:30:00.000Z');
    const activeRec: StudioBannerRecord = {
      id: 'sb-1',
      text: 'Upgrading bandwidth to 2gbps soon!',
      postedAt: '2026-12-04T01:15:00.000Z',
      expiresAt: '2026-12-04T02:15:00.000Z',
      durationMin: 60,
    };
    await writeFile(join(dir, 'studio-banner.json'), JSON.stringify(activeRec), 'utf8');

    const active = await readActiveStudioBanner(dir, nowMs);
    expect(active).not.toBeNull();
    expect(active!.text).toBe(activeRec.text);
    expect(active!.remainingMin).toBe(45);

    const expired = await readActiveStudioBanner(dir, Date.parse('2026-12-04T02:20:00.000Z'));
    expect(expired).toBeNull();
  });

  test('buildActiveStudioBannerPromptBlock formats clear console context', () => {
    const nowMs = Date.parse('2026-12-04T01:30:00.000Z');
    const block = buildActiveStudioBannerPromptBlock(
      {
        id: 'sb-1',
        text: 'Going down in a bit to swap modem to 2gbps. WATTBA!',
        postedAt: '2026-12-04T01:25:00.000Z',
        expiresAt: '2026-12-04T02:25:00.000Z',
        durationMin: 60,
        remainingSec: 3300,
        remainingMin: 55,
      },
      nowMs,
    );
    expect(block).toContain('LIVE STUDIO NOTE BANNER ON YOUR CONSOLE RIGHT NOW');
    expect(block).toContain('5m ago');
    expect(block).toContain('~55m more');
    expect(block).toContain('2gbps');
    expect(buildActiveStudioBannerPromptBlock(null, nowMs)).toBe('');

    // Banner-only notes (readOnAir: false) MUST stay silent in host prompts too (no segment, no host mention!)
    const silentBlock = buildActiveStudioBannerPromptBlock(
      {
        id: 'sb-silent',
        text: 'Quick listener heads up: refresh tab for crisp CSS!',
        postedAt: '2026-12-04T01:25:00.000Z',
        expiresAt: '2026-12-04T02:25:00.000Z',
        durationMin: 30,
        readOnAir: false,
        remainingSec: 1500,
        remainingMin: 25,
      },
      nowMs,
    );
    expect(silentBlock).toBe('');

    // Persistent ("Until I Clear It") banners stay active indefinitely and phrase prompt cleanly
    const pinnedBlock = buildActiveStudioBannerPromptBlock(
      {
        id: 'sb-pinned',
        text: 'Welcome to the live local GPU voice rollout!',
        postedAt: '2026-12-04T01:25:00.000Z',
        expiresAt: '2099-12-31T23:59:59.000Z',
        durationMin: 0,
        persistent: true,
        readOnAir: true,
        remainingSec: 0,
        remainingMin: 0,
      },
      nowMs,
    );
    expect(pinnedBlock).toContain('pinned until cleared');
    expect(pinnedBlock).not.toContain('~0m');
  });

  test('readActiveStudioBanner keeps persistent (Until Cleared) banners active indefinitely', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-note-pin-'));
    tempDirs.push(dir);
    const pinnedRec: StudioBannerRecord = {
      id: 'sb-pin-1',
      text: 'Pinned broadcast notice until Fred clears it!',
      postedAt: '2026-12-04T01:15:00.000Z',
      expiresAt: '2099-12-31T23:59:59.000Z',
      durationMin: 0,
      persistent: true,
    };
    await writeFile(join(dir, 'studio-banner.json'), JSON.stringify(pinnedRec), 'utf8');
    const farFuture = await readActiveStudioBanner(dir, Date.parse('2035-06-01T00:00:00.000Z'));
    expect(farFuture).not.toBeNull();
    expect(farFuture!.persistent).toBe(true);
    expect(farFuture!.text).toBe(pinnedRec.text);
  });

  test('shouldSkipDuplicateStudioNoteReadout detects same text case-insensitively and allows silent-to-on-air upgrade', () => {
    expect(shouldSkipDuplicateStudioNoteReadout({ text: 'Back in 15 mins!' }, '  back in 15 mins! ')).toBe(true);
    expect(shouldSkipDuplicateStudioNoteReadout({ text: 'Back in 15 mins!', readOnAir: false }, 'Back in 15 mins!')).toBe(false);
    expect(shouldSkipDuplicateStudioNoteReadout({ text: 'Back in 15 mins!' }, 'Back in 5 mins!')).toBe(false);
    expect(shouldSkipDuplicateStudioNoteReadout(null, 'Back in 15 mins!')).toBe(false);
  });
});
