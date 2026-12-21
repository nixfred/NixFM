// A Line Nine picture belongs to the same ID as its recording. The producer
// publishes a local photograph first, then swaps in the finished exposure.
// Browsers see the version change on their normal now-playing poll.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SegmentArtEngine } from './segment-art.ts';
import type { polarEpisode } from './polar-log.ts';

const subjects = [
  'station', 'mug', 'watches', 'mast', 'piano', 'switchboard', 'generator', 'chart',
  'reel', 'printer', 'porthole', 'tractor', 'headset', 'tunnel', 'dish', 'shelf',
] as const;

// Index the *broadcast order*, never the shuffled catalogue code. The first
// eleven slots follow the premiere and every group of sixteen changes takes.
export function reservePhoto(serial: number): string {
  if (serial === 0) return '/v2/polar-photos/receiver.jpg';
  const take = 1 + Math.floor(serial / subjects.length) % 3;
  return '/v2/polar-photos/' + subjects[serial % subjects.length] + '-' + take + '.jpg';
}

export async function polarPhotoUrl(artDir: string, id: string) {
  const file = id + '.jpg';
  const info = await stat(join(artDir, file)).catch(() => null);
  const version = info ? Math.floor(info.mtimeMs).toString(36) + '-' + info.size : 'reserve';
  return '/art/' + encodeURIComponent(file) + '?photo=' + version;
}

type Episode = ReturnType<typeof polarEpisode>;
type Studio = Pick<SegmentArtEngine, 'generateSegmentArt'>;
type Exposure = { engine: Studio; dir: string; id: string; episode: Episode };

export class PolarPhotos {
  private pending: Exposure[] = [];
  private active: Promise<void> | null = null;
  private recent: string[] = [];

  async prepare(dir: string, id: string, episode: Episode, staged?: string) {
    const reserve = reservePhoto(episode.serial);
    try {
      await mkdir(dir, { recursive: true });
      const master = staged && await stat(staged).catch(() => null);
      const source = staged && master && master.size > 4096
        ? staged : join(import.meta.dir, '../public', reserve);
      await copyFile(source, join(dir, id + '.jpg'));
      return '/art/' + id + '.jpg';
    } catch (error) {
      console.warn('[polar] using public reserve', id, String(error));
      return reserve;
    }
  }

  // One GPU request at a time. Keep room for the three queued talks even if
  // the current frame runs long. Never make airtime wait for the renderer.
  request(job: Exposure) {
    if (this.pending.length >= 3) {
      const skipped = this.pending.shift()!;
      console.warn('[polar] photo queue full, keeping reserve', skipped.id);
    }
    this.pending.push(job);
    this.active ??= Promise.resolve().then(() => this.drain());
    return this.active;
  }

  private async drain() {
    while (this.pending.length) {
      const { engine, dir, id, episode } = this.pending.shift()!;
      try {
        const result = await engine.generateSegmentArt({
          segmentId: 'frame-' + id, kind: 'polar', title: episode.title,
          topicSummary: episode.photo,
        });
        if (!result) {
          console.warn('[polar] photo unavailable, keeping reserve', id);
          continue;
        }
        const jpeg = await readFile(result.artPath);
        if (jpeg.length < 4096 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
          console.warn('[polar] invalid photograph, keeping reserve', id);
          continue;
        }
        const fingerprint = createHash('sha256').update(jpeg).digest('hex');
        if (this.recent.includes(fingerprint)) {
          console.warn('[polar] repeated photograph, keeping reserve', id);
          continue;
        }
        // Both files are on the art volume. A client gets a complete JPEG
        // even when it requests the image at the instant of publication.
        await rename(result.artPath, join(dir, id + '.jpg'));
        this.recent.push(fingerprint);
        if (this.recent.length > 48) this.recent.shift();
        console.log('[polar] photo ready', id, result.renderSec + 's');
      } catch (error) {
        console.warn('[polar] photo deferred', id, String(error));
      }
    }
    this.active = null;
  }
}
