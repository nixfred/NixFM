import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ch2RequestStore, resolveCh2RequestTarget } from './ch2-requests.ts';

describe('CH 2 Request Spin (Omarchy Countdown + B-Sides)', () => {
  const tracks = [
    { track: 1, title: 'Arch Enemy (Omarchy Anthem)', artist: 'DHH & The Dotfiles' },
    { track: 14, title: 'Hyprland Midnight', artist: 'Wayland Ghosts' },
  ];
  const bsides = [
    { bside: 5, title: 'Kernel Panic Lullaby', artist: 'Atlanta Crew' },
    { bside: 42, title: 'Local GPU Groove', artist: 'Hex Silicon' },
  ];

  test('resolves countdown numbers, B-Side codes, and fuzzy title/artist queries', () => {
    expect(resolveCh2RequestTarget({ query: '#14' }, tracks, bsides)?.audioUrl).toBe('/api/ch2/track/14/audio.mp3');
    expect(resolveCh2RequestTarget({ query: 'B42' }, tracks, bsides)?.audioUrl).toBe('/api/ch2/bside/42/audio.mp3');
    expect(resolveCh2RequestTarget({ query: 'bside 5' }, tracks, bsides)?.code).toBe('B05');
    expect(resolveCh2RequestTarget({ query: 'Hyprland' }, tracks, bsides)?.num).toBe(14);
    expect(resolveCh2RequestTarget({ query: 'Hex Silicon' }, tracks, bsides)?.kind).toBe('bside');
    expect(resolveCh2RequestTarget({ query: 'nonexistent xyz' }, tracks, bsides)).toBeNull();
  });

  test('enqueues spins atomically, enforces cooldown, and persists across reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-ch2-req-'));
    try {
      const store = new Ch2RequestStore(dir);
      const target = resolveCh2RequestTarget({ query: 'B42' }, tracks, bsides)!;
      const first = await store.enqueue({ target, requestedBy: 'Alice', city: 'Atlanta', source: 'web', clientKey: 'ip-1' });
      expect(first.ok).toBe(true);
      const second = await store.enqueue({ target, requestedBy: 'Alice', source: 'web', clientKey: 'ip-1' });
      expect(second.ok).toBe(false);
      // Verified Fred bypasses cooldown
      const fredSpin = await store.enqueue({
        target: resolveCh2RequestTarget({ query: '#1' }, tracks, bsides)!,
        requestedBy: 'Fred',
        source: 'tesla',
        clientKey: 'ip-1',
        verifiedFred: true,
      });
      expect(fredSpin.ok).toBe(true);

      const reloaded = new Ch2RequestStore(dir);
      await reloaded.load();
      expect(reloaded.list().length).toBe(2);
      expect(reloaded.list()[0]?.code).toBe('#01');
      expect(reloaded.list()[1]?.code).toBe('B42');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
