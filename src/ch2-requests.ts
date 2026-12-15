// NIX/FM CH 2 Request Spin Queue (Official Omarchy 33 Countdown + 69 B-Sides)
// Lets listeners on the Broadcast Control Wall, Tesla UI, or Listener Chat (!spin)
// request any Countdown track (#1-#33) or B-Side (B01-B69) with DJ nixfred's intro,
// strictly on CH 02 (CH 01 talk is never interrupted, Icecast mounts stay 100% live).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface Ch2RequestTarget {
  kind: 'track' | 'bside';
  num: number;
  code: string;
  title: string;
  artist: string;
  coverUrl: string;
  audioUrl: string;
}

export interface Ch2SpinRecord extends Ch2RequestTarget {
  id: string;
  requestedBy: string;
  city: string;
  source: 'web' | 'tesla' | 'chat';
  requestedAt: string;
}

export interface Ch2TrackCatalogItem {
  track: number;
  title: string;
  artist: string;
  coverUrl?: string;
}

export interface Ch2BsideCatalogItem {
  bside: number;
  title: string;
  artist: string;
  coverUrl?: string;
}

const MAX_RECENT_SPINS = 20;
const REQUEST_COOLDOWN_MS = 20_000;

function cleanField(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function resolveCh2RequestTarget(
  input: { kind?: string; num?: number; query?: string },
  tracks: Ch2TrackCatalogItem[],
  bsides: Ch2BsideCatalogItem[],
): Ch2RequestTarget | null {
  const mkTrack = (t: Ch2TrackCatalogItem): Ch2RequestTarget => {
    const pad = String(t.track).padStart(2, '0');
    return {
      kind: 'track',
      num: t.track,
      code: `#${pad}`,
      title: t.title,
      artist: t.artist,
      coverUrl: t.coverUrl || `/art/bumper-cover-${pad}.jpg`,
      audioUrl: `/api/ch2/track/${t.track}/audio.mp3`,
    };
  };
  const mkBside = (b: Ch2BsideCatalogItem): Ch2RequestTarget => {
    const pad = String(b.bside).padStart(2, '0');
    return {
      kind: 'bside',
      num: b.bside,
      code: `B${pad}`,
      title: b.title,
      artist: b.artist,
      coverUrl: b.coverUrl || '/art/bumper-cover-01.jpg',
      audioUrl: `/api/ch2/bside/${b.bside}/audio.mp3`,
    };
  };

  if (input.kind === 'track' && Number.isFinite(Number(input.num))) {
    const found = tracks.find((t) => t.track === Math.floor(Number(input.num)));
    return found ? mkTrack(found) : null;
  }
  if (input.kind === 'bside' && Number.isFinite(Number(input.num))) {
    const found = bsides.find((b) => b.bside === Math.floor(Number(input.num)));
    return found ? mkBside(found) : null;
  }

  const q = cleanField(input.query, 120);
  if (!q) return null;

  // Explicit B-side number: "B12", "bside 12", "b-side #12"
  const bMatch = /^(?:b-?side\s*#?|b)\s*0?(\d{1,2})$/i.exec(q);
  if (bMatch) {
    const n = Number.parseInt(bMatch[1]!, 10);
    const found = bsides.find((b) => b.bside === n);
    if (found) return mkBside(found);
  }

  // Explicit countdown track number: "#7", "track 7", "7"
  const tMatch = /^(?:track\s*#?|countdown\s*#?|#)?\s*0?(\d{1,2})$/i.exec(q);
  if (tMatch) {
    const n = Number.parseInt(tMatch[1]!, 10);
    const found = tracks.find((t) => t.track === n);
    if (found) return mkTrack(found);
  }

  const low = q.toLowerCase();
  const exactTrack = tracks.find((t) => t.title.toLowerCase().includes(low) || t.artist.toLowerCase().includes(low));
  if (exactTrack) return mkTrack(exactTrack);
  const exactBside = bsides.find((b) => b.title.toLowerCase().includes(low) || b.artist.toLowerCase().includes(low));
  if (exactBside) return mkBside(exactBside);

  // Token overlap fallback
  const tokens = low.split(/\s+/).filter((w) => w.length >= 2);
  if (tokens.length > 0) {
    let bestScore = 0;
    let bestTarget: Ch2RequestTarget | null = null;
    for (const t of tracks) {
      const hay = `${t.title} ${t.artist}`.toLowerCase();
      const score = tokens.filter((tok) => hay.includes(tok)).length;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = mkTrack(t);
      }
    }
    for (const b of bsides) {
      const hay = `${b.title} ${b.artist}`.toLowerCase();
      const score = tokens.filter((tok) => hay.includes(tok)).length;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = mkBside(b);
      }
    }
    if (bestScore > 0) return bestTarget;
  }

  return null;
}

export class Ch2RequestStore {
  private readonly statePath: string;
  private spins: Ch2SpinRecord[] = [];
  private rates = new Map<string, number>();

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'ch2-requests.json');
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as { spins?: Ch2SpinRecord[] };
      if (Array.isArray(raw?.spins)) {
        this.spins = raw.spins.slice(0, MAX_RECENT_SPINS);
      }
    } catch {}
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    await writeFile(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), spins: this.spins }, null, 2));
    await rename(tmp, this.statePath);
  }

  list(limit = 12): Ch2SpinRecord[] {
    return this.spins.slice(0, Math.max(1, Math.min(MAX_RECENT_SPINS, limit)));
  }

  async enqueue(opts: {
    target: Ch2RequestTarget;
    requestedBy: string;
    city?: string;
    source?: 'web' | 'tesla' | 'chat';
    clientKey: string;
    verifiedFred?: boolean;
  }): Promise<{ ok: true; spin: Ch2SpinRecord } | { ok: false; status: number; error: string }> {
    const now = Date.now();
    if (!opts.verifiedFred) {
      const prev = this.rates.get(opts.clientKey) || 0;
      if (now - prev < REQUEST_COOLDOWN_MS) {
        return { ok: false, status: 429, error: 'Wait 20 seconds between CH 2 request spins.' };
      }
      this.rates.set(opts.clientKey, now);
      if (this.rates.size > 500) {
        const cutoff = now - REQUEST_COOLDOWN_MS * 3;
        for (const [k, ts] of this.rates) {
          if (ts < cutoff) this.rates.delete(k);
        }
        while (this.rates.size > 500) {
          const oldest = this.rates.keys().next().value;
          if (!oldest) break;
          this.rates.delete(oldest);
        }
      }
    }
    const spin: Ch2SpinRecord = {
      ...opts.target,
      id: `spin-${now}-${Math.random().toString(36).slice(2, 6)}`,
      requestedBy: cleanField(opts.requestedBy, 28) || 'Listener',
      city: cleanField(opts.city, 32),
      source: opts.source || 'web',
      requestedAt: new Date(now).toISOString(),
    };
    this.spins.unshift(spin);
    this.spins = this.spins.slice(0, MAX_RECENT_SPINS);
    await this.save();
    return { ok: true, spin };
  }
}
