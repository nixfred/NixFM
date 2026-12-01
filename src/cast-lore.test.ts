import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHostLorePromptBlock, isSafeShowMemory, StudioLoreJournal } from './cast-lore.ts';

describe('Hosts Long-Term Memory (StudioLoreJournal)', () => {
  test('guardrails reject private/PII/secret/listener items and allow show banter', () => {
    expect(isSafeShowMemory('Maya refuses to tolerate any dashboard with a vertical page scrollbar.')).toBe(true);
    expect(isSafeShowMemory('Caller John at 10.0.0.55 asked about passwords.')).toBe(false);
    expect(isSafeShowMemory('Email fred@example.com for API key sk-123456')).toBe(false);
    expect(isSafeShowMemory('Call 404-555-1212 about medical health info')).toBe(false);
    expect(isSafeShowMemory('Mentioned /etc/nixfm/env secrets file')).toBe(false);
    expect(isSafeShowMemory('Listener from Boston said hi')).toBe(false);
  });

  test('dedupes, caps 3 items per host per talk, retrieves pair dynamic, and respects ~300 token budget', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-lore-'));
    try {
      const j = new StudioLoreJournal(dir);
      await j.load();
      const saved = j.addHostItems(
        [
          { host: 'Maya', kind: 'opinion', text: 'Maya insists Wayland tiling beats floating windows every day.', tags: ['wayland', 'tiling'] },
          { host: 'Maya', kind: 'opinion', text: 'Maya insists Wayland tiling beats floating windows every single day.', tags: ['wayland'] }, // dup
          { host: 'Maya', kind: 'joke', text: 'Maya calls every ugly scrollbar a felony against design.', tags: ['scrollbar', 'ui'] },
          { host: 'Maya', kind: 'nickname', text: 'Maya nicknames Devon the Proxmox Snapshot Sheriff.', tags: ['proxmox'] },
          { host: 'Maya', kind: 'callback', text: 'Fourth item should be capped at 3 per host per talk.', tags: ['extra'] },
          { host: 'Devon', kind: 'opinion', text: 'Devon swears quiet 128 GB unified memory rigs beat noisy racks.', tags: ['homelab', 'memory'] },
        ],
        {
          hosts: ['Maya', 'Devon'],
          dynamic: 'friendly design vs ops rivalry',
          note: 'Maya grades Devon on zero-scroll UI while Devon grades her on idle wattage.',
        },
      );
      expect(saved).toBe(4); // 3 for Maya (incl dup refresh) + 1 for Devon

      const ret = await j.retrieveForPair(['Maya', 'Devon'], 'Wayland tiling dashboard on Proxmox homelab', {
        skipTranscriptRecall: true,
      });
      expect(ret).not.toBeNull();
      expect(ret!.pair?.dynamic).toBe('friendly design vs ops rivalry');
      expect(ret!.items.length).toBeGreaterThanOrEqual(2);
      expect(ret!.items.length).toBeLessThanOrEqual(4);

      const prompt = buildHostLorePromptBlock(['Maya', 'Devon'], j.recent(3), [], undefined, ret);
      const memSection = prompt.slice(prompt.indexOf('CAST LONG-TERM MEMORY'));
      expect(memSection.length).toBeLessThanOrEqual(1200); // ~300 tokens cap
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('corrupt host-memory.json falls back cleanly to StudioLoreJournal FIFO without crashing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-lore-corrupt-'));
    try {
      await writeFile(join(dir, 'host-memory.json'), '{not valid json!!!');
      const j = new StudioLoreJournal(dir);
      await j.load();
      const ret = await j.retrieveForPair(['Stuart', 'Larry'], 'compressor settings', { skipTranscriptRecall: true });
      expect(ret).toBeNull();
      const prompt = buildHostLorePromptBlock(['Stuart', 'Larry'], j.recent(3), [], undefined, ret);
      expect(prompt).toContain('RECENT STUDIO CONTINUITY');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('week-scale transcript JSONL recall finds prior host quote and skips listener Q&A', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-lore-tx-'));
    try {
      await mkdir(join(dir, 'transcripts'), { recursive: true });
      const oldTs = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const lines = [
        JSON.stringify({
          id: '001000-qa-1234',
          type: 'talk',
          title: 'Listener Question on Wayland Tiling',
          startedAt: oldTs,
          hosts: [{ slot: 'host1', name: 'Maya' }],
          lines: [{ speaker: 'host1', text: 'Maya talking about Wayland tiling compositor ergonomics for a listener.' }],
        }),
        JSON.stringify({
          id: '001001-talk-1235',
          type: 'talk',
          title: 'Wayland Tiling Compositors & Hyprland Config',
          startedAt: oldTs,
          hosts: [{ slot: 'host1', name: 'Maya' }, { slot: 'host2', name: 'Devon' }],
          lines: [
            { speaker: 'host1', text: 'Once you move to a clean Wayland tiling compositor like Hyprland, floating windows feel sluggish.' },
          ],
        }),
      ].join('\n');
      await writeFile(join(dir, 'transcripts', '2026-11-28.jsonl'), lines + '\n');

      const j = new StudioLoreJournal(dir);
      await j.load();
      const prior = await j.recallPriorTopicLine(['Maya', 'Devon'], 'Wayland tiling compositor Hyprland review');
      expect(prior).not.toBeNull();
      expect(prior!).toContain('You said this before');
      expect(prior!).toContain('Maya');
      expect(prior!).toContain('Wayland tiling compositor');
      expect(prior!).not.toContain('Listener Question');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
