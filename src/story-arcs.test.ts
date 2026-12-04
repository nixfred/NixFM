import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureMandatoryCallbackInTurns,
  getRelationshipCount,
  lookupHostRelationship,
  StoryArcEngine,
} from './story-arcs.ts';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe('StoryArcEngine, All-36 Host Relationships & Mandatory Callbacks', () => {
  test('maps ALL 36 unique bilateral relationships across the 9 studio hosts symmetrically', () => {
    const hosts = ['Marcus', 'Anna', 'Devon', 'Vera', 'Stuart', 'Maya', 'Claire', 'Nora', 'Larry'];
    expect(getRelationshipCount()).toBe(36);
    for (let i = 0; i < hosts.length; i++) {
      for (let j = i + 1; j < hosts.length; j++) {
        const ab = lookupHostRelationship(hosts[i]!, hosts[j]!);
        const ba = lookupHostRelationship(hosts[j]!, hosts[i]!);
        expect(ab).not.toBeNull();
        expect(ba).toEqual(ab);
        expect(ab!.dynamic.length).toBeGreaterThan(8);
        expect(ab!.insideJoke.length).toBeGreaterThan(10);
      }
    }
  });

  test('advances a 5-chapter serialized story arc end-to-end, retires it to Hall of Fame, and auto-mints a brand-new 5-chapter saga', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-arcs-'));
    tmpDirs.push(dir);
    const engine = new StoryArcEngine(dir);
    await engine.load();

    await engine.recordAiredGimmick({
      id: 'w3-dotfile',
      wave: 3,
      slot: 7,
      title: 'Dotfile Addiction Intervention',
      hosts: ['Marcus', 'Maya'],
      callbackSeed: 'Maya got caught tweaking Waybar padding for four hours.',
      airedAt: new Date().toISOString(),
    });

    const packet = engine.buildMandatoryShowrunnerPacket(['Nora', 'Devon']);
    expect(packet.selectedArc).not.toBeNull();
    expect(packet.selectedArc!.id).toBe('s1-phantom-fiber-rack2');
    expect(packet.promptBlock).toContain('The Mystery Unlabeled Cat6 Cable Behind Rack 2');
    expect(packet.promptBlock).toContain('Dotfile Addiction Intervention');
    expect(packet.promptBlock).toContain('Chapter 1/5: HOOK');

    // Run all 5 chapters through to finale!
    const arcId = packet.selectedArc!.id;
    let mintedTitle: string | undefined;
    for (let ch = 1; ch <= 5; ch++) {
      const res = await engine.recordArcBeatAired(arcId, ['Nora', 'Devon'], `Episode Ch ${ch}`);
      if (ch < 5) {
        expect(res.completedTitle).toBeUndefined();
      } else {
        expect(res.completedTitle).toBe('The Phantom Fiber Line Behind Rack 2');
        mintedTitle = res.mintedTitle;
      }
    }

    expect(mintedTitle).toBeTruthy();
    const st = engine.getStatus();
    expect(st.totalChaptersAired).toBe(5);
    expect(st.totalArcsCompleted).toBe(1);
    expect(st.completedHallOfFame.length).toBe(1);
    expect(st.activeArcs.some((a) => a.title === mintedTitle)).toBe(true);
    expect(st.activeArcs.some((a) => a.title === 'The Phantom Fiber Line Behind Rack 2')).toBe(false);
  });

  test('ensureMandatoryCallbackInTurns preserves scripts that already have a callback and injects a real callback when missing', () => {
    const sterile = [
      { name: 'Anna', text: 'Linux 6.14 improves scheduler latency on AMD chips.' },
      { name: 'Devon', text: 'Benchmarks show 8 percent faster compile times under load.' },
      { name: 'Anna', text: 'Click the graphic to open the link for the full patch notes.' },
    ];
    const enforced = ensureMandatoryCallbackInTurns(sterile, {
      hosts: ['Anna', 'Devon'],
      featuredGimmick: {
        id: 'w3-sudo',
        wave: 3,
        slot: 2,
        title: 'The Sudo Shuffle',
        hosts: ['Claire', 'Larry'],
        callbackSeed: 'Claire revoked Larry mid-sentence.',
        airedAt: new Date().toISOString(),
      },
    });
    expect(enforced.injected).toBe(true);
    expect(enforced.turns.map((t) => t.text).join(' ')).toContain('The Sudo Shuffle');

    // Already has a callback -> untouched!
    const alreadyRich = [
      { name: 'Anna', text: 'Remember when Stuart bolted that lockbox over the booth thermostat?' },
      { name: 'Devon', text: 'Do not remind me, my rack still misses 58 degrees.' },
      { name: 'Anna', text: 'Click the graphic to open the link!' },
    ];
    const untouched = ensureMandatoryCallbackInTurns(alreadyRich, { hosts: ['Anna', 'Devon'] });
    expect(untouched.injected).toBe(false);
  });
});
