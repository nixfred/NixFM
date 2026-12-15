// NIX/FM Live Booth Audio & Camera Bridge (Phase 2 + Full Video Session Archiving)
// Accepts Fred's authenticated WebSocket stream (0x01 = 48kHz Int16LE mono PCM audio,
// 0x02 = JPEG live booth camera frames), runs real-time FFmpeg broadcast DSP straight into
// Liquidsoap input.harbor (127.0.0.1:8005/live-booth) while simultaneously:
//   1. Recording a clean studio-mastered MP3 archive for Broadcast Library (/library)
//   2. Recording live camera frames into a wallclock-synced H.264/AAC MP4 video session
//      under /var/lib/nixfm/live-sessions/ (synced every 10 min to nas:/NixFm/live-sessions/YYYY-MM-DD/)
//   3. Fanning live camera JPEG frames out over multipart/x-mixed-replace MJPEG to Web, ?tv=1, and Tesla.

import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const FRAME_TYPE_PCM = 0x01;
export const FRAME_TYPE_JPEG = 0x02;
export const MAX_JPEG_FRAME_BYTES = 400_000;
export const MAX_PCM_CHUNK_BYTES = 192_000; // <= 2s of 48kHz Int16LE mono per frame

export interface LiveBoothBridgeConfig {
  airingDir: string;
  artDir: string;
  liveSessionsDir: string;
  harborUrl: string; // e.g. icecast://source:<pass>@127.0.0.1:8005/live-booth
  publicOrigin: string;
  onAutoArchive?: (info: {
    segmentId: string;
    mp3Path: string;
    artPath: string | null;
    sessionMp4Path: string | null;
    title: string;
    subtitle: string;
    durationSec: number;
  }) => Promise<string | null>;
  onVideoDrained?: () => void;
}

export interface LiveBoothIngestMeta {
  sessionId: string;
  mode?: string;
  title: string;
  subtitle: string;
  autoSaveToLibrary: boolean;
  rehearsalOnly: boolean;
  sampleRate?: number;
}

export interface LiveBoothStopResult {
  savedClipId: string | null;
  sessionMp4File: string | null;
  sessionMp3File: string | null;
  nasTargetDir: string | null;
  durationSec: number;
  videoFrames: number;
}

export interface ParsedWsFrame {
  kind: 'pcm' | 'jpeg' | 'unknown';
  payload: Uint8Array;
}

