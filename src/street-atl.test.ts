import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STREET_TOPICS, StreetAtlScheduler } from './street-atl.ts';

describe('StreetAtlScheduler — Zero-Repeat 20-Theme Man-on-the-Street Deck', () => {
  test('deals all 20 distinct street topics without repeating any topic before deck exhaustion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-street-test-'));
    try {
      const sched = new StreetAtlScheduler(dir, 5);
      await sched.load();

      const seenTopics: string[] = [];
      for (let i = 0; i < STREET_TOPICS.length; i++) {
        const combo = sched.nextCombo();
        seenTopics.push(combo.topic.id);
        await sched.recordCompleted();
      }
      // Every single one of the 20 topics aired once with zero repeats
      expect(new Set(seenTopics).size).toBe(STREET_TOPICS.length);
      // The old repetitive AI workflow clinic should NOT be forced first
      expect(seenTopics[0]).not.toBe('ai-workflow-clinic');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('upgrades legacy street-atl-state.json seamlessly and persists topic history across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-street-legacy-'));
    try {
      // Simulate pre-upgrade state file with no topicDeck field
      await writeFile(
        join(dir, 'street-atl-state.json'),
        JSON.stringify({
          talksSinceLast: 18,
          totalProduced: 12,
          landmarkDeck: ['beltline-eastside', 'tech-square'],
          recentLandmarks: ['piedmont-park'],
          catalogSize: 25,
          basicDeck: ['realtor-chatgpt'],
          expertDeck: ['rust-systems'],
        }),
      );

      const sched1 = new StreetAtlScheduler(dir, 18);
      await sched1.load();
      const first = sched1.nextCombo();
      expect(first.topic.id).not.toBe('ai-workflow-clinic');
      await sched1.recordCompleted();

      // Reload fresh instance simulating producer restart -> must advance to a DIFFERENT topic
      const sched2 = new StreetAtlScheduler(dir, 18);
      await sched2.load();
      const second = sched2.nextCombo();
      expect(second.topic.id).not.toBe(first.topic.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
