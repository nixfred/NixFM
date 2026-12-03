import {
  formatShortEtDate,
  type RgmsFredCommentInput,
  type RgmsHostBeef,
  type RgmsHostTrait,
  type RgmsRecallResult,
  type RgmsSegmentInput,
  type RgmsSegmentRecord,
  type RgmsStationMoment,
  type StationMomentKind,
} from './rgms.ts';

/**
 * Thin, fail-open HTTP client for RGMS (nixfm-rgms.service on 127.0.0.1:7710).
 * Tight timeouts guarantee RGMS can never stall broadcast generation or web requests.
 */

const DEFAULT_RGMS_URL = process.env.RGMS_URL || 'http://127.0.0.1:7710';

export class RgmsClient {
  private readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_RGMS_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async health(): Promise<Record<string, unknown> | null> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/health`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async ingestSegment(seg: RgmsSegmentInput): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/v1/segments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(seg),
        signal: AbortSignal.timeout(2500),
      });
    } catch {}
  }

  async recordFredComment(input: RgmsFredCommentInput): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/v1/fred-comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(2500),
      });
    } catch {}
  }

  async getSegmentById(id: string): Promise<RgmsSegmentRecord | null> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/segments/${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { ok?: boolean; segment?: RgmsSegmentRecord };
      return data?.segment || null;
    } catch {
      return null;
    }
  }

  async searchSegments(opts: { q?: string; host?: string; days?: number; limit?: number } = {}): Promise<
    Array<{
      id: string;
      type: string;
      title: string;
      subtitle: string;
      sourceUrl: string;
      airedAt: string;
      durationSec: number;
      hosts: string[];
      summary: string;
    }>
  > {
    try {
      const u = new URL(`${this.baseUrl}/v1/segments`);
      if (opts.q) u.searchParams.set('q', opts.q);
      if (opts.host) u.searchParams.set('host', opts.host);
      if (opts.days) u.searchParams.set('days', String(opts.days));
      if (opts.limit) u.searchParams.set('limit', String(opts.limit));
      const res = await fetch(u.toString(), { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return [];
      const data = (await res.json()) as { segments?: any[] };
      return Array.isArray(data?.segments) ? data.segments : [];
    } catch {
      return [];
    }
  }

  async recall(query: string, opts: { host?: string; limit?: number } = {}): Promise<RgmsRecallResult | null> {
    if (!query.trim()) return null;
    try {
      const res = await fetch(`${this.baseUrl}/v1/recall`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, host: opts.host, limit: opts.limit ?? 5 }),
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) return null;
      return (await res.json()) as RgmsRecallResult;
    } catch {
      return null;
    }
  }

  async listBeefs(): Promise<RgmsHostBeef[]> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/beefs`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return [];
      const data = (await res.json()) as { beefs?: RgmsHostBeef[] };
      return Array.isArray(data?.beefs) ? data.beefs : [];
    } catch {
      return [];
    }
  }

  async getBeefPrompt(hosts: string[]): Promise<string> {
    if (!hosts.length) return '';
    try {
      const res = await fetch(`${this.baseUrl}/v1/beefs/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hosts }),
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return '';
      const data = (await res.json()) as { prompt?: string };
      return String(data?.prompt || '').trim();
    } catch {
      return '';
    }
  }

  /** Fetch the unified RGMS 2.0 Station Continuity, Host Personalities & Rated-R Drama Brief. */
  async getContinuityPrompt(opts: {
    hosts: string[];
    topic: string;
    excludeSegmentId?: string;
    limit?: number;
  }): Promise<string> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/continuity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return '';
      const data = (await res.json()) as { prompt?: string };
      return String(data?.prompt || '').trim();
    } catch {
      return '';
    }
  }

  async listMoments(opts: { kind?: StationMomentKind; host?: string; hours?: number; limit?: number } = {}): Promise<RgmsStationMoment[]> {
    try {
      const u = new URL(`${this.baseUrl}/v1/moments`);
      if (opts.kind) u.searchParams.set('kind', opts.kind);
      if (opts.host) u.searchParams.set('host', opts.host);
      if (opts.hours) u.searchParams.set('hours', String(opts.hours));
      if (opts.limit) u.searchParams.set('limit', String(opts.limit));
      const res = await fetch(u.toString(), { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return [];
      const data = (await res.json()) as { moments?: RgmsStationMoment[] };
      return Array.isArray(data?.moments) ? data.moments : [];
    } catch {
      return [];
    }
  }

  async listHostTraits(): Promise<RgmsHostTrait[]> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/hosts`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return [];
      const data = (await res.json()) as { hosts?: RgmsHostTrait[] };
      return Array.isArray(data?.hosts) ? data.hosts : [];
    } catch {
      return [];
    }
  }

  /** Format RGMS recall hits into compact, authoritative prompt context for Q&A or talk shows. */
  async buildRecallPromptBlock(query: string, opts: { limit?: number } = {}): Promise<string> {
    const rec = await this.recall(query, { limit: opts.limit ?? 4 });
    if (!rec) return '';
    const lines: string[] = [];

    if (rec.segments.length > 0) {
      lines.push('RGMS PAST BROADCAST ARCHIVE (REAL EARLIER NIX/FM SHOWS — USE THESE EXACT DATES, HOSTS & QUOTES IF RELEVANT):');
      for (const hit of rec.segments.slice(0, 4)) {
        const s = hit.segment;
        const when = formatShortEtDate(s.airedAt);
        const hosts = s.hosts.length ? s.hosts.join(' & ') : 'Studio Crew';
        const urlNote = s.sourceUrl ? ` (${s.sourceUrl})` : '';
        lines.push(`- [${when} · ${hosts}] "${s.title}"${urlNote} — ${hit.snippet}`);
      }
    }

    if (rec.fredComments.length > 0) {
      lines.push('RGMS VERIFIED FRED PAST COMMENTS (REMEMBER WHAT FRED SAID PREVIOUSLY):');
      for (const fc of rec.fredComments.slice(0, 3)) {
        const when = formatShortEtDate(fc.at);
        const segRef = fc.segmentTitle ? ` (re: "${fc.segmentTitle}")` : '';
        const rep = fc.replySummary ? ` | Studio replied: ${fc.replySummary}` : '';
        lines.push(`- [${when}]${segRef} Fred said: "${fc.comment}"${rep}`);
      }
    }

    if (rec.beefs.length > 0) {
      lines.push('RGMS ACTIVE STUDIO HOST BEEFS:');
      for (const b of rec.beefs.slice(0, 2)) {
        const last = b.recentEvents[b.recentEvents.length - 1];
        lines.push(
          `- ${b.hostA} vs ${b.hostB} ("${b.title}", ${b.roundsCount} rounds): ${b.premise}${last ? ` Latest jab (${last.speaker}): ${last.jab}` : ''}`,
        );
      }
    }

    return lines.join('\n').slice(0, 1800);
  }
}
