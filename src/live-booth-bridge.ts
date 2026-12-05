// NIX/FM Live Booth Audio & Camera Bridge (Phase 2)
// Accepts Fred's authenticated WebSocket stream (0x01 = 48kHz Int16LE mono PCM audio,
// 0x02 = JPEG live booth camera frames), runs real-time FFmpeg broadcast DSP straight into
// Liquidsoap input.harbor (127.0.0.1:8005/live-booth) while simultaneously teeing a clean
// MP3 archive recording for automatic Broadcast Library (/library) bookmarking, and fans
// live camera JPEG frames out over multipart/x-mixed-replace MJPEG to Web, ?tv=1, and Tesla.

import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const FRAME_TYPE_PCM = 0x01;
export const FRAME_TYPE_JPEG = 0x02;
export const MAX_JPEG_FRAME_BYTES = 400_000;
export const MAX_PCM_CHUNK_BYTES = 192_000; // <= 2s of 48kHz Int16LE mono per frame

export interface LiveBoothBridgeConfig {
  airingDir: string;
  artDir: string;
  harborUrl: string; // e.g. icecast://source:<pass>@127.0.0.1:8005/live-booth
  publicOrigin: string;
  onAutoArchive?: (info: {
    segmentId: string;
    mp3Path: string;
    artPath: string | null;
    title: string;
    subtitle: string;
    durationSec: number;
  }) => Promise<string | null>;
}

export interface LiveBoothIngestMeta {
  sessionId: string;
  title: string;
  subtitle: string;
  autoSaveToLibrary: boolean;
  rehearsalOnly: boolean;
  sampleRate?: number;
}

export interface ParsedWsFrame {
  kind: 'pcm' | 'jpeg' | 'unknown';
  payload: Uint8Array;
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
    'highpass=f=75,lowpass=f=15000,acompressor=threshold=-20dB:ratio=3.2:attack=10:release=120:makeup=4.5,alimiter=limit=0.89:attack=3:release=40';

  const args: string[] = [
    'ffmpeg',
    '-hide_banner',
    '-loglevel',
    'warning',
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
    args.push('-content_type', 'audio/mpeg', '-f', 'mp3', opts.harborUrl);
    // Simultaneous clean local recording output for Broadcast Library (/library)
    args.push('-af', dspFilter, '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', '-y', opts.recordMp3Path);
  } else {
    // Rehearsal mode: record cleanly without taking over live Liquidsoap audio
    args.push('-y', opts.recordMp3Path);
  }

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

export class LiveBoothBridge {
  private readonly cfg: LiveBoothBridgeConfig;
  private activeSessionId: string | null = null;
  private activeMeta: LiveBoothIngestMeta | null = null;
  private activeSegmentId: string | null = null;
  private activeRecordMp3Path: string | null = null;
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private startedAtMs = 0;
  private audioBytesIn = 0;
  private lastAudioAtMs = 0;
  private latestJpeg: Uint8Array | null = null;
  private lastJpegAtMs = 0;
  private bestSnapshotJpeg: Uint8Array | null = null;
  private videoSubscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private finishing: Promise<string | null> | null = null;

  constructor(cfg: LiveBoothBridgeConfig) {
    this.cfg = cfg;
  }

  isStreamingAudio(): boolean {
    return Boolean(this.proc && this.activeSessionId);
  }

  isVideoActive(nowMs = Date.now()): boolean {
    return Boolean(this.latestJpeg && nowMs - this.lastJpegAtMs < 6_000);
  }

  getLatestJpeg(nowMs = Date.now()): Uint8Array | null {
    if (!this.latestJpeg || nowMs - this.lastJpegAtMs > 12_000) return null;
    return this.latestJpeg;
  }

  getVideoSubscriberCount(): number {
    return this.videoSubscribers.size;
  }

  async startSession(meta: LiveBoothIngestMeta): Promise<void> {
    if (this.activeSessionId && this.activeSessionId !== meta.sessionId) {
      await this.stopSession('replaced');
    }
    if (this.proc && this.activeSessionId === meta.sessionId) return;

    await mkdir(this.cfg.airingDir, { recursive: true });
    await mkdir(this.cfg.artDir, { recursive: true });

    const safeSession = meta.sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `booth-${Date.now()}`;
    const segmentId = `000000-fredlive-${safeSession}`;
    const recordMp3Path = join(this.cfg.airingDir, `${segmentId}.mp3`);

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
    this.proc = proc;
    this.startedAtMs = Date.now();
    this.audioBytesIn = 0;
    this.lastAudioAtMs = Date.now();
    this.bestSnapshotJpeg = null;

    // Drain stderr cleanly so ffmpeg never blocks on pipe buffer
    if (proc.stderr && typeof proc.stderr !== 'number') {
      void new Response(proc.stderr)
        .text()
        .then((txt) => {
          const clean = txt.trim();
          if (clean) console.warn(`[live-booth-bridge] ffmpeg: ${clean.slice(-300)}`);
        })
        .catch(() => {});
    }

    console.log(
      `[live-booth-bridge] started FFmpeg ingest (${meta.rehearsalOnly ? 'rehearsal' : 'LIVE HARBOR'}, sr=${meta.sampleRate || 48000}, seg=${segmentId})`,
    );
  }

