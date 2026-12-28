import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activeArtStyleSuffix,
  analyzeArtPixelsRgb24,
  audioWithArt,
  buildDeterministicPrompt,
  bumperCoverId,
  isCruiseArtThemeActive,
  isPermanentArtId,
  isSpaceStationArtThemeActive,
  ORBITAL_CAMERA_SHOTS,
  pickOrbitalCameraShot,
  SegmentArtEngine,
  shouldScrapeSourceArt,
  shouldYieldMossToStudio,
} from './segment-art.ts';

test('studio audio can queue with a pending cover and still requires a valid audio render', async () => {
  const pending = new Promise<null>(() => {});
  const cached = { artUrl: '/cover', artPath: '', artPrompt: 'cached', stampLabel: '', renderSec: 0, model: 'cache' };
  expect(await audioWithArt(Promise.resolve(16), pending, true)).toEqual([16, null]);
  expect(await audioWithArt(Promise.resolve(16), Promise.resolve(cached), true)).toEqual([16, cached]);
  await expect(audioWithArt(Promise.reject(new Error('audio')), pending, true)).rejects.toThrow('audio');
  expect(await audioWithArt(Promise.resolve(16), Bun.sleep(5).then(() => cached), false)).toEqual([16, cached]);
});

describe('permanent bumper album cover cache', () => {
  test('a held render returns the real local studio image before source, prompt or GPU work', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-art-test-'));
    try {
      const engine = new SegmentArtEngine(dir, async () => false);
      await engine.init();
      const request = { segmentId: 'studio-hold', title: 'Studio', sourceUrl: 'https://example.invalid/' };
      for (const kind of ['talk', 'station', 'qa'] as const) {
        const result = await engine.generateSegmentArt({ ...request, kind }, async () => {
          throw new Error('art prompt called');
        });
        expect(result?.artUrl).toBe('/v2/studio-hero-default.jpg');
        expect(result?.renderSec).toBe(0);
        expect(Bun.file(result!.artPath).size).toBeGreaterThan(4096);
      }
      expect(await readdir(join(dir, 'tmp'))).toEqual([]);
      await writeFile(join(dir, 'art', 'studio-hold.jpg'), new Uint8Array(5000));
      expect((await engine.generateSegmentArt(request))?.artUrl).toBe('/art/studio-hold.jpg');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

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

  test('analyzeArtPixelsRgb24 catches vertical stripe GPU glitches and blank frames while passing real imagery', () => {
    const w = 64;
    const h = 36;

    // 1. Corrupted repeating vertical green/blue/gray stripes (exact ROCm failure pattern)
    const striped = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        const band = x % 6;
        striped[i] = band === 0 ? 20 : band === 3 ? 130 : 40;
        striped[i + 1] = band === 2 ? 240 : band === 3 ? 130 : 30;
        striped[i + 2] = band === 0 ? 245 : band === 3 ? 130 : 40;
      }
    }
    const badStripe = analyzeArtPixelsRgb24(striped, w, h);
    expect(badStripe.ok).toBe(false);
    expect(badStripe.reason).toContain('vertical stripe');

    // 2. Solid/blank collapsed frame
    const blank = new Uint8Array(w * h * 3).fill(12);
    const badBlank = analyzeArtPixelsRgb24(blank, w, h);
    expect(badBlank.ok).toBe(false);
    expect(badBlank.reason).toContain('blank/flat');

    // 3. Normal 2D editorial scene (smoothly varying horizontally & vertically with rich contrast)
    const clean = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        clean[i] = Math.min(255, Math.floor((x / w) * 140 + (y / h) * 80));
        clean[i + 1] = Math.min(255, Math.floor(40 + Math.sin(x * 0.25) * 35 + (y / h) * 150));
        clean[i + 2] = Math.min(255, Math.floor(200 - (y / h) * 130 + Math.cos(y * 0.3) * 30));
      }
    }
    const good = analyzeArtPixelsRgb24(clean, w, h);
    expect(good.ok).toBe(true);
    expect(good.reason).toBeNull();
  });

  test('shouldYieldMossToStudio yields on long Studio renders and takes Priority-0 express lane when idle or finishing', () => {
    expect(shouldYieldMossToStudio(null).yield).toBe(false);
    expect(shouldYieldMossToStudio({ busy: false, queue_depth: 0 }).yield).toBe(false);
    // Long Ultra 2M render in early steps -> yield in 0ms instead of stalling producer 150s
    expect(
      shouldYieldMossToStudio({
        busy: true,
        source: 'studio',
        stage: 'denoise',
        step: 5,
        total_steps: 55,
        elapsed_s: 90,
        eta_s: 610,
        queue_depth: 3,
      }).yield,
    ).toBe(true);
    // Studio render in early encode of a 36-step Crisp HD job (eta unknown yet) -> yield
    expect(
      shouldYieldMossToStudio({
        busy: true,
        source: 'studio',
        stage: 'encode',
        step: 0,
        total_steps: 36,
        elapsed_s: 8,
        eta_s: null,
        queue_depth: 1,
      }).yield,
    ).toBe(true);
    // Active Studio render almost done (<=45s left) with 3 other users queued -> DO NOT yield; take Priority-0 express lane!
    expect(
      shouldYieldMossToStudio({
        busy: true,
        source: 'studio',
        stage: 'denoise',
        step: 32,
        total_steps: 36,
        elapsed_s: 155,
        eta_s: 28,
        queue_depth: 4,
      }).yield,
    ).toBe(false);
    // Decoding final image -> take Priority-0 express lane immediately!
    expect(
      shouldYieldMossToStudio({
        busy: true,
        source: 'studio',
        stage: 'decode',
        step: 36,
        total_steps: 36,
        eta_s: 0,
        queue_depth: 2,
      }).yield,
    ).toBe(false);
  });

  test('Season 2 Space Station art theme disables literal news og:image scraping and generates pure orbital prompts with zero cruise/Earth leaks', () => {
    const season2Env = { NIX_STATION_SEASON2: '1', OMARCHY_CRUISE_THEME: '1' };
    expect(isSpaceStationArtThemeActive(season2Env)).toBe(true);
    expect(isCruiseArtThemeActive(season2Env)).toBe(false);
    expect(shouldScrapeSourceArt({ sourceUrl: 'https://www.theregister.com/2026/12/15/story/', kind: 'station' }, season2Env)).toBe(false);
    expect(shouldScrapeSourceArt({ sourceUrl: 'https://www.theregister.com/2026/12/15/story/', kind: 'talk' }, season2Env)).toBe(false);

    const style = activeArtStyleSuffix(season2Env);
    expect(style.toLowerCase()).toContain('station nix-1');
    expect(style.toLowerCase()).toContain('low earth orbit');
    expect(style.toLowerCase()).not.toContain('ss omarchy');
    expect(style.toLowerCase()).not.toContain('lido deck');

    const prompt = buildDeterministicPrompt(
      {
        segmentId: '019999-station-nx-165',
        title: 'Earth Eclipse Hot-Mic #165: Caught Gossiping in the Dark Over Denver, Austin & Winnipeg',
        subtitle: 'Station NIX-1 (NX-165)',
        topicSummary: 'A man pointing at a corkboard with red string in an office',
        sourceUrl: 'https://www.theregister.com/2026/12/15/story/',
        kind: 'station',
      },
      season2Env,
    );
    expect(prompt.toLowerCase()).toContain('low earth orbit');
    expect(prompt.toLowerCase()).not.toContain('corkboard');
    expect(prompt.toLowerCase()).not.toContain('office');
    expect(prompt.toLowerCase()).not.toContain('teak');

    // Consecutive even talk segment IDs (020032, 020034, 020036...) must rotate across ALL 16 distinct shots!
    const seenShots = new Set<string>();
    for (let i = 0; i < ORBITAL_CAMERA_SHOTS.length; i++) {
      const segId = `${String(20032 + i * 2).padStart(6, '0')}-station-nx-${150 + i}-1797370000`;
      seenShots.add(pickOrbitalCameraShot(segId).id);
    }
    expect(seenShots.size).toBe(ORBITAL_CAMERA_SHOTS.length);
  });
});
