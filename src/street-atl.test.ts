import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STREET_FORMATS, STREET_TOPICS, StreetAtlScheduler } from './street-atl.ts';

describe('StreetAtlScheduler — Zero-Repeat Formats, Dynamic Theme Waves & 20-Theme Deck', () => {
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

  test('rotates all 6 field-radio formats with zero repeats per deck and removes "argue the other side" formula', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-street-fmt-'));
    try {
      const sched = new StreetAtlScheduler(dir, 5);
      await sched.load();

      const seenFormats: string[] = [];
      for (let i = 0; i < STREET_FORMATS.length; i++) {
        const combo = sched.nextCombo();
        seenFormats.push(combo.format.id);
        await sched.recordCompleted();
      }
      expect(STREET_FORMATS.length).toBe(6);
      expect(new Set(seenFormats).size).toBe(6);
      expect(STREET_FORMATS.some((f) => f.id === 'one-deep-story' && f.singleGuest)).toBe(true);

      // Verify the old "argue the exact opposite side" / "completely disagrees" trope is gone from source
      const src = await readFile(join(import.meta.dir, 'street-atl.ts'), 'utf8');
      expect(src).not.toMatch(/argue the exact opposite side/i);
      expect(src).not.toMatch(/find someone (?:who )?completely disagrees/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('auto-generates deduplicated fresh dynamic story waves and retires used themes cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-street-dyn-'));
    try {
      const sched = new StreetAtlScheduler(dir, 5);
      await sched.load();

      const mockOllama = async () =>
        JSON.stringify({
          topics: [
            // Duplicate of a static topic title — MUST be filtered out!
            {
              title: STREET_TOPICS[0]!.title,
              questionHook: 'Duplicate that should be skipped cleanly.',
              act1Angle: 'Skip me',
              act2Angle: 'Skip me',
            },
            {
              title: 'Secret Atlanta Patio Wi-Fi Wars',
              questionHook: 'Which BeltLine coffee patio actually lets you ship code without dropping SSH?',
              act1Angle: 'Barista reveals the unspoken table etiquette.',
              act2Angle: 'Regular builds a portable LTE failover rig.',
            },
            {
              title: 'MARTA Turnstile Urban Legends',
              questionHook: 'What is the strangest true commuter tech moment you witnessed on MARTA?',
              act1Angle: 'Sound designer samples station chimes.',
              act2Angle: 'Commuter tracks ghost train displays.',
            },
            {
              title: 'Midnight Waffle House Coding Stories',
              questionHook: 'Ever deploy production code from a booth at 2 AM?',
              act1Angle: 'SRE recalls a hashbrown-fueled outage save.',
              act2Angle: 'Cook shares the wildest laptop setup seen at the counter.',
            },
          ],
        });

      const first = await sched.resolveFreshTopic(mockOllama, 'Piedmont Park');
      expect(first.isDynamic).toBe(true);
      expect(first.topic.title).not.toBe(STREET_TOPICS[0]!.title);
      await sched.recordCompleted(first.topic.id);

      const second = await sched.resolveFreshTopic(mockOllama, 'BeltLine');
      expect(second.isDynamic).toBe(true);
      expect(second.topic.id).not.toBe(first.topic.id);

      // Fail-open check: if Ollama throws on a fresh scheduler, falls back to curated deck
      const sched2 = new StreetAtlScheduler(join(dir, 'fallback'), 5);
      const fb = await sched2.resolveFreshTopic(async () => {
        throw new Error('hex busy');
      });
      expect(fb.isDynamic).toBe(false);
      expect(fb.topic.title.length).toBeGreaterThan(5);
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
