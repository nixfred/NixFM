import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  capRoundtableItems,
  parseRoundtableDialogue,
  pickFiveRoundtableHosts,
  ROUNDTABLE_TOPICS,
  roundtableBudget,
  RoundtableScheduler,
  type RoundtableStitchItem,
} from './roundtable.ts';

describe('5-Host Studio Roundtable Engine', () => {
  test('picks 5 distinct hosts with unique slots and real voices including Larry', () => {
    const hosts = pickFiveRoundtableHosts(['Stuart', 'Devon', 'Vera', 'Claire', 'Larry'], 'am_eric');
    expect(hosts.length).toBe(5);
    expect(new Set(hosts.map((h) => h.name)).size).toBe(5);
    expect(new Set(hosts.map((h) => h.slot)).size).toBe(5);
    expect(hosts.find((h) => h.name === 'Larry')?.slot).toBe('larry');
    expect(hosts.find((h) => h.name === 'Larry')?.voice).toBe('am_eric');
    expect(hosts.find((h) => h.name === 'Devon')?.voice).toBe('paul');
    expect(hosts.find((h) => h.name === 'Vera')?.voice).toBe('vera');
  });

  test('parses 5-host dialogue turns + SFX and strips stage directions cleanly', () => {
    const hosts = pickFiveRoundtableHosts(['Stuart', 'Devon', 'Vera', 'Claire', 'Larry'], 'am_eric');
    const raw = `
[SFX:RADIO_STINGER]
STUART: Welcome to the five-host roast of Fred Nix!
DEVON: (giggles) Honestly, the man has two hundred repos and still pushes at three AM.
VERA: (excitedly) At least he gave me Channel Two!
CLAIRE: Zero open ports, zero sleep, one hundred percent chaos.
LARRY: I live on his server and even I think he needs a nap.
    `;
    const parsed = parseRoundtableDialogue(raw, hosts);
    const turns = parsed.filter((x) => x.kind === 'turn');
    expect(turns.length).toBe(5);
    expect(new Set(turns.map((t) => (t as any).name)).size).toBe(5);
    expect((turns[1] as any).text).not.toContain('(giggles)');
    expect((turns[2] as any).text).not.toContain('(excitedly)');
  });

  test('RoundtableScheduler cycles all topics exhaustively without repeats', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-rt-test-'));
    try {
      const sched = new RoundtableScheduler(dir, 16);
      await sched.load();
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDTABLE_TOPICS.length; i++) {
        seen.add(sched.nextTopic().id);
        await sched.recordCompleted();
      }
      expect(seen.size).toBe(ROUNDTABLE_TOPICS.length);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('roundtableBudget and capRoundtableItems strictly prevent 70-turn rambling roundtables', () => {
    for (const t of ROUNDTABLE_TOPICS) {
      expect(t.targetMinutes).toBeLessThanOrEqual(3);
    }
    const b = roundtableBudget(3);
    expect(b.hardMaxTurns).toBe(18);
    expect(b.hardMaxWords).toBe(460);

    const bloated: RoundtableStitchItem[] = [];
    for (let i = 0; i < 74; i++) {
      if (i % 10 === 0) bloated.push({ kind: 'sfx', sfx: 'RADIO_STINGER' });
      bloated.push({
        kind: 'turn',
        speaker: 'host1',
        name: 'Devon',
        voice: 'paul',
        text: `Turn ${i + 1}: Devon grumbles about tmux and server logs across twenty crisp spoken words right here in the Atlanta booth.`,
      });
    }
    const capped = capRoundtableItems(bloated, b.hardMaxTurns, b.hardMaxWords);
    const keptTurns = capped.filter((x) => x.kind === 'turn');
    expect(keptTurns.length).toBeLessThanOrEqual(18);
    expect(keptTurns.length).toBeGreaterThanOrEqual(10);
    expect(capped[capped.length - 1]?.kind).toBe('turn');
  });
});
