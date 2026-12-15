import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubFredProfanity } from './fred-voice.ts';
import {
  LARRY_CAPCOM_GRIEVANCES,
  STATION_ARCS,
  STATION_EPISODES,
  STATION_MODULES,
  STATION_SECTORS,
  NixStationScheduler,
  buildLiveStationUndertonePrompt,
  getOrbitalClockContext,
  isNixStationSeason2Enabled,
  parseStationScript,
  pickLarryCapcomGrievance,
  selectStationSegmentCast,
} from './nix-station.ts';
import { STATION_PREMIERE_SCRIPTS } from './nix-station-premiere.ts';

describe('STATION NIX-1 Season 2 (Future-Ghetto Low Earth Orbit, 500 Episodes + 10 Hand-Written Premieres)', () => {
  test('catalog holds 500 unique episodes, 6 modules, 16 orbital sectors, and 10 story arcs', () => {
    expect(STATION_EPISODES.length).toBe(500);
    expect(STATION_MODULES.length).toBe(6);
    expect(STATION_SECTORS.length).toBe(16);
    expect(STATION_ARCS.length).toBe(10);

    const uniqueIds = new Set(STATION_EPISODES.map((e) => e.id));
    const uniqueTitles = new Set(STATION_EPISODES.map((e) => e.title));
    expect(uniqueIds.size).toBe(500);
    expect(uniqueTitles.size).toBe(500);

    // First 10 episodes are explicitly marked handWritten + saveToLibrary
    for (let n = 1; n <= 10; n++) {
      const ep = STATION_EPISODES[n - 1]!;
      expect(ep.epNum).toBe(n);
      expect(ep.handWritten).toBe(true);
      expect(ep.saveToLibrary).toBe(true);
    }
  });

  test('all 10 hand-written premiere scripts (NX-001..NX-010) uphold NixFM.com, zero Fred profanity, and zero em-dash/stage-direction leaks', () => {
    for (let n = 1; n <= 10; n++) {
      const sc = STATION_PREMIERE_SCRIPTS[n];
      expect(sc).toBeTruthy();
      const turns = sc!.items.filter((i) => i.kind === 'turn');
      expect(turns.length).toBeGreaterThanOrEqual(10);
      const joined = turns.map((t) => (t.kind === 'turn' ? t.text : '')).join(' ');
      expect(joined).toContain('NixFM.com');
      expect(joined).not.toContain('radio.nixfred.com');
      expect(joined).not.toContain('—');
      expect(joined).not.toContain('–');
      expect(joined).not.toMatch(/\((?:laughs|chuckles|sighs|giggles)\)/i);

      // Fred turns must pass profanity filter untouched (zero profanity!)
      for (const t of turns) {
        if (t.kind === 'turn' && t.host === 'fred') {
          expect(scrubFredProfanity(t.text)).toBe(t.text);
        }
      }
    }
    // Verify 5-part launch sequence narrative beats
    expect(STATION_PREMIERE_SCRIPTS[1]!.title).toContain('AUCTION');
    expect(STATION_PREMIERE_SCRIPTS[2]!.title).toContain('SUITING UP');
    expect(STATION_PREMIERE_SCRIPTS[3]!.title).toContain('BLAST OFF');
    expect(STATION_PREMIERE_SCRIPTS[4]!.title).toContain('IN ORBIT');
    expect(STATION_PREMIERE_SCRIPTS[5]!.title).toContain('GRAND TOUR');
  });

  test('NixStationScheduler locks NX-001..NX-010 strictly sequentially before dynamic arc scheduling and Orbit Cycle 2 rollover', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-station-sched-'));
    try {
      const sched = new NixStationScheduler(dir);
      await sched.load();
      for (let n = 1; n <= 10; n++) {
        const { episode } = sched.peekNextEpisode(new Date('2026-12-15T16:00:00Z'), ['Atlanta, GA']);
        expect(episode.epNum).toBe(n);
        await sched.recordCompleted(episode.id, true);
      }
      expect(sched.getState().savedLibraryCodes.length).toBe(10);
      const ep11 = sched.peekNextEpisode(new Date('2026-12-15T16:00:00Z')).episode;
      expect(ep11.epNum).toBeGreaterThan(10);
      expect(ep11.arcId).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('getOrbitalClockContext cycles 16 ground-track sectors over 90 minutes and buildLiveStationUndertonePrompt frames orbit cleanly', async () => {
    expect(isNixStationSeason2Enabled({})).toBe(true);
    expect(isNixStationSeason2Enabled({ NIX_STATION_SEASON2: '0' })).toBe(false);

    const seen = new Set<number>();
    for (let m = 0; m < 90; m += 5) {
      const d = new Date(Date.UTC(2026, 11, 15, 12, m, 0));
      const ctx = getOrbitalClockContext(d, ['Boston, MA', 'Atlanta, GA']);
      seen.add(ctx.sector.idx);
      expect(ctx.liveCityShoutout).toContain('Boston, MA');
    }
    expect(seen.size).toBe(16);

    const dir = await mkdtemp(join(tmpdir(), 'nixfm-station-under-'));
    try {
      const prompt = await buildLiveStationUndertonePrompt(dir, { isFredInBooth: true, segmentKind: 'qa' });
      expect(prompt).toContain('STATION NIX-1');
      expect(prompt).toContain('FUTURE GHETTO');
      expect(prompt).toContain('NixFM.com');
      expect(prompt).toContain('NO CRUISE SHIP');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('selectStationSegmentCast puts Fred in 100% of segments with 1-3 rotating hosts, all 8 orbital hosts, and frequent Larry', () => {
    const recent: string[] = [];
    const otherCounts = new Set<number>();
    const humanSeen = new Map<string, number>();
    let larryCount = 0;
    const total = 30;

    for (let i = 0; i < total; i++) {
      const ep = STATION_EPISODES[10 + i]!;
      const pick = selectStationSegmentCast({
        ep,
        rotationIndex: i,
        recentHumanHosts: recent,
        larryVoice: 'am_eric',
        includeFred: true,
      });

      // Fred is ALWAYS in the cast
      expect(pick.slots.some((s) => s.tag === 'FRED')).toBe(true);
      // Strictly 1 to 3 other voices beside Fred (total 2 to 4 speakers)
      const others = pick.slots.filter((s) => s.tag !== 'FRED');
      expect(others.length).toBeGreaterThanOrEqual(1);
      expect(others.length).toBeLessThanOrEqual(3);
      expect(pick.otherCount).toBe(others.length);
      otherCounts.add(others.length);

      // Zero duplicate tags or voices in any segment
      const tags = new Set(pick.slots.map((s) => s.tag));
      expect(tags.size).toBe(pick.slots.length);

      if (pick.includesLarry) larryCount++;
      for (const h of pick.humanHostNames) {
        humanSeen.set(h, (humanSeen.get(h) || 0) + 1);
        recent.push(h);
      }
      if (recent.length > 24) recent.splice(0, recent.length - 24);
    }

    // All three group sizes (1, 2, and 3 others) appear across the rotation
    expect(otherCounts.has(1)).toBe(true);
    expect(otherCounts.has(2)).toBe(true);
    expect(otherCounts.has(3)).toBe(true);
    // Larry appears often (~55%-80% of segments) without taking over 100%
    expect(larryCount).toBeGreaterThanOrEqual(17);
    expect(larryCount).toBeLessThan(total);
    // Every single one of the 8 human orbital hosts rotates in with Fred!
    for (const host of ['Stuart', 'Marcus', 'Devon', 'Claire', 'Maya', 'Vera', 'Anna', 'Nora']) {
      expect(humanSeen.get(host) || 0).toBeGreaterThanOrEqual(2);
    }
  });

  test('all four Season Blueprint concept pages (/space, /sub, /train, /vault) exist, cross-link cleanly, and hold valid 500-segment JSON blueprints', async () => {
    const { readFile } = await import('node:fs/promises');
    const serverSrc = await readFile(join(import.meta.dir, 'server.ts'), 'utf8');
    for (const [route, file] of [
      ['/space', 'space.html'],
      ['/sub', 'sub.html'],
      ['/train', 'train.html'],
      ['/vault', 'vault.html'],
    ] as const) {
      expect(serverSrc).toContain(`'${route}': '${file}'`);
      const html = await readFile(join(import.meta.dir, '..', 'public', 'v2', file), 'utf8');
      expect(html).toContain('href="/space"');
      expect(html).toContain('href="/sub"');
      expect(html).toContain('href="/train"');
      expect(html).toContain('href="/vault"');
      const m = /<script[^>]+type="application\/json">([\s\S]*?)<\/script>/.exec(html);
      expect(m).toBeTruthy();
      const json = JSON.parse(m![1]!) as {
        modules: unknown[];
        cast: unknown[];
        formats: Array<{ count: number }>;
        arcs: unknown[];
        gimmicks: unknown[];
        sectors: unknown[];
      };
      expect(json.modules.length).toBe(6);
      expect(json.cast.length).toBe(10);
      expect(json.formats.length).toBe(10);
      expect(json.formats.reduce((a, f) => a + f.count, 0)).toBe(500);
      expect(json.arcs.length).toBe(10);
      expect(json.gimmicks.length).toBe(15);
      expect(json.sectors.length).toBe(16);
    }
  });

  test('parseStationScript preserves wrapped multi-line turns and NAME:\\nbody splits without cutting off host text', () => {
    const slots = [
      { tag: 'FRED', speaker: 'host1', name: 'Fred', voice: 'fred_elevenlabs' },
      { tag: 'VERA', speaker: 'host2', name: 'Vera', voice: 'vera' },
      { tag: 'LARRY', speaker: 'larry', name: 'Larry (Atlanta CAPCOM)', voice: 'am_eric', capcomQuindar: true },
    ];
    const raw = [
      'FRED: Look out the cupola window right now.',
      'We are crossing Tokyo at seventeen thousand miles per hour and the signal is crystal clear.',
      'VERA:',
      'Copy that Fred, the transponder lock is holding steady.',
      'LARRY: (two second delay) Station NIX One this is CAPCOM checking in from Atlanta.',
      '[MUSIC_DROP]',
      'FRED: Back live on NixFM.com after the bumper.',
    ].join('\n');
    const items = parseStationScript(raw, slots);
    expect(items.length).toBe(5);
    expect(items[0]?.kind).toBe('turn');
    if (items[0]?.kind === 'turn') {
      expect(items[0].turn.name).toBe('Fred');
      expect(items[0].turn.text).toContain('cupola window right now.');
      expect(items[0].turn.text).toContain('signal is crystal clear.');
    }
    expect(items[1]?.kind).toBe('turn');
    if (items[1]?.kind === 'turn') {
      expect(items[1].turn.name).toBe('Vera');
      expect(items[1].turn.text).toContain('transponder lock is holding steady.');
    }
    expect(items[2]?.kind).toBe('turn');
    if (items[2]?.kind === 'turn') {
      expect(items[2].turn.text).toBe('Station NIX One this is CAPCOM checking in from Atlanta.');
      expect(items[2].turn.text.toLowerCase()).not.toContain('two second delay');
    }
    expect(items[3]?.kind).toBe('musicDrop');
  });

  test('LARRY_CAPCOM_GRIEVANCES rotates 24 distinct Atlanta Mission Control angles with zero 47-tabs cliché repeats', () => {
    expect(LARRY_CAPCOM_GRIEVANCES.length).toBeGreaterThanOrEqual(20);
    const seen = new Set<string>();
    for (let ep = 1; ep <= LARRY_CAPCOM_GRIEVANCES.length; ep++) {
      const g = pickLarryCapcomGrievance(ep, 1);
      expect(g.toLowerCase()).not.toContain('47');
      expect(g.toLowerCase()).not.toContain('browser tab');
      expect(g.toLowerCase()).not.toContain('terminal tab');
      seen.add(g);
    }
    expect(seen.size).toBe(LARRY_CAPCOM_GRIEVANCES.length);
    // Orbit Cycle 2 rotates offset so same episode number gets a fresh grievance
    expect(pickLarryCapcomGrievance(15, 2)).not.toBe(pickLarryCapcomGrievance(15, 1));
  });
});