export function buildLiveSessionStem(title: string, sessionId: string, now = new Date()): { dateStr: string; stem: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`;
  const hm = `${get('hour')}${get('minute')}`;
  const slug =
    String(title || 'fred-live-booth')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'fred-live-booth';
  const shortId =
    String(sessionId || '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(-8)
      .toLowerCase() || String(now.getTime()).slice(-6);
  return { dateStr, stem: `${dateStr}_${hm}_${slug}_${shortId}` };
}

export function parseLiveBoothBinaryFrame(raw: Uint8Array | ArrayBuffer): ParsedWsFrame {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < 2) {
    return { kind: 'unknown', payload: new Uint8Array(0) };
  }
  const tag = bytes[0];
  const payload = bytes.subarray(1);
  if (tag === FRAME_TYPE_PCM && payload.byteLength <= MAX_PCM_CHUNK_BYTES && payload.byteLength % 2 === 0) {
    return { kind: 'pcm', payload };
  }
  if (
    tag === FRAME_TYPE_JPEG &&
    payload.byteLength >= 4 &&
    payload.byteLength <= MAX_JPEG_FRAME_BYTES &&
    payload[0] === 0xff &&
    payload[1] === 0xd8
  ) {
    return { kind: 'jpeg', payload };
  }
  return { kind: 'unknown', payload: new Uint8Array(0) };
}

export function buildLiveBoothFfmpegArgs(opts: {
  sampleRate: number;
  harborUrl: string;
  recordMp3Path: string;
  rehearsalOnly: boolean;
}): string[] {
  const sr = Math.max(16000, Math.min(96000, Math.round(opts.sampleRate || 48000)));
  const dspFilter =
    'highpass=f=75,lowpass=f=15000,acompressor=threshold=-20dB:ratio=3.2:attack=10:release=120:makeup=1.5,alimiter=limit=0.72:attack=3:release=40';

  const args: string[] = [
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'warning',
    // Raw s16le PCM needs zero container probing; without probesize=32 analyzeduration=0,
    // FFmpeg stalls ~4.2s buffering pipe:0 and then dumps a burst that overflows Liquidsoap harbor!
    '-probesize',
    '32',
    '-analyzeduration',
    '0',
    '-f',
    's16le',
    '-ar',
    String(sr),
    '-ac',
    '1',
    '-i',
    'pipe:0',
    '-af',
    dspFilter,
    '-ar',
    '44100',
    '-ac',
    '2',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '192k',
  ];

  if (!opts.rehearsalOnly && opts.harborUrl) {
    // Live broadcast output into Liquidsoap input.harbor (feeds VM 130 + Edge CT 131 + Web + Tesla + YouTube + X Live)
    args.push('-flush_packets', '1', '-write_xing', '0', '-id3v2_version', '0', '-content_type', 'audio/mpeg', '-f', 'mp3', opts.harborUrl);
    // Simultaneous clean local recording output for Broadcast Library (/library) + NAS video mux
    args.push('-af', dspFilter, '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', '-y', opts.recordMp3Path);
  } else {
    // Rehearsal mode: record cleanly without taking over live Liquidsoap audio
    args.push('-y', opts.recordMp3Path);
  }

  return args;
}

export function buildLiveBoothVideoFfmpegArgs(rawVideoPath: string): string[] {
  return [
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'warning',
    '-use_wallclock_as_timestamps',
    '1',
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-i',
    'pipe:0',
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    // Zero B-frames + constant 15fps CFR eliminates VFR r_frame_rate=25/1 & elst/ctts player desync
    '-bf',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-fps_mode',
    'cfr',
    '-r',
    '15',
    '-y',
    rawVideoPath,
  ];
}

export function buildLiveBoothMuxArgs(opts: {
  rawVideoPath: string;
  recordMp3Path: string;
  stagedMp4: string;
  hasValidAudio: boolean;
  videoOffsetMs?: number;
}): string[] {
  if (!opts.hasValidAudio) {
    return [
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-y',
      '-i',
      opts.rawVideoPath,
      '-c:v',
      'copy',
      '-movflags',
      '+faststart',
      opts.stagedMp4,
    ];
  }
  const rawOffset = Number(opts.videoOffsetMs || 0);
  const offsetMs = Number.isFinite(rawOffset) ? Math.max(-2_000, Math.min(2_000, Math.round(rawOffset))) : 0;
  const args = ['ffmpeg', '-hide_banner', '-loglevel', 'warning', '-y'];
  if (offsetMs >= 20) {
    args.push('-itsoffset', (offsetMs / 1000).toFixed(3));
  }
  args.push('-i', opts.rawVideoPath);
  if (offsetMs <= -20) {
    args.push('-itsoffset', (-offsetMs / 1000).toFixed(3));
  }
  args.push(
    '-i',
    opts.recordMp3Path,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-shortest',
    opts.stagedMp4,
  );
  return args;
}

export function formatMjpegPart(jpeg: Uint8Array, boundary = 'nixfmcam'): Uint8Array {
  const hdr = Buffer.from(
    `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\nCache-Control: no-store\r\n\r\n`,
    'ascii',
  );
  const trl = Buffer.from('\r\n', 'ascii');
  const out = new Uint8Array(hdr.byteLength + jpeg.byteLength + trl.byteLength);
  out.set(hdr, 0);
  out.set(jpeg, hdr.byteLength);
  out.set(trl, hdr.byteLength + jpeg.byteLength);
  return out;
}

async function waitProcExit(proc: ReturnType<typeof Bun.spawn>, timeoutMs = 6_000): Promise<void> {
  try {
    if (proc.stdin && typeof proc.stdin !== 'number') {
      try {
        proc.stdin.end();
      } catch {}
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const exitedCleanly = await Promise.race([
      proc.exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!exitedCleanly) {
      try {
        proc.kill('SIGTERM');
      } catch {}
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      const exitedAfterTerm = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          killTimer = setTimeout(() => resolve(false), 1_500);
        }),
      ]);
      if (killTimer) clearTimeout(killTimer);
      if (!exitedAfterTerm) {
        try {
          proc.kill('SIGKILL');
        } catch {}
        await Promise.race([proc.exited, new Promise<void>((r) => setTimeout(r, 500))]);
      }
    }
  } catch {}
}

interface VideoRingFrame {
  atMs: number;
  jpeg: Uint8Array;
}

interface MjpegSubscriber {
  controller: ReadableStreamDefaultController<Uint8Array>;
  boundary: string;
  getDelayMs: () => number;
  lastSentAtMs: number;
}

const MAX_VIDEO_RING_MS = 16_000;
const MAX_VIDEO_RING_FRAMES = 240;

export class LiveBoothBridge {
  private readonly cfg: LiveBoothBridgeConfig;
  private activeSessionId: string | null = null;
  private activeMeta: LiveBoothIngestMeta | null = null;
  private activeSegmentId: string | null = null;
  private activeRecordMp3Path: string | null = null;
  private activeRawVideoPath: string | null = null;
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private videoProc: ReturnType<typeof Bun.spawn> | null = null;
  private startedAtMs = 0;
  private firstAudioAtMs = 0;
  private firstVideoAtMs = 0;
  private audioBytesIn = 0;
  private videoFramesRecorded = 0;
  private lastAudioAtMs = 0;
  private latestJpeg: Uint8Array | null = null;
  private lastJpegAtMs = 0;
  private bestSnapshotJpeg: Uint8Array | null = null;
  private videoRing: VideoRingFrame[] = [];
  private videoSubscribers = new Set<MjpegSubscriber>();
  private delayPumpTimer: ReturnType<typeof setInterval> | null = null;
  private videoDrainingUntilMs = 0;
  private videoDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private finishing: Promise<LiveBoothStopResult> | null = null;

  constructor(cfg: LiveBoothBridgeConfig) {
    this.cfg = cfg;
  }

  isStreamingAudio(): boolean {
    return Boolean(this.proc && this.activeSessionId);
  }

  isVideoActive(nowMs = Date.now()): boolean {
    if (this.latestJpeg && nowMs - this.lastJpegAtMs < 6_000) return true;
    if (this.videoRing.length > 0 && nowMs < this.videoDrainingUntilMs) return true;
    return false;
  }

  private pickDelayedFrame(delayMs: number, nowMs = Date.now(), fallbackToEarliest = false): VideoRingFrame | null {
    if (this.videoRing.length === 0) return null;
    if (delayMs <= 0) return this.videoRing[this.videoRing.length - 1]!;
    const cutoff = nowMs - delayMs;
    for (let i = this.videoRing.length - 1; i >= 0; i--) {
      const f = this.videoRing[i]!;
      if (f.atMs <= cutoff) return f;
    }
    return fallbackToEarliest ? this.videoRing[0]! : null;
  }

  getLatestJpeg(nowMs = Date.now()): Uint8Array | null {
    if (!this.latestJpeg || nowMs - this.lastJpegAtMs > 12_000) return null;
    return this.latestJpeg;
  }

  getDelayedJpeg(delayMs = 0, nowMs = Date.now()): Uint8Array | null {
    if (!this.isVideoActive(nowMs)) return null;
    return this.pickDelayedFrame(Math.max(0, delayMs), nowMs, true)?.jpeg ?? null;
  }

  getVideoSubscriberCount(): number {
    return this.videoSubscribers.size;
  }

  getVideoRingLength(): number {
    return this.videoRing.length;
  }

  async startSession(meta: LiveBoothIngestMeta): Promise<void> {
    if (this.activeSessionId && this.activeSessionId !== meta.sessionId) {
      await this.stopSession('replaced');
    }
    if (this.proc && this.activeSessionId === meta.sessionId) return;

    await mkdir(this.cfg.airingDir, { recursive: true });
    await mkdir(this.cfg.artDir, { recursive: true });
    await mkdir(this.cfg.liveSessionsDir, { recursive: true });

    const safeSession = meta.sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `booth-${Date.now()}`;
    const segmentId = `000000-fredlive-${safeSession}`;
    const recordMp3Path = join(this.cfg.airingDir, `${segmentId}.mp3`);
    const rawVideoPath = join(this.cfg.liveSessionsDir, `.tmp-${safeSession}.video.mp4`);

    const args = buildLiveBoothFfmpegArgs({
      sampleRate: meta.sampleRate || 48000,
      harborUrl: this.cfg.harborUrl,
      recordMp3Path,
      rehearsalOnly: meta.rehearsalOnly,
    });

    const proc = Bun.spawn(args, {
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'pipe',
    });

    this.activeSessionId = meta.sessionId;
    this.activeMeta = meta;
    this.activeSegmentId = segmentId;
    this.activeRecordMp3Path = recordMp3Path;
    this.activeRawVideoPath = rawVideoPath;
    this.proc = proc;
    this.videoProc = null;
    this.startedAtMs = Date.now();
    this.firstAudioAtMs = 0;
    this.firstVideoAtMs = 0;
    this.audioBytesIn = 0;
    this.videoFramesRecorded = 0;
    this.lastAudioAtMs = Date.now();
    this.bestSnapshotJpeg = null;

    if (proc.stderr && typeof proc.stderr !== 'number') {
      void new Response(proc.stderr)
        .text()
        .then((txt) => {
          const clean = txt.trim();
          if (clean) console.warn(`[live-booth-bridge] ffmpeg-audio: ${clean.slice(-300)}`);
        })
        .catch(() => {});
    }

    console.log(
      `[live-booth-bridge] started FFmpeg ingest (${meta.rehearsalOnly ? 'rehearsal' : 'LIVE HARBOR'}, sr=${meta.sampleRate || 48000}, seg=${segmentId})`,
    );
  }

  private ensureVideoRecorder(): void {
    if (this.videoProc || !this.proc || !this.activeRawVideoPath) return;
    const vproc = Bun.spawn(buildLiveBoothVideoFfmpegArgs(this.activeRawVideoPath), {
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    this.videoProc = vproc;
    if (vproc.stderr && typeof vproc.stderr !== 'number') {
      void new Response(vproc.stderr)
        .text()
        .then((txt) => {
          const clean = txt.trim();
          if (clean) console.warn(`[live-booth-bridge] ffmpeg-video: ${clean.slice(-300)}`);
        })
        .catch(() => {});
    }
    console.log(`[live-booth-bridge] started live H.264 camera recorder -> ${this.activeRawVideoPath}`);
  }

  pushPcm(pcmBytes: Uint8Array): boolean {
    if (!this.proc || !this.proc.stdin || typeof this.proc.stdin === 'number') return false;
    try {
      this.proc.stdin.write(pcmBytes);
      this.audioBytesIn += pcmBytes.byteLength;
      const now = Date.now();
      if (!this.firstAudioAtMs) this.firstAudioAtMs = now;
      this.lastAudioAtMs = now;
      return true;
    } catch {
      return false;
    }
  }

  private ensureDelayPump(): void {
    if (this.delayPumpTimer) return;
    this.delayPumpTimer = setInterval(() => {
      this.flushDelayedSubscribers(Date.now());
    }, 50);
  }

  private stopDelayPumpIfIdle(): void {
    if (!this.delayPumpTimer) return;
    let hasDelayed = false;
    for (const sub of this.videoSubscribers) {
      if (sub.getDelayMs() > 0) {
        hasDelayed = true;
        break;
      }
    }
    if (!hasDelayed || (this.videoRing.length === 0 && Date.now() >= this.videoDrainingUntilMs)) {
      clearInterval(this.delayPumpTimer);
      this.delayPumpTimer = null;
    }
  }

  flushDelayedSubscribers(nowMs = Date.now()): void {
    if (this.videoSubscribers.size === 0 || this.videoRing.length === 0) {
      this.stopDelayPumpIfIdle();
      return;
    }
    for (const sub of Array.from(this.videoSubscribers)) {
      const delayMs = Math.max(0, sub.getDelayMs());
      if (delayMs <= 0) continue;
      const frame = this.pickDelayedFrame(delayMs, nowMs, false);
      if (!frame || frame.atMs <= sub.lastSentAtMs) continue;
      try {
        sub.controller.enqueue(formatMjpegPart(frame.jpeg, sub.boundary));
        sub.lastSentAtMs = frame.atMs;
      } catch {
        this.videoSubscribers.delete(sub);
      }
    }
    this.stopDelayPumpIfIdle();
  }

  pushJpeg(jpegBytes: Uint8Array, nowMs = Date.now()): void {
    if (this.videoDrainTimer) {
      clearTimeout(this.videoDrainTimer);
      this.videoDrainTimer = null;
    }
    this.videoDrainingUntilMs = 0;

    const copy = new Uint8Array(jpegBytes.byteLength);
    copy.set(jpegBytes);
    this.latestJpeg = copy;
    this.lastJpegAtMs = nowMs;
    this.videoRing.push({ atMs: nowMs, jpeg: copy });
    const ringCutoff = nowMs - MAX_VIDEO_RING_MS;
    while (this.videoRing.length > 1 && (this.videoRing.length > MAX_VIDEO_RING_FRAMES || this.videoRing[0]!.atMs < ringCutoff)) {
      this.videoRing.shift();
    }

    // Keep a crisp mid-broadcast snapshot (after ~1.8s auto-exposure settle) for cover art
    if (!this.bestSnapshotJpeg || (this.startedAtMs && nowMs - this.startedAtMs > 1800 && nowMs - this.startedAtMs < 8000)) {
      this.bestSnapshotJpeg = copy;
    }
    // Only begin recording video frames once live audio recording has started (keeps A/V start synced at t=0!)
    if (this.proc && this.activeSessionId) {
      this.ensureVideoRecorder();
      if (this.videoProc && this.videoProc.stdin && typeof this.videoProc.stdin !== 'number') {
        try {
          if (!this.firstVideoAtMs) this.firstVideoAtMs = nowMs;
          this.videoProc.stdin.write(copy);
          this.videoFramesRecorded += 1;
        } catch {}
      }
    }
    if (this.videoSubscribers.size === 0) return;

    let framePart: Uint8Array | null = null;
    let hasDelayed = false;
    for (const sub of Array.from(this.videoSubscribers)) {
      const delayMs = Math.max(0, sub.getDelayMs());
      if (delayMs > 0) {
        hasDelayed = true;
        continue;
      }
      if (!framePart) framePart = formatMjpegPart(copy, sub.boundary);
      try {
        sub.controller.enqueue(sub.boundary === 'nixfmcam' ? framePart : formatMjpegPart(copy, sub.boundary));
        sub.lastSentAtMs = nowMs;
      } catch {
        this.videoSubscribers.delete(sub);
      }
    }
    if (hasDelayed) this.ensureDelayPump();
  }

  clearVideo(): void {
    if (this.videoDrainTimer) {
      clearTimeout(this.videoDrainTimer);
      this.videoDrainTimer = null;
    }
    if (this.delayPumpTimer) {
      clearInterval(this.delayPumpTimer);
      this.delayPumpTimer = null;
    }
    this.videoDrainingUntilMs = 0;
    this.latestJpeg = null;
    this.lastJpegAtMs = 0;
    this.videoRing = [];
    for (const sub of Array.from(this.videoSubscribers)) {
      try {
        sub.controller.close();
      } catch {}
    }
    this.videoSubscribers.clear();
  }

  createMjpegResponse(
    extraHeaders: Record<string, string> = {},
    opts: { delayMs?: number; getDelayMs?: () => number } = {},
  ): Response {
    const boundary = 'nixfmcam';
    const fixedDelayMs = Math.max(0, Math.min(10_000, Math.round(Number(opts.delayMs || 0))));
    const getDelayMs = opts.getDelayMs ?? (() => fixedDelayMs);
    let mySub: MjpegSubscriber | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const sub: MjpegSubscriber = {
          controller,
          boundary,
          getDelayMs,
          lastSentAtMs: 0,
        };
        mySub = sub;
        this.videoSubscribers.add(sub);
        const delayMs = Math.max(0, getDelayMs());
        const nowMs = Date.now();
        const frame = this.pickDelayedFrame(delayMs, nowMs, true);
        if (frame) {
          try {
            controller.enqueue(formatMjpegPart(frame.jpeg, boundary));
            sub.lastSentAtMs = frame.atMs;
          } catch {}
        }
        if (delayMs > 0) this.ensureDelayPump();
      },
      cancel: () => {
        if (mySub) this.videoSubscribers.delete(mySub);
        this.stopDelayPumpIfIdle();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...extraHeaders,
      },
    });
  }

  async stopSession(reason = 'ended', opts: { drainDelayMs?: number } = {}): Promise<LiveBoothStopResult> {
    if (this.finishing) return await this.finishing;
    const proc = this.proc;
    const vproc = this.videoProc;
    const meta = this.activeMeta;
    const segmentId = this.activeSegmentId;
    const recordMp3Path = this.activeRecordMp3Path;
    const rawVideoPath = this.activeRawVideoPath;
    const snapshot = this.bestSnapshotJpeg || this.latestJpeg;
    const audioBytes = this.audioBytesIn;
    const videoFrames = this.videoFramesRecorded;
    const startedMs = this.startedAtMs;
    const videoOffsetMs =
      this.firstAudioAtMs && this.firstVideoAtMs ? this.firstVideoAtMs - this.firstAudioAtMs : 0;

    this.proc = null;
    this.videoProc = null;
    this.activeSessionId = null;
    this.activeMeta = null;
    this.activeSegmentId = null;
    this.activeRecordMp3Path = null;
    this.activeRawVideoPath = null;
    this.bestSnapshotJpeg = null;
    this.videoFramesRecorded = 0;
    this.firstAudioAtMs = 0;
    this.firstVideoAtMs = 0;

    const drainMs = Math.max(0, Math.min(10_000, Math.round(Number(opts.drainDelayMs || 0))));
    if (drainMs > 0 && this.videoRing.length > 0 && this.videoSubscribers.size > 0) {
      if (!this.videoDrainTimer) {
        // Let delayed YouTube/X/Web MJPEG streams finish playing Fred's closing words in lip-sync before closing!
        this.videoDrainingUntilMs = Date.now() + drainMs + 500;
        this.ensureDelayPump();
        this.videoDrainTimer = setTimeout(() => {
          this.clearVideo();
          this.cfg.onVideoDrained?.();
        }, drainMs + 500);
      }
    } else if (!this.videoDrainTimer) {
      this.clearVideo();
    }

    if (!proc && !vproc) {
      return {
        savedClipId: null,
        sessionMp4File: null,
        sessionMp3File: null,
        nasTargetDir: null,
        durationSec: 0,
        videoFrames: 0,
      };
    }

    this.finishing = (async (): Promise<LiveBoothStopResult> => {
      await Promise.all([
        proc ? waitProcExit(proc, 5_000) : Promise.resolve(),
        vproc ? waitProcExit(vproc, 8_000) : Promise.resolve(),
      ]);

      const endedAt = new Date();
      const durSec = startedMs ? Math.max(0, Math.round((endedAt.getTime() - startedMs) / 1000)) : 0;
      console.log(
        `[live-booth-bridge] stopped FFmpeg (${reason}, dur=${durSec}s, pcmBytes=${audioBytes}, videoFrames=${videoFrames}, seg=${segmentId || 'none'})`,
      );

      if (!meta || !segmentId || !recordMp3Path) {
        if (rawVideoPath) await rm(rawVideoPath, { force: true }).catch(() => {});
        return {
          savedClipId: null,
          sessionMp4File: null,
          sessionMp3File: null,
          nasTargetDir: null,
          durationSec: durSec,
          videoFrames,
        };
      }

      const mp3Stat = await stat(recordMp3Path).catch(() => null);
      const rawVidStat = rawVideoPath ? await stat(rawVideoPath).catch(() => null) : null;
      const hasValidAudio = Boolean(mp3Stat && mp3Stat.size >= 4_000);
      const hasValidVideo = Boolean(rawVidStat && rawVidStat.size >= 512 && videoFrames >= 2);

      // Save EVERY live/rehearsal session (MP4 video + mastered MP3 + cover JPG + JSON) into
      // /var/lib/nixfm/live-sessions/ so nixfm-archive-media.sh archives it permanently to nas:/NixFm/live-sessions/YYYY-MM-DD/!
      const { dateStr, stem } = buildLiveSessionStem(meta.title, meta.sessionId, new Date(startedMs || Date.now()));
      const nasTargetDir = `nas:/NixFm/live-sessions/${dateStr}`;
      let sessionMp4Path: string | null = null;
      let sessionMp4File: string | null = null;
      let sessionMp3File: string | null = null;
      let sessionJpgFile: string | null = null;
      let artPath: string | null = null;

      if (snapshot && snapshot.byteLength > 200) {
        artPath = join(this.cfg.artDir, `${segmentId}.jpg`);
        await writeFile(artPath, snapshot).catch(() => {
          artPath = null;
        });
      }

      if (hasValidVideo || (hasValidAudio && durSec >= 2)) {
        await mkdir(this.cfg.liveSessionsDir, { recursive: true });

        if (hasValidVideo && rawVideoPath) {
          const finalMp4 = join(this.cfg.liveSessionsDir, `${stem}.mp4`);
          const stagedMp4 = join(this.cfg.liveSessionsDir, `.tmp-mux-${stem}.mp4`);
          const muxArgs = buildLiveBoothMuxArgs({
            rawVideoPath,
            recordMp3Path,
            stagedMp4,
            hasValidAudio,
            videoOffsetMs,
          });
          const muxProc = Bun.spawn(muxArgs, { stdout: 'ignore', stderr: 'pipe' });
          const [muxCode, muxErr] = await Promise.all([
            muxProc.exited,
            muxProc.stderr && typeof muxProc.stderr !== 'number' ? new Response(muxProc.stderr).text() : Promise.resolve(''),
          ]);
          if (muxCode === 0) {
            await rename(stagedMp4, finalMp4);
            sessionMp4Path = finalMp4;
            sessionMp4File = `${stem}.mp4`;
            console.log(`[live-booth-bridge] muxed full video session -> ${finalMp4} (sync -> ${nasTargetDir}/)`);
          } else {
            console.warn(`[live-booth-bridge] MP4 mux failed (${muxCode}): ${muxErr.slice(-240)}`);
            await rm(stagedMp4, { force: true }).catch(() => {});
          }
        }

        if (hasValidAudio) {
          const sessionMp3 = join(this.cfg.liveSessionsDir, `${stem}.mp3`);
          await copyFile(recordMp3Path, sessionMp3).catch(() => {});
          sessionMp3File = `${stem}.mp3`;
        }

        if (snapshot && snapshot.byteLength > 200) {
          const sessionJpg = join(this.cfg.liveSessionsDir, `${stem}.jpg`);
          await writeFile(sessionJpg, snapshot).catch(() => {});
          sessionJpgFile = `${stem}.jpg`;
        }
      }

      if (rawVideoPath) await rm(rawVideoPath, { force: true }).catch(() => {});

      let savedClipId: string | null = null;
      if (meta.autoSaveToLibrary && hasValidAudio && durSec >= 3 && this.cfg.onAutoArchive) {
        try {
          savedClipId = await this.cfg.onAutoArchive({
            segmentId,
            mp3Path: recordMp3Path,
            artPath,
            sessionMp4Path,
            title: meta.title,
            subtitle: meta.subtitle,
            durationSec: durSec,
          });
        } catch (err) {
          console.warn(`[live-booth-bridge] auto-archive failed: ${(err as Error).message}`);
        }
      } else if (!hasValidAudio || durSec < 3) {
        await rm(recordMp3Path, { force: true }).catch(() => {});
      }

      if (sessionMp4File || sessionMp3File) {
        const metaJson = {
          sessionId: meta.sessionId,
          segmentId,
          savedClipId,
          mode: meta.mode || 'drop-in',
          title: meta.title,
          subtitle: meta.subtitle,
          host: 'Fred',
          startedAt: new Date(startedMs || Date.now()).toISOString(),
          endedAt: endedAt.toISOString(),
          durationSec: durSec,
          hasVideo: Boolean(sessionMp4File),
          videoFrames,
          rehearsalOnly: meta.rehearsalOnly,
          autoSaveToLibrary: meta.autoSaveToLibrary,
          mp4File: sessionMp4File,
          mp3File: sessionMp3File,
          jpgFile: sessionJpgFile,
          nasTargetDir,
        };
        await writeFile(
          join(this.cfg.liveSessionsDir, `${stem}.json`),
          JSON.stringify(metaJson, null, 2) + '\n',
          'utf8',
        ).catch(() => {});
      }

      return {
        savedClipId,
        sessionMp4File,
        sessionMp3File,
        nasTargetDir: sessionMp4File || sessionMp3File ? nasTargetDir : null,
        durationSec: durSec,
        videoFrames,
      };
    })().finally(() => {
      this.finishing = null;
    });

    return await this.finishing;
  }
}
