import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FRAME_TYPE_JPEG,
  FRAME_TYPE_PCM,
  LiveBoothBridge,
  buildLiveBoothFfmpegArgs,
  buildLiveBoothMuxArgs,
  buildLiveBoothVideoFfmpegArgs,
  buildLiveSessionStem,
  formatMjpegPart,
  parseLiveBoothBinaryFrame,
} from './live-booth-bridge.ts';

async function makeRealJpegBytes(color: string): Promise<Uint8Array> {
  const proc = Bun.spawn(
    ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:d=0.1`, '-frames:v', '1', '-f', 'mjpeg', 'pipe:1'],
    { stdout: 'pipe', stderr: 'ignore' },
  );
  const buf = await new Response(proc.stdout).arrayBuffer();
  await proc.exited;
  return new Uint8Array(buf);
}

describe('LiveBoothBridge (Real-Time PCM Audio DSP + H.264/AAC MP4 Video Recording + MJPEG Camera)', () => {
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

  test('builds dual-output FFmpeg args for live harbor + archive MP3 and clean NAS session filenames', () => {
    const liveArgs = buildLiveBoothFfmpegArgs({
      sampleRate: 48000,
      harborUrl: 'icecast://source:secret@127.0.0.1:8005/live-booth',
      recordMp3Path: '/tmp/live.mp3',
      rehearsalOnly: false,
    });
    expect(liveArgs).toContain('icecast://source:secret@127.0.0.1:8005/live-booth');
    expect(liveArgs).toContain('/tmp/live.mp3');
    expect(liveArgs).toContain('-probesize');
    expect(liveArgs).toContain('-analyzeduration');
    expect(liveArgs).toContain('-flush_packets');
    expect(liveArgs).toContain('-write_xing');
    expect(liveArgs.join(' ')).toContain('acompressor=');

    const rehArgs = buildLiveBoothFfmpegArgs({
      sampleRate: 48000,
      harborUrl: 'icecast://source:secret@127.0.0.1:8005/live-booth',
      recordMp3Path: '/tmp/reh.mp3',
      rehearsalOnly: true,
    });
    expect(rehArgs).not.toContain('icecast://source:secret@127.0.0.1:8005/live-booth');
    expect(rehArgs).toContain('/tmp/reh.mp3');

    const { dateStr, stem } = buildLiveSessionStem('Sunday Builders Club — Live!', 'booth-17964-a1b2c3', new Date('2026-12-05T02:50:00Z'));
    expect(dateStr).toBe('2026-12-04');
    expect(stem).toBe('2026-12-04_2150_sunday-builders-club-live_64a1b2c3');

    // Video recorder must emit universal CFR 15fps with zero B-frames (prevents VFR player desync)
    const vidArgs = buildLiveBoothVideoFfmpegArgs('/tmp/raw.mp4');
    expect(vidArgs).toContain('-fps_mode');
    expect(vidArgs[vidArgs.indexOf('-fps_mode') + 1]).toBe('cfr');
    expect(vidArgs).toContain('-bf');
    expect(vidArgs[vidArgs.indexOf('-bf') + 1]).toBe('0');
    expect(vidArgs).toContain('-r');
    expect(vidArgs[vidArgs.indexOf('-r') + 1]).toBe('15');

    // Mux applies exact -itsoffset when video starts slightly after audio
    const muxPos = buildLiveBoothMuxArgs({
      rawVideoPath: '/tmp/v.mp4',
      recordMp3Path: '/tmp/a.mp3',
      stagedMp4: '/tmp/out.mp4',
      hasValidAudio: true,
      videoOffsetMs: 140,
    });
    const offIdx = muxPos.indexOf('-itsoffset');
    expect(offIdx).toBeGreaterThan(0);
    expect(muxPos[offIdx + 1]).toBe('0.140');
    expect(muxPos[offIdx + 2]).toBe('-i');
    expect(muxPos[offIdx + 3]).toBe('/tmp/v.mp4');
  });

  test('streams MJPEG camera frames to live subscribers and clears cleanly on stop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bridge-cam-'));
    try {
      const bridge = new LiveBoothBridge({
        airingDir: join(dir, 'airing'),
        artDir: join(dir, 'art'),
        liveSessionsDir: join(dir, 'live-sessions'),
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

  test('delays MJPEG camera frames via timestamped ring buffer for exact YouTube/X & Web A/V lip-sync', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bridge-sync-'));
    try {
      const bridge = new LiveBoothBridge({
        airingDir: join(dir, 'airing'),
        artDir: join(dir, 'art'),
        liveSessionsDir: join(dir, 'live-sessions'),
        harborUrl: '',
        publicOrigin: 'https://radio.nixfred.com',
      });
      const f0 = new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0xff, 0xd9]);
      const f1 = new Uint8Array([0xff, 0xd8, 0x11, 0x11, 0xff, 0xd9]);
      const f2 = new Uint8Array([0xff, 0xd8, 0x22, 0x22, 0xff, 0xd9]);
      const t0 = Date.now() - 1000;

      bridge.pushJpeg(f0, t0);
      bridge.pushJpeg(f1, t0 + 200);
      bridge.pushJpeg(f2, t0 + 400);
      expect(bridge.getVideoRingLength()).toBe(3);

      // At t0 + 500 with 500ms delay -> cutoff is t0 -> f0
      expect(bridge.getDelayedJpeg(500, t0 + 500)?.[2]).toBe(0x00);
      // At t0 + 750 with 500ms delay -> cutoff is t0 + 250 -> f1
      expect(bridge.getDelayedJpeg(500, t0 + 750)?.[2]).toBe(0x11);
      // At t0 + 950 with 500ms delay -> cutoff is t0 + 450 -> f2
      expect(bridge.getDelayedJpeg(500, t0 + 950)?.[2]).toBe(0x22);

      // Dynamic delayed MJPEG subscriber delivers f0 first, then f1 & f2 as cutoff advances
      let liveDelay = 1200;
      const res = bridge.createMjpegResponse({}, { getDelayMs: () => liveDelay });
      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      // On connect, cutoff (now - 1200) is before t0, so it sends earliest frame f0 immediately
      expect(first.value!.includes(0x00)).toBe(true);

      // Advance logical flush clock past f1 and f2
      liveDelay = 500;
      bridge.flushDelayedSubscribers(t0 + 750);
      const second = await reader.read();
      expect(second.done).toBe(false);
      expect(second.value!.includes(0x11)).toBe(true);

      bridge.flushDelayedSubscribers(t0 + 950);
      const third = await reader.read();
      expect(third.done).toBe(false);
      expect(third.value!.includes(0x22)).toBe(true);

      // Tail drain keeps delayed video active until drain timer expires
      let drained = false;
      (bridge as any).cfg.onVideoDrained = () => {
        drained = true;
      };
      await bridge.stopSession('test-drain', { drainDelayMs: 120 });
      expect(bridge.isVideoActive()).toBe(true);
      await Bun.sleep(720);
      expect(drained).toBe(true);
      expect(bridge.isVideoActive()).toBe(false);
      const done = await reader.read();
      expect(done.done).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('real FFmpeg ingest records BOTH mastered MP3 and full H.264/AAC MP4 video session for nas:/NixFm/live-sessions/', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bridge-vid-'));
    try {
      let archived: any = null;
      const sessionsDir = join(dir, 'live-sessions');
      const bridge = new LiveBoothBridge({
        airingDir: join(dir, 'airing'),
        artDir: join(dir, 'art'),
        liveSessionsDir: sessionsDir,
        harborUrl: '',
        publicOrigin: 'https://radio.nixfred.com',
        onAutoArchive: async (info) => {
          archived = info;
          return 'clip-test-live';
        },
      });

      await bridge.startSession({
        sessionId: 'booth-vid-999',
        mode: 'builders-club',
        title: 'Sunday Builders Club Video Test',
        subtitle: 'Live camera + mic test',
        autoSaveToLibrary: true,
        rehearsalOnly: true,
        sampleRate: 48000,
      });

      // Push 3.5 seconds of 440Hz sine wave Int16LE PCM + real JPEG camera frames
      const totalSamples = 48000 * 3 + 24000;
      const pcmBuf = new ArrayBuffer(totalSamples * 2);
      const view = new DataView(pcmBuf);
      for (let i = 0; i < totalSamples; i++) {
        const s = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000);
        view.setInt16(i * 2, s, true);
      }
      expect(bridge.pushPcm(new Uint8Array(pcmBuf))).toBe(true);

      const frameA = await makeRealJpegBytes('0x102840');
      const frameB = await makeRealJpegBytes('0x00a878');
      expect(frameA.byteLength).toBeGreaterThan(200);
      for (let f = 0; f < 6; f++) {
        bridge.pushJpeg(f % 2 === 0 ? frameA : frameB);
        await Bun.sleep(60);
      }

      // Simulate >= 3s wall duration for archive threshold
      (bridge as any).startedAtMs = Date.now() - 4000;
      const res = await bridge.stopSession('test-done');
      expect(res.savedClipId).toBe('clip-test-live');
      expect(res.sessionMp4File).toMatch(/\.mp4$/);
      expect(res.sessionMp3File).toMatch(/\.mp3$/);
      expect(res.nasTargetDir).toMatch(/^nas:\/NixFm\/live-sessions\/\d{4}-\d{2}-\d{2}$/);
      expect(res.videoFrames).toBe(6);

      const files = await readdir(sessionsDir);
      expect(files.some((f) => f.endsWith('.mp4') && !f.startsWith('.tmp'))).toBe(true);
      expect(files.some((f) => f.endsWith('.mp3'))).toBe(true);
      expect(files.some((f) => f.endsWith('.jpg'))).toBe(true);
      expect(files.some((f) => f.endsWith('.json'))).toBe(true);

      const mp4Stat = await stat(join(sessionsDir, res.sessionMp4File!));
      expect(mp4Stat.size).toBeGreaterThan(2_000);

      // Verify muxed MP4 genuinely contains BOTH a CFR 15fps H.264 video stream and an AAC audio stream!
      const probe = Bun.spawn(
        ['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,r_frame_rate,avg_frame_rate', '-of', 'json', join(sessionsDir, res.sessionMp4File!)],
        { stdout: 'pipe', stderr: 'ignore' },
      );
      const probeJson = JSON.parse(await new Response(probe.stdout).text());
      await probe.exited;
      const codecs = (probeJson.streams || []).map((s: any) => `${s.codec_type}:${s.codec_name}`);
      expect(codecs).toContain('video:h264');
      expect(codecs).toContain('audio:aac');
      const vStream = (probeJson.streams || []).find((s: any) => s.codec_type === 'video');
      expect(vStream?.r_frame_rate).toBe('15/1');

      const metaFile = files.find((f) => f.endsWith('.json'))!;
      const meta = JSON.parse(await readFile(join(sessionsDir, metaFile), 'utf8'));
      expect(meta.hasVideo).toBe(true);
      expect(meta.nasTargetDir).toBe(res.nasTargetDir);
      expect(archived?.sessionMp4Path).toBe(join(sessionsDir, res.sessionMp4File!));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
