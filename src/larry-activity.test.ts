import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildScrubbedDigest,
  isLarryFeedEnabled,
  LarryActivityFeed,
  parseAllowlistText,
  scrubActivityString,
} from './larry-activity.ts';

describe('Real Larry 12h Activity Digest & Scrubber', () => {
  const allowlist = parseAllowlistText('nixfm-radio\nnixfred.com\nomarchy.nixfred.com\n# comment\nsubwave\n');

  test('scrubber strips secrets, keys, IPs, hostnames, paths, emails, phones, and truncates to 100 chars', () => {
    const nasty =
      'fix(auth): rotated sk-proj-abc1234567890XYZ ghp_1234567890abcdef1234 xai-secret987654321 hf_AbCdEfGhIjKlMn ' +
      'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig token=mySecret123 password=hunter2 ' +
      'on 10.0.0.46 and 2001:db8:85a3::8a2e:370:7334 whi.tail0940f.ts.net:8790 pi@larry for-nixfred ' +
      '/home/pi/.config/larry/secrets.env /etc/nixfm/env fred@example.com 404-555-0199 shipped smooth audio';
    const cleaned = scrubActivityString(nasty, 100);
    expect(cleaned.length).toBeLessThanOrEqual(100);
    expect(cleaned).not.toMatch(/sk-proj|ghp_|xai-|hf_|Bearer|eyJhbG|mySecret|hunter2/i);
    expect(cleaned).not.toMatch(/10\.0\.0\.46|2001:db8|ts\.net|pi@larry|for-nixfred/i);
    expect(cleaned).not.toMatch(/\/home\/|\/etc\/|fred@example\.com|404-555-0199/i);
    expect(cleaned).toContain('shipped smooth audio');

    const longCommit = 'fix(tts): ' + 'word '.repeat(40);
    expect(scrubActivityString(longCommit, 100).length).toBeLessThanOrEqual(100);
  });

  test('allowlist drops non-allowlisted repos and private topics completely', () => {
    const now = new Date();
    const fresh = new Date(now.getTime() - 3600_000).toISOString();
    const stale = new Date(now.getTime() - 20 * 3600_000).toISOString();
    const digest = buildScrubbedDigest(
      [
        { id: '1', source: 'git', project: 'nixfm-radio', summary: 'fix(tts): smooth omartchi pronunciation', at: fresh },
        { id: '2', source: 'git', project: 'remove-your-data', summary: 'cleaned personal broker entries', at: fresh },
        { id: '3', source: 'git', project: 'job.command.center.nixnet', summary: 'updated interview pipeline', at: fresh },
        { id: '4', source: 'lgms-decision', project: 'projects/nixfm-radio', summary: 'Updated salary and password docs', at: fresh },
        { id: '5', source: 'git', project: 'nixfm-radio', summary: 'old commit outside 12h window', at: stale },
        { id: '6', source: 'git', project: 'subwave', summary: 'feat: improved DJ deck shuffle balance', at: fresh },
      ],
      allowlist,
      { now },
    );
    expect(digest.items.map((i) => i.project)).toEqual(['nixfm-radio', 'subwave']);
    expect(digest.items.length).toBe(2);
  });

  test('fail-closed: if scrubber throws, returns empty digest instead of partial output', () => {
    const now = new Date();
    const fresh = new Date(now.getTime() - 1000).toISOString();
    const digest = buildScrubbedDigest(
      [{ id: '1', source: 'git', project: 'nixfm-radio', summary: 'valid commit', at: fresh }],
      allowlist,
      {
        now,
        scrubber: () => {
          throw new Error('boom');
        },
      },
    );
    expect(digest.items).toEqual([]);
  });

  test('LARRY_FEED env flag defaults OFF, and rotates max 2 items per 6 hours when enabled', async () => {
    expect(isLarryFeedEnabled({})).toBe(false);
    expect(isLarryFeedEnabled({ LARRY_FEED: '0' })).toBe(false);
    expect(isLarryFeedEnabled({ LARRY_FEED: '1' })).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), 'nixfm-larry-act-'));
    try {
      const now = new Date().toISOString();
      await writeFile(
        join(dir, 'larry-activity.json'),
        JSON.stringify({
          generatedAt: now,
          windowHours: 12,
          items: [
            { id: 'a1', source: 'git', project: 'nixfm-radio', summary: 'fixed stream auto-reconnect', at: now },
            { id: 'a2', source: 'git', project: 'nixfm-radio', summary: 'fixed topic poll vote handler', at: now },
            { id: 'a3', source: 'git', project: 'subwave', summary: 'tuned DJ rotation weights', at: now },
          ],
        }),
      );
      const feed = new LarryActivityFeed(dir);
      await feed.load();

      // Default OFF returns empty
      expect(await feed.buildPromptBlock('talk', {})).toBe('');

      // Enabled: first call picks 2 items, second call picks remaining 1, third call returns empty (6h rotation)
      const block1 = await feed.buildPromptBlock('talk', { LARRY_FEED: '1' });
      expect(block1).toContain('REAL LARRY ACTIVITY (LAST 12H)');
      expect(block1).toContain('fixed stream auto-reconnect');
      expect(block1).toContain('fixed topic poll vote handler');
      expect(block1).not.toContain('tuned DJ rotation weights');

      const block2 = await feed.buildPromptBlock('dropin', { LARRY_FEED: '1' });
      expect(block2).toContain('tuned DJ rotation weights');
      expect(block2).not.toContain('fixed stream auto-reconnect');

      const block3 = await feed.buildPromptBlock('qa', { LARRY_FEED: '1' });
      expect(block3).toBe('');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
