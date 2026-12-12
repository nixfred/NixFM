import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CORE_CAST_PROFILES } from './cast-lore.ts';
import {
  FreshnessEngine,
  pickFreshComingUpTease,
  pickFreshGraphicCallout,
  scrubOverusedCrutchesInTurns,
  STUART_DREAD_LENSES,
} from './freshness-engine.ts';
import { mixUpOverusedAdjectives } from './pronunciation.ts';
import {
  ensureNonHostStreetGuest,
  pickTwoNonHostStreetGuests,
  STREET_GUEST_VOICE_POOL,
  STUDIO_HOST_VOICE_SET,
} from './street-atl.ts';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe('FreshnessEngine & Anti-Repetition Guardrails', () => {
  test('Stuart dread deck deals all 24 unique lenses with zero heat-death clichés', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-fresh-'));
    tmpDirs.push(dir);
    const engine = new FreshnessEngine(dir);

    const seen = new Set<string>();
    for (let i = 0; i < STUART_DREAD_LENSES.length; i++) {
      const lens = await engine.nextStuartDreadLens();
      expect(lens.toLowerCase()).not.toContain('heat death');
      expect(seen.has(lens)).toBe(false);
      seen.add(lens);
    }
    expect(seen.size).toBe(24);
  });

  test('mines recent live transcripts to dynamically ban emerging speaker crutches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-mine-'));
    tmpDirs.push(dir);
    const tDir = join(dir, 'transcripts');
    await mkdir(tDir, { recursive: true });

    const fakeLines = [
      {
        id: '001',
        type: 'talk',
        hosts: [{ slot: 'host1', name: 'Anna' }],
        lines: [
          { name: 'Anna', text: 'Oh my gosh, sparkly banana pancakes changed everything!' },
          { name: 'Anna', text: 'Seriously, sparkly banana pancakes are next level!' },
          { name: 'Anna', text: 'Everyone loves sparkly banana pancakes on local GPUs!' },
        ],
      },
      {
        id: '002',
        type: 'talk',
        hosts: [{ slot: 'host1', name: 'Stuart' }],
        lines: [
          { name: 'Stuart', text: 'We are all drifting toward heat death anyway.' },
        ],
      },
    ];
    await writeFile(join(tDir, '2026-12-04.jsonl'), fakeLines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    const engine = new FreshnessEngine(dir);
    const banned = await engine.mineRecentOverusedPhrases(['Anna', 'Stuart']);
    const joined = banned.join(' | ').toLowerCase();
    expect(joined).toContain('heat death');
    expect(joined).toContain('oh my gosh');
    expect(joined).toContain('sparkly banana pancakes');
  });

  test('scrubOverusedCrutchesInTurns rewrites heat death, Oh my gosh, literally adorable, and duplicate You know what', () => {
    const { turns, rewrites } = scrubOverusedCrutchesInTurns(
      [
        { name: 'Stuart', text: 'Honestly, we are drifting toward heat death of the universe while the logs rotate.' },
        { name: 'Anna', text: 'Oh my gosh! That script is literally adorable!' },
        { name: 'Devon', text: 'You know what, that kernel flag matters.' },
        { name: 'Devon', text: 'You know what, swap is not the enemy.' },
      ],
      1,
    );
    expect(rewrites).toBeGreaterThanOrEqual(4);
    expect(turns[0]!.text.toLowerCase()).not.toContain('heat death');
    expect(turns[1]!.text.toLowerCase()).not.toContain('oh my gosh');
    expect(turns[1]!.text.toLowerCase()).not.toContain('literally adorable');
    expect(turns[2]!.text.startsWith('You know what')).toBe(true);
    expect(turns[3]!.text.startsWith('You know what')).toBe(false);
    expect(turns[3]!.text.startsWith('Swap')).toBe(true);
  });

  test('2026-12-12 audit crutches: scrubs glad to grab a chair, entropy, NIX/FM 2.0 page, excess actually/honestly/hold everything, and rotates massive', () => {
    const { turns, rewrites } = scrubOverusedCrutchesInTurns(
      [
        { name: 'Larry', text: 'Always glad to grab a chair here, Marcus! Actually, that actually makes sense.' },
        { name: 'Stuart', text: 'We are sliding toward entropy on the NIX/FM 2.0 page.' },
        { name: 'Anna', text: 'Hold everything! Honestly, this actually works great.' },
        { name: 'Anna', text: 'Hold everything! Honestly, this actually compiles fast.' },
      ],
      2,
    );
    expect(rewrites).toBeGreaterThanOrEqual(6);
    expect(turns[0]!.text.toLowerCase()).not.toContain('grab a chair');
    expect(turns[1]!.text.toLowerCase()).not.toContain('entropy');
    expect(turns[1]!.text.toLowerCase()).not.toContain('2.0 page');
    expect(turns[3]!.text.startsWith('Hold everything')).toBe(false);
    expect(turns[3]!.text.startsWith('Honestly,')).toBe(false);
    // Excess mid-clause "actually" trimmed after first occurrence
    const totalActually = turns.map((t) => (t.text.match(/\bactually\b/gi) || []).length).reduce((a, b) => a + b, 0);
    expect(totalActually).toBeLessThanOrEqual(1);

    // "massive" rotates cleanly into varied everyday adjectives
    const swapped = mixUpOverusedAdjectives('That is a massive upgrade with massive speed.');
    expect(swapped.toLowerCase()).not.toContain('massive');

    // Graphic callout & coming-up tease vary cleanly
    const c1 = pickFreshGraphicCallout(0);
    const c2 = pickFreshGraphicCallout(1);
    expect(c1).not.toBe(c2);
    expect(c1.toLowerCase()).toMatch(/click|tap|hit/);
    expect(pickFreshComingUpTease('Omarchy 3.5', 2).toLowerCase()).not.toContain("we're diving into");
  });

  test('Street ATL voice pool has ZERO overlap with the 9 studio hosts and remaps forbidden host voices', () => {
    const studioVoices = new Set(CORE_CAST_PROFILES.map((p) => p.voice.toLowerCase()));
    expect(studioVoices.size).toBe(9);
    expect(STREET_GUEST_VOICE_POOL.length).toBeGreaterThanOrEqual(20);

    for (const def of STREET_GUEST_VOICE_POOL) {
      expect(studioVoices.has(def.voice.toLowerCase())).toBe(false);
      expect(STUDIO_HOST_VOICE_SET.has(def.voice.toLowerCase())).toBe(false);
    }

    // Hard runtime guard catches any studio host voice passed by mistake
    for (const hostVoice of studioVoices) {
      const safe = ensureNonHostStreetGuest({ voice: hostVoice, name: 'Test' });
      expect(STUDIO_HOST_VOICE_SET.has(safe.voice.toLowerCase())).toBe(false);
    }

    // Picker returns two distinct non-host voices
    for (let i = 0; i < 20; i++) {
      const [g1, g2] = pickTwoNonHostStreetGuests();
      expect(g1.voice).not.toBe(g2.voice);
      expect(STUDIO_HOST_VOICE_SET.has(g1.voice.toLowerCase())).toBe(false);
      expect(STUDIO_HOST_VOICE_SET.has(g2.voice.toLowerCase())).toBe(false);
    }
  });
});
