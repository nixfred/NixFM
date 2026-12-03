import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractPublicUrls, formatRelativeAge, FredLongTermMemory } from './fred-memory.ts';

describe('FredLongTermMemory (persistent long-term recall of verified Fred comments)', () => {
  test('persists verified Fred comments, scrubs secrets/private IPs, and recalls recent + related across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-fredmem-'));
    try {
      const mem = new FredLongTermMemory(dir);
      await mem.load();

      await mem.record({
        source: 'studio-line',
        at: '2026-11-28T15:00:00Z',
        comment: 'Hey Larry, check out https://github.com/JustVugg/colibri for running huge MoE models on hex (not 10.0.0.46)!',
        hosts: ['Anna', 'Larry'],
        replySummary: 'Larry explained Colibri keeps hot experts on hex Radeon 8060S Vulkan GPU and streams cold experts from NVMe.',
      });
      await mem.record({
        source: 'studio-banner',
        at: '2026-12-01T18:00:00Z',
        comment: 'Hey everyone, Channel 2 countdown is live right now!',
      });
      await mem.record({
        source: 'youtube-verified',
        at: '2026-12-02T20:00:00Z',
        comment: 'Love the new Omachee pronunciation on Channel 2.',
      });
      await mem.record({
        source: 'studio-line',
        at: '2026-12-02T21:10:00Z',
        comment: 'Hey guys, thanks for listening, tell me how we could use it on hex?',
      });

      // Reload fresh instance from disk to verify cross-restart persistence
      const mem2 = new FredLongTermMemory(dir);
      await mem2.load();
      expect(mem2.count()).toBe(4);
      expect(mem2.all()[0]!.comment).not.toContain('10.0.0.46');
      expect(mem2.all()[0]!.urls).toContain('https://github.com/JustVugg/colibri');

      const block = await mem2.buildPromptBlock('How does Colibri work on hex with MoE models?', {
        recentLimit: 2,
        relatedLimit: 2,
        now: new Date('2026-12-02T21:20:00Z'),
      });
      expect(block).toContain('FRED LONG-TERM STUDIO MEMORY');
      expect(block).toContain('10m ago');
      expect(block).toContain('JustVugg/colibri');
      expect(block).toContain('Past Callback');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('extractPublicUrls and formatRelativeAge handle edge cases cleanly', () => {
    expect(extractPublicUrls('check github.com/JustVugg/colibri and https://nixfred.com.')).toEqual([
      'github.com/JustVugg/colibri',
      'https://nixfred.com',
    ]);
    expect(formatRelativeAge('2026-12-02T21:19:30Z', new Date('2026-12-02T21:20:00Z'))).toBe('just now');
    expect(formatRelativeAge('2026-12-02T20:50:00Z', new Date('2026-12-02T21:20:00Z'))).toBe('30m ago');
    expect(formatRelativeAge('2026-12-01T12:00:00Z', new Date('2026-12-02T21:20:00Z'))).toBe('yesterday');
  });
});
