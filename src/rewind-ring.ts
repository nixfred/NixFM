// NIX/FM 5-Minute RAM Rewind Ring (Zero Icecast Touch, Zero Disk Write)
// Pulls ONE internal loopback MP3 stream from Icecast /stream.mp3 (using a Lavf User-Agent
// already subtracted by ICECAST_RELAY_UA_RE so it never adds a phantom listener), buffers
// up to 300 seconds (~7.2 MB max RAM @ 192 kbps) in timestamped 1-second slices, and serves
// /api/rewind/stream.mp3?back=<sec> starting N seconds back and seamlessly continuing live!

export interface RewindRingStatus {
  running: boolean;
  connected: boolean;
  bufferedSec: number;
  maxSec: number;
  bytes: number;
  subscribers: number;
  lastChunkAt: string | null;
}

interface RingBucket {
  secEpoch: number;
  chunks: Uint8Array[];
  bytes: number;
}

export class Mp3RewindRing {
  private readonly streamUrl: string;
  private readonly maxSeconds: number;
  private readonly maxBytes: number;
  private buckets: RingBucket[] = [];
  private totalBytes = 0;
  private subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private running = false;
  private connected = false;
  private lastChunkAt: string | null = null;
  private abortCtrl: AbortController | null = null;

  constructor(opts: { streamUrl: string; maxSeconds?: number; maxBytes?: number }) {
    this.streamUrl = opts.streamUrl;
    this.maxSeconds = Math.max(30, Math.min(600, opts.maxSeconds ?? 300));
    this.maxBytes = Math.max(1_048_576, opts.maxBytes ?? 10 * 1024 * 1024);
  }

  /** Push one MP3 byte chunk into the RAM ring and fan out to any active rewind listeners. */
  pushChunk(chunk: Uint8Array, nowMs = Date.now()): void {
    if (!chunk || chunk.byteLength === 0) return;
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    const sec = Math.floor(nowMs / 1000);
    const tail = this.buckets[this.buckets.length - 1];
    if (tail && tail.secEpoch === sec) {
      tail.chunks.push(copy);
      tail.bytes += copy.byteLength;
    } else {
      this.buckets.push({ secEpoch: sec, chunks: [copy], bytes: copy.byteLength });
    }
    this.totalBytes += copy.byteLength;
    this.lastChunkAt = new Date(nowMs).toISOString();

    // Trim strictly by both maxSeconds and maxBytes hard cap
    while (this.buckets.length > this.maxSeconds || (this.buckets.length > 2 && this.totalBytes > this.maxBytes)) {
      const dropped = this.buckets.shift();
      if (dropped) this.totalBytes = Math.max(0, this.totalBytes - dropped.bytes);
    }

    for (const ctrl of Array.from(this.subscribers)) {
      try {
        // Drop stalled/slow rewind subscribers before unbounded RAM growth!
        if (typeof ctrl.desiredSize === 'number' && ctrl.desiredSize <= -64) {
          this.subscribers.delete(ctrl);
          try { ctrl.close(); } catch {}
          continue;
        }
        ctrl.enqueue(copy);
      } catch {
        this.subscribers.delete(ctrl);
      }
    }
  }

  getStatus(): RewindRingStatus {
    return {
      running: this.running,
      connected: this.connected,
      bufferedSec: this.buckets.length,
      maxSec: this.maxSeconds,
      bytes: this.totalBytes,
      subscribers: this.subscribers.size,
      lastChunkAt: this.lastChunkAt,
    };
  }

  /** Return all buffered chunks from `backSec` seconds ago up to present. */
  snapshotFromBack(backSec: number): Uint8Array[] {
    if (this.buckets.length === 0) return [];
    const clamped = Math.max(1, Math.min(this.buckets.length, Math.round(backSec)));
    const startIdx = Math.max(0, this.buckets.length - clamped);
    const out: Uint8Array[] = [];
    for (let i = startIdx; i < this.buckets.length; i++) {
      for (const c of this.buckets[i]!.chunks) out.push(c);
    }
    return out;
  }

  /**
   * Create a live HTTP audio/mpeg stream starting `backSec` seconds in the past
   * and seamlessly continuing with newly arriving chunks until the listener cancels.
   */
  createRewindStream(backSec: number): ReadableStream<Uint8Array> {
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        controllerRef = controller;
        const history = this.snapshotFromBack(backSec);
        // Find the first real MP3 frame sync (0xFF 0xFB/FA/F3/F2) across buffered history so browsers
        // never decode a mid-frame garbage fragment; if none found (e.g. synthetic chunks), start at 0.
        let startChunkIdx = 0;
        let startByteOffset = 0;
        outer: for (let idx = 0; idx < history.length; idx++) {
          const c = history[idx]!;
          for (let i = 0; i < c.byteLength - 1; i++) {
            const b1 = c[i + 1]!;
            if (c[i] === 0xff && (b1 === 0xfb || b1 === 0xfa || b1 === 0xf3 || b1 === 0xf2)) {
              startChunkIdx = idx;
              startByteOffset = i;
              break outer;
            }
          }
        }
        for (let idx = startChunkIdx; idx < history.length; idx++) {
          let chunk = history[idx]!;
          if (idx === startChunkIdx && startByteOffset > 0) {
            chunk = chunk.subarray(startByteOffset);
          }
          controller.enqueue(chunk);
        }
        this.subscribers.add(controller);
      },
      cancel: () => {
        if (controllerRef) this.subscribers.delete(controllerRef);
      },
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.pumpLoop();
  }

  stop(): void {
    this.running = false;
    this.connected = false;
    try {
      this.abortCtrl?.abort();
    } catch {}
    for (const ctrl of Array.from(this.subscribers)) {
      try {
        ctrl.close();
      } catch {}
    }
    this.subscribers.clear();
  }

  private async pumpLoop(): Promise<void> {
    while (this.running) {
      this.abortCtrl = new AbortController();
      try {
        const res = await fetch(this.streamUrl, {
          headers: { 'User-Agent': 'Lavf/nixfm-rewind-ring' },
          signal: this.abortCtrl.signal,
        });
        if (!res.ok || !res.body) {
          this.connected = false;
          await Bun.sleep(3000);
          continue;
        }
        this.connected = true;
        const reader = res.body.getReader();
        try {
          while (this.running) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              this.pushChunk(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch {
        // Silent reconnect on transient Icecast or network hiccup
      }
      this.connected = false;
      if (this.running) await Bun.sleep(2500);
    }
  }
}
