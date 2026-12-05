import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FRAME_TYPE_JPEG,
  FRAME_TYPE_PCM,
  LiveBoothBridge,
  buildLiveBoothFfmpegArgs,
  formatMjpegPart,
  parseLiveBoothBinaryFrame,
} from './live-booth-bridge.ts';

describe('LiveBoothBridge (Real-Time PCM Audio DSP + Liquidsoap Harbor + Live MJPEG Camera)', () => {
  test('parses valid PCM & JPEG binary frames and rejects malformed or oversized packets', () => {
    const pcm = new Uint8Array(1 + 64);
    pcm[0] = FRAME_TYPE_PCM;
    const pRes = parseLiveBoothBinaryFrame(pcm);
    expect(pRes.kind).toBe('pcm');
    expect(pRes.payload.byteLength).toBe(64);

    // Odd-length Int16LE PCM must be rejected
    const badPcm = new Uint8Array(1 + 5);
    badPcm[0] = FRAME_TYPE_PCM;
    expect(parseLiveBoothBinaryFrame(badPcm).kind).toBe('unknown');

    // Valid JPEG SOI (FF D8)
    const jpg = new Uint8Array([FRAME_TYPE_JPEG, 0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const jRes = parseLiveBoothBinaryFrame(jpg);
    expect(jRes.kind).toBe('jpeg');
    expect(jRes.payload.byteLength).toBe(6);

    // Non-JPEG magic rejected
    const badJpg = new Uint8Array([FRAME_TYPE_JPEG, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    expect(parseLiveBoothBinaryFrame(badJpg).kind).toBe('unknown');

    // Unknown frame tag rejected
    expect(parseLiveBoothBinaryFrame(new Uint8Array([0x99, 1, 2, 3])).kind).toBe('unknown');
  });

  test('builds dual-output FFmpeg args for live harbor + archive MP3 and single-output for rehearsal', () => {
    const liveArgs = buildLiveBoothFfmpegArgs({
      sampleRate: 48000,
      harborUrl: 'icecast://source:secret@127.0.0.1:8005/live-booth',
      recordMp3Path: '/tmp/live.mp3',
      rehearsalOnly: false,
    });
    expect(liveArgs).toContain('icecast://source:secret@127.0.0.1:8005/live-booth');
    expect(liveArgs).toContain('/tmp/live.mp3');
    expect(liveArgs.join(' ')).toContain('acompressor=');

    const rehArgs = buildLiveBoothFfmpegArgs({
      sampleRate: 48000,
      harborUrl: 'icecast://source:secret@127.0.0.1:8005/live-booth',
      recordMp3Path: '/tmp/reh.mp3',
      rehearsalOnly: true,
    });
    expect(rehArgs).not.toContain('icecast://source:secret@127.0.0.1:8005/live-booth');
    expect(rehArgs).toContain('/tmp/reh.mp3');
  });

  test('streams MJPEG camera frames to live subscribers and clears cleanly on stop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bridge-cam-'));
    try {
      const bridge = new LiveBoothBridge({
        airingDir: join(dir, 'airing'),
        artDir: join(dir, 'art'),
        harborUrl: '',
        publicOrigin: 'https://radio.nixfred.com',
      });
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0xff, 0xd9]);
      const part = formatMjpegPart(fakeJpeg);
      expect(Buffer.from(part).toString('ascii')).toContain('--nixfmcam\r\nContent-Type: image/jpeg\r\nContent-Length: 8');

      const res = bridge.createMjpegResponse();
      expect(res.headers.get('content-type')).toContain('multipart/x-mixed-replace');
      expect(bridge.getVideoSubscriberCount()).toBe(1);

      bridge.pushJpeg(fakeJpeg);
      expect(bridge.isVideoActive()).toBe(true);
      expect(bridge.getLatestJpeg()?.byteLength).toBe(8);

      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect(first.value!.byteLength).toBe(part.byteLength);

      bridge.clearVideo();
      expect(bridge.isVideoActive()).toBe(false);
      expect(bridge.getVideoSubscriberCount()).toBe(0);
      const end = await reader.read();
      expect(end.done).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('real FFmpeg ingest encodes 48kHz PCM to valid broadcast MP3 and triggers Library auto-archive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bridge-ff-'));
    try {
      let archived: any = null;
      const bridge = new LiveBoothBridge({
        airingDir: join(dir, 'airing'),
        artDir: join(dir, 'art'),
        harborUrl: '',
        publicOrigin: 'https://radio.nixfred.com',
        onAutoArchive: async (info) => {
          archived = info;
          return 'clip-test-live';
        },
      });

      await bridge.startSession({
        sessionId: 'booth-test-123',
        title: 'Fred Test Drop-In',
        subtitle: 'Unit test live audio',
        autoSaveToLibrary: true,
        rehearsalOnly: true,
        sampleRate: 48000,
      });

      // Push 3.5 seconds of 440Hz sine wave Int16LE PCM + synthetic JPEG cover
      const totalSamples = 48000 * 3 + 24000;
      const pcmBuf = new ArrayBuffer(totalSamples * 2);
      const view = new DataView(pcmBuf);
      for (let i = 0; i < totalSamples; i++) {
        const s = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000);
        view.setInt16(i * 2, s, true);
      }
      expect(bridge.pushPcm(new Uint8Array(pcmBuf))).toBe(true);

      const fakeJpeg = new Uint8Array(512);
      fakeJpeg[0] = 0xff;
      fakeJpeg[1] = 0xd8;
      fakeJpeg[510] = 0xff;
      fakeJpeg[511] = 0xd9;
      bridge.pushJpeg(fakeJpeg);

      // Simulate >= 3s wall duration for archive threshold
      (bridge as any).startedAtMs = Date.now() - 4000;
      const clipId = await bridge.stopSession('test-done');
      expect(clipId).toBe('clip-test-live');
      expect(archived).not.toBeNull();
      const st = await stat(archived.mp3Path);
      expect(st.size).toBeGreaterThan(32_000);
      expect(archived.artPath).toBeTruthy();
      const artSt = await stat(archived.artPath);
      expect(artSt.size).toBe(512);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
