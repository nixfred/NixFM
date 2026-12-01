import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectRecentNixfmCommits,
  collectRecentShowMoments,
  finalizeMirrorTurns,
  isLarryMirrorEnabled,
  LarryMirrorScheduler,
  sanitizeMirrorSpokenLine,
} from './larry-mirror.ts';
import { expandSpokenGeoAbbreviations, prepareForTts } from './pronunciation.ts';

describe('Geo Shoutout Pronunciation & Larry Looks in the Mirror', () => {
  test('expands US states and country codes so Rocklin CA becomes Rocklin, California', () => {
    expect(expandSpokenGeoAbbreviations('Shout out to Rocklin, CA!')).toBe('Shout out to Rocklin, California!');
    expect(expandSpokenGeoAbbreviations('Shout out to Rockland CA tonight')).toBe('Shout out to Rockland, California tonight');
    expect(expandSpokenGeoAbbreviations('Copenhagen, 84, DK')).toBe('Copenhagen, Denmark');
    expect(expandSpokenGeoAbbreviations('Amsterdam, NH, NL')).toBe('Amsterdam, the Netherlands');
    expect(expandSpokenGeoAbbreviations('Dublin, L, IE')).toBe('Dublin, Ireland');
    expect(expandSpokenGeoAbbreviations('Seattle East, WA')).toBe('Seattle East, Washington');
    expect(prepareForTts('Big shout out to Rocklin, CA and Copenhagen, 84, DK!')).toContain('Rocklin, California');
    expect(prepareForTts('Big shout out to Rocklin, CA and Copenhagen, 84, DK!')).toContain('Copenhagen, Denmark');
  });

  test('LarryMirrorScheduler defaults OFF, enforces 12-15 cadence, blocks back-to-back specials, and alternates critic host', async () => {
    expect(isLarryMirrorEnabled({})).toBe(false);
    expect(isLarryMirrorEnabled({ LARRY_MIRROR_ENABLED: '1' })).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), 'nixfm-mirror-sched-'));
    try {
      const s = new LarryMirrorScheduler(dir);
      await s.load();
      const iv = s.getState().nextInterval;
      expect(iv).toBeGreaterThanOrEqual(12);
      expect(iv).toBeLessThanOrEqual(15);

      for (let i = 0; i < iv; i++) await s.recordOtherTalk();
      expect(s.isDue(true, { LARRY_MIRROR_ENABLED: '1' })).toBe(false); // never back-to-back with special!
      expect(s.isDue(false, {})).toBe(false); // default OFF
      expect(s.isDue(false, { LARRY_MIRROR_ENABLED: '1' })).toBe(true);

      await s.recordCompleted('Claire', 'Opening meta riff');
      const next = s.pickCriticHost([{ name: 'Claire' }, { name: 'Stuart' }]);
      expect(next.name).toBe('Stuart'); // alternated away from Claire

      // Persistence across restart
      const s2 = new LarryMirrorScheduler(dir);
      await s2.load();
      expect(s2.getState().lastCriticHost).toBe('Claire');
      expect(s2.getState().totalRuns).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('collectRecentShowMoments skips Q&A/bumpers, finds real quotes, and scrubs commits/lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-mirror-in-'));
    try {
      await mkdir(join(dir, 'transcripts'), { recursive: true });
      const nowIso = new Date().toISOString();
      const jsonl = [
        JSON.stringify({
          id: '003000-qa-1',
          type: 'talk',
          title: 'Listener Question from Bob',
          startedAt: nowIso,
          durationSec: 60,
          hosts: [{ slot: 'host1', name: 'Claire' }],
          lines: [{ speaker: 'host1', text: 'Bob asked us a question about his home setup.' }],
        }),
        JSON.stringify({
          id: '003001-talk-2',
          type: 'talk',
          title: 'Omarchy Zero-Scroll Dashboards',
          startedAt: nowIso,
          durationSec: 195,
          hosts: [{ slot: 'host1', name: 'Maya' }, { slot: 'host2', name: 'Devon' }],
          lines: [
            { speaker: 'host1', text: 'Honestly, a vertical scrollbar on a dashboard ruins the whole cockpit feel.' },
            { speaker: 'host2', text: 'Honestly, Devon here, I just care if ZFS scrubs finish cleanly.' },
            { speaker: 'host1', text: 'You can have both clean ZFS telemetry and zero page scrolling at once.' },
            { speaker: 'host2', text: 'Honestly, fair point Maya, I will tighten the columns tonight.' },
            { speaker: 'host1', text: 'Honestly, that is progress. Back to Official Omarchy Radio.' },
          ],
        }),
      ].join('\n');
      await writeFile(join(dir, 'transcripts', '2026-12-01.jsonl'), jsonl + '\n');

      const { moments, weakness } = await collectRecentShowMoments(join(dir, 'transcripts'));
      expect(moments.length).toBe(1);
      expect(moments[0]!.host).toBe('Maya');
      expect(weakness).toContain('honestly');

      await writeFile(
        join(dir, 'recent-commits.json'),
        JSON.stringify({
          commits: [
            { at: nowIso, subject: 'feat: smooth audio on 10.0.0.46 /etc/nixfm/env sk-1234567890abcdef' },
          ],
        }),
      );
      const commits = await collectRecentNixfmCommits(dir, dir);
      expect(commits.length).toBe(1);
      expect(commits[0]!.subject).not.toMatch(/10\.0\.0\.46|\/etc\/nixfm|sk-1234/);

      const safeLine = sanitizeMirrorSpokenLine(
        'Check StudioLoreJournal and buildTalkSegment in producer.ts with LARRY_FEED at 10.0.0.46:7700 and /var/lib/nixfm/foo.json',
        (s) => s,
      );
      expect(safeLine).not.toMatch(/StudioLoreJournal|buildTalkSegment|producer\.ts|LARRY_FEED|10\.0\.0\.46|7700|\/var\/lib/);
      expect(safeLine).toContain('the studio memory system');

      // Ensure 16-turn script keeps final self-grade + critic wink instead of chopping turn 15-16
      const sixteen = Array.from({ length: 16 }, (_, i) => ({
        speaker: (i % 2 === 0 ? 'host2' : 'host1') as 'host1' | 'host2',
        text: i === 14 ? 'I give myself a B plus.' : i === 15 ? 'Nice try Larry, back to the music.' : `Turn ${i}`,
      }));
      const fin = finalizeMirrorTurns(sixteen);
      expect(fin.length).toBeLessThanOrEqual(14);
      expect(fin[fin.length - 2]!.text).toContain('B plus');
      expect(fin[fin.length - 1]!.speaker).toBe('host1');
      expect(fin[fin.length - 1]!.text).toContain('Nice try Larry');

      // If script ends on Larry (host2), finalizeMirrorTurns appends a host1 wink AFTER capping
      const endsOnLarry = sixteen.slice(0, 15);
      const fin2 = finalizeMirrorTurns(endsOnLarry);
      expect(fin2[fin2.length - 1]!.speaker).toBe('host1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
