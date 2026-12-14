import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCruisePrompt,
  CRUISE_EPISODES,
  CRUISE_PORTS,
  getCruiseClockContext,
  getCruiseTimeSlotForHour,
  OmarchyCruiseScheduler,
} from './omarchy-cruise.ts';

describe('The Omarchy World Cruise (SS Omarchy — 200 Episodes across 14 Global Ports)', () => {
  test('catalog contains exactly 200 distinct scripts across 14 ports, all 6 formats, and valid cruise_* accent voices', () => {
    expect(CRUISE_PORTS.length).toBe(14);
    expect(CRUISE_EPISODES.length).toBe(200);

    const ids = new Set(CRUISE_EPISODES.map((e) => e.id));
    const titles = new Set(CRUISE_EPISODES.map((e) => e.title));
    const roasts = new Set(CRUISE_EPISODES.map((e) => e.larryRoastLine));
    expect(ids.size).toBe(200);
    expect(titles.size).toBe(200);
    expect(roasts.size).toBe(200);

    const portIds = new Set(CRUISE_PORTS.map((p) => p.id));
    for (const ep of CRUISE_EPISODES) {
      expect(portIds.has(ep.portId)).toBe(true);
      if (ep.guestAccentVoice) {
        for (const v of ep.guestAccentVoice.split('|')) {
          expect(v.startsWith('cruise_')).toBe(true);
        }
      }
      expect(ep.keyBeats.length).toBe(3);
      expect(ep.larryRoastLine.length).toBeGreaterThan(10);
    }

    const byFormat = Object.fromEntries(
      ['port-interview', 'ship-workshop', 'deck-party', 'overserved-night', 'roast-larry', 'beginner-vs-expert'].map(
        (f) => [f, CRUISE_EPISODES.filter((e) => e.format === f).length],
      ),
    );
    expect(byFormat['port-interview']).toBe(56);
    expect(byFormat['ship-workshop']).toBe(40);
    expect(byFormat['deck-party']).toBe(32);
    expect(byFormat['overserved-night']).toBe(30);
    expect(byFormat['roast-larry']).toBe(22);
    expect(byFormat['beginner-vs-expert']).toBe(20);
  });

  test('scheduler respects real time-of-night awareness, avoids back-to-back format repeats, and exhausts all 200 scripts with zero duplicates', async () => {
    expect(getCruiseTimeSlotForHour(8)).toBe('morning');
    expect(getCruiseTimeSlotForHour(14)).toBe('afternoon');
    expect(getCruiseTimeSlotForHour(19)).toBe('sunset');
    expect(getCruiseTimeSlotForHour(23)).toBe('late-night');
    expect(getCruiseTimeSlotForHour(2)).toBe('late-night');

    const dir = await mkdtemp(join(tmpdir(), 'nixfm-cruise-sched-'));
    try {
      const sched = new OmarchyCruiseScheduler(dir, 3);
      await sched.load();
      expect(sched.isDue()).toBe(false);
      await sched.recordOtherTalk();
      await sched.recordOtherTalk();
      await sched.recordOtherTalk();
      expect(sched.isDue()).toBe(true);

      // Late-night Eastern (04:00 UTC = 11:00 PM EST) should pick an over-served or deck-party episode!
      const lateNight = new Date('2026-12-14T04:00:00Z');
      const nightPick = sched.peekNextEpisode(lateNight);
      expect(['overserved-night', 'deck-party']).toContain(nightPick.episode.format);

      // Daytime Eastern (16:00 UTC = 11:00 AM EST) should NOT pick an over-served late-night episode!
      const daytime = new Date('2026-12-14T16:00:00Z');
      const dayPick = sched.peekNextEpisode(daytime);
      expect(dayPick.episode.format).not.toBe('overserved-night');

      // Exhaust all 200 episodes with zero repeats before Voyage #2
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const pick = sched.peekNextEpisode(i % 3 === 0 ? lateNight : daytime);
        expect(seen.has(pick.episode.id)).toBe(false);
        seen.add(pick.episode.id);
        await sched.recordCompleted(pick.episode.id);
      }
      expect(seen.size).toBe(200);
      expect(sched.getState().voyageNumber).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('buildCruisePrompt injects real ship clock, over-served comedy directives, music drop markers, and Larry Starlink rules', () => {
    const overEp = CRUISE_EPISODES.find((e) => e.format === 'overserved-night')!;
    const port = CRUISE_PORTS.find((p) => p.id === overEp.portId)!;
    const clock = getCruiseClockContext(new Date('2026-12-14T04:30:00Z'), port);
    const { system, user } = buildCruisePrompt(
      overEp,
      port,
      clock,
      {
        slot1: { tag: 'HOST1', name: overEp.hosts[0]!, role: 'Host' },
        slot2: { tag: 'HOST2', name: overEp.hosts[1]!, role: 'Co-Host' },
      },
      'Omarchy Party by Thomas AKB',
    );
    expect(system).toContain('OVER-SERVED COMEDY DIRECTIVE');
    expect(system).toContain('[MUSIC_DROP]');
    expect(system).toContain('Eastern');
    expect(user).toContain(overEp.code);
    expect(user).toContain(overEp.larryRoastLine);
  });
});
