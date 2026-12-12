import { describe, expect, test } from 'bun:test';
import { Mp3RewindRing } from './rewind-ring.ts';

describe('Mp3RewindRing (5-minute RAM rewind buffer)', () => {
  test('buffers timestamped 1s slices, respects maxSeconds/maxBytes caps, and streams history + live tail', async () => {
    const ring = new Mp3RewindRing({ streamUrl: 'http://127.0.0.1:8000/stream.mp3', maxSeconds: 30, maxBytes: 1_048_576 });
    const baseMs = 1_700_000_000_000;
    for (let s = 0; s < 35; s++) {
      ring.pushChunk(new Uint8Array([s, s + 1, s + 2]), baseMs + s * 1000);
    }
    const st = ring.getStatus();
    expect(st.bufferedSec).toBe(30);
    expect(st.bytes).toBe(90);

    // Rewind 5 seconds back -> should get seconds 30..34 (5 chunks) then receive live chunk 35
    const stream = ring.createRewindStream(5);
    const reader = stream.getReader();
    const got: number[] = [];
    for (let i = 0; i < 5; i++) {
      const { value } = await reader.read();
      got.push(value![0]!);
    }
    expect(got).toEqual([30, 31, 32, 33, 34]);

    ring.pushChunk(new Uint8Array([99, 100]), baseMs + 36_000);
    const liveNext = await reader.read();
    expect(liveNext.value![0]).toBe(99);

    await reader.cancel();
    expect(ring.getStatus().subscribers).toBe(0);
  });
});