  pushPcm(pcmBytes: Uint8Array): boolean {
    if (!this.proc || !this.proc.stdin || typeof this.proc.stdin === 'number') return false;
    try {
      this.proc.stdin.write(pcmBytes);
      this.audioBytesIn += pcmBytes.byteLength;
      this.lastAudioAtMs = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  pushJpeg(jpegBytes: Uint8Array): void {
    const copy = new Uint8Array(jpegBytes.byteLength);
    copy.set(jpegBytes);
    this.latestJpeg = copy;
    this.lastJpegAtMs = Date.now();
    // Keep a crisp mid-broadcast snapshot (after first ~2s of auto-exposure settle) for Library cover art
    if (!this.bestSnapshotJpeg || (Date.now() - this.startedAtMs > 1800 && Date.now() - this.startedAtMs < 8000)) {
      this.bestSnapshotJpeg = copy;
    }
    if (this.videoSubscribers.size === 0) return;
    const framePart = formatMjpegPart(copy);
    for (const ctrl of Array.from(this.videoSubscribers)) {
      try {
        ctrl.enqueue(framePart);
      } catch {
        this.videoSubscribers.delete(ctrl);
      }
    }
  }

  clearVideo(): void {
    this.latestJpeg = null;
    this.lastJpegAtMs = 0;
    for (const ctrl of Array.from(this.videoSubscribers)) {
      try {
        ctrl.close();
      } catch {}
    }
    this.videoSubscribers.clear();
  }

  createMjpegResponse(extraHeaders: Record<string, string> = {}): Response {
    const boundary = 'nixfmcam';
    let myController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        myController = controller;
        this.videoSubscribers.add(controller);
        const snap = this.getLatestJpeg();
        if (snap) {
          try {
            controller.enqueue(formatMjpegPart(snap, boundary));
          } catch {}
        }
      },
      cancel: () => {
        if (myController) this.videoSubscribers.delete(myController);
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

  async stopSession(reason = 'ended'): Promise<string | null> {
    if (this.finishing) return await this.finishing;
    const proc = this.proc;
    const meta = this.activeMeta;
    const segmentId = this.activeSegmentId;
    const recordMp3Path = this.activeRecordMp3Path;
    const snapshot = this.bestSnapshotJpeg || this.latestJpeg;
    const audioBytes = this.audioBytesIn;
    const startedMs = this.startedAtMs;

    this.proc = null;
    this.activeSessionId = null;
    this.activeMeta = null;
    this.activeSegmentId = null;
    this.activeRecordMp3Path = null;
    this.bestSnapshotJpeg = null;
    this.clearVideo();

    if (!proc) return null;

    this.finishing = (async () => {
      try {
        if (proc.stdin && typeof proc.stdin !== 'number') {
          try {
            proc.stdin.end();
          } catch {}
        }
        await Promise.race([
          proc.exited,
          new Promise<void>((resolve) =>
            setTimeout(() => {
              try {
                proc.kill('SIGTERM');
              } catch {}
              resolve();
            }, 4_500),
          ),
        ]);
      } catch {}

      const durSec = startedMs ? Math.max(0, Math.round((Date.now() - startedMs) / 1000)) : 0;
      console.log(
        `[live-booth-bridge] stopped FFmpeg (${reason}, dur=${durSec}s, pcmBytes=${audioBytes}, seg=${segmentId || 'none'})`,
      );

      if (!meta || !segmentId || !recordMp3Path) return null;

      const mp3Stat = await stat(recordMp3Path).catch(() => null);
      if (!meta.autoSaveToLibrary || !mp3Stat || mp3Stat.size < 16_000 || durSec < 3) {
        await rm(recordMp3Path, { force: true }).catch(() => {});
        return null;
      }

      let artPath: string | null = null;
      if (snapshot && snapshot.byteLength > 200) {
        artPath = join(this.cfg.artDir, `${segmentId}.jpg`);
        await writeFile(artPath, snapshot).catch(() => {
          artPath = null;
        });
      }

      if (this.cfg.onAutoArchive) {
        try {
          return await this.cfg.onAutoArchive({
            segmentId,
            mp3Path: recordMp3Path,
            artPath,
            title: meta.title,
            subtitle: meta.subtitle,
            durationSec: durSec,
          });
        } catch (err) {
          console.warn(`[live-booth-bridge] auto-archive failed: ${(err as Error).message}`);
        }
      }
      return null;
    })().finally(() => {
      this.finishing = null;
    });

    return await this.finishing;
  }
}
