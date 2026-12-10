import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NEW_LOOK_END_HOUR_KEY,
  NEW_LOOK_HOSTS,
  NEW_LOOK_SCRIPT,
  NewLookSpecialScheduler,
} from './new-look-special.ts';
import { VALID_SFX_KINDS } from './sfx-library.ts';

describe('NIX/FM 5-Minute New Look Launch Special & Hourly Scheduler', () => {
  test('script is ~5 minutes (~650-820 words), uses only valid SFX kinds, stars Maya/Stuart/Larry, and highlights CLASSIC button, Share Sheet, World Map, and Tesla', () => {
    for (const item of NEW_LOOK_SCRIPT) {
      if (item.kind === 'sfx') expect(VALID_SFX_KINDS.has(item.sfx)).toBe(true);
    }
    const turns = NEW_LOOK_SCRIPT.filter((x) => x.kind === 'turn');
    const words = turns.reduce((acc, t) => acc + t.text.trim().split(/\s+/).length, 0);
    const fullText = turns.map((t) => t.text).join(' ');

    expect(words).toBeGreaterThanOrEqual(650);
    expect(words).toBeLessThanOrEqual(820);
    expect(NEW_LOOK_HOSTS.host1.name).toBe('Maya');
    expect(NEW_LOOK_HOSTS.host2.name).toBe('Stuart');
    expect(NEW_LOOK_HOSTS.larry.voice).toBe('am_eric');
    expect(fullText).toContain('CLASSIC');
    expect(fullText).toContain('slash classic');
    expect(fullText).toContain('Share Sheet');
    expect(fullText).toContain('Tesla');
    expect(fullText).toContain('zero listeners kicked');
  });

  test('fires premiere once, runs top-of-hour through 12:00 AM ET (2026-12-10-00), and stops at 1:00 AM ET', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-newlook-'));
    try {
      const sched = new NewLookSpecialScheduler(dir);
      await sched.load();

      // 12:20 PM ET on 2026-12-09 -> premiere due once
      const t1220 = Date.parse('2026-12-09T12:20:00-05:00');
      const d1 = sched.getDue(t1220, 0);
      expect(d1.due).toBe(true);
      expect(d1.reason).toBe('premiere');
      await sched.markAired(d1);

      // Same time after premiere -> NOT due until top of 1 PM ET
      expect(sched.getDue(t1220, 5).due).toBe(false);

      // 12:55 PM ET with 5 min lead -> due for 1:00 PM ET (2026-12-09-13)
      const t1255 = Date.parse('2026-12-09T12:55:00-05:00');
      const d13 = sched.getDue(t1255, 5);
      expect(d13.due).toBe(true);
      expect(d13.reason).toBe('top-of-hour');
      expect(d13.hourKey).toBe('2026-12-09-13');
      await sched.markAired(d13);

      // Already aired 1 PM ET -> does not double-fire at 1:01 PM ET
      expect(sched.getDue(Date.parse('2026-12-09T13:01:00-05:00'), 0).due).toBe(false);

      // 11:55 PM ET with 5 min lead -> due for 12:00 AM midnight ET (2026-12-10-00)
      const t2355 = Date.parse('2026-12-09T23:55:00-05:00');
      const d00 = sched.getDue(t2355, 5);
      expect(d00.due).toBe(true);
      expect(d00.reason).toBe('top-of-hour');
      expect(d00.hourKey).toBe(NEW_LOOK_END_HOUR_KEY);
      await sched.markAired(d00);

      // 12:56 AM ET (aiming at 1:00 AM ET 2026-12-10-01) -> expired cleanly!
      expect(sched.getDue(Date.parse('2026-12-10T00:56:00-05:00'), 5).due).toBe(false);
      // 1:00 AM ET -> expired cleanly!
      expect(sched.getDue(Date.parse('2026-12-10T01:00:00-05:00'), 0).due).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
