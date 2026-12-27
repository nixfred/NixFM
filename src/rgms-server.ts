#!/usr/bin/env bun
/**
 * RGMS Standalone Microservice (nixfm-rgms.service) on Studio VM 130 (127.0.0.1:7710).
 *
 * Dedicated SQLite WAL + FTS5 + local Ollama vector memory server for NIX/FM hosts.
 * Keeps long-term broadcast history, verified Fred comments, and evolving host beefs
 * cleanly isolated from nixfm-producer and nixfm-web restarts.
 */
import { join } from 'node:path';
import {
  RgmsStore,
  type RgmsFredCommentInput,
  type RgmsSegmentInput,
  type StationMomentKind,
} from './rgms.ts';

const PORT = Number(process.env.RGMS_PORT || '7710');
const HOST = process.env.RGMS_HOST || '127.0.0.1';
const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const DB_PATH = process.env.RGMS_DB_PATH || join(STATE_DIR, 'rgms.sqlite');
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://10.0.0.201:11434';
const EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text';

const store = new RgmsStore(DB_PATH);
let embedCooldownUntil = 0;

async function embedText(text: string): Promise<number[]> {
  if (!text.trim() || Date.now() < embedCooldownUntil) return [];
  try {
    const res = await fetch(`${OLLAMA_URL.replace(/\/+$/, '')}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, prompt: text.slice(0, 900) }),
      signal: AbortSignal.timeout(4500),
    });
    if (res.status === 503 || res.status === 429) {
      // Back off 5 minutes when hex GPU is pinned to the primary chat model (FTS5 + station_moments stay <2ms)
      embedCooldownUntil = Date.now() + 5 * 60_000;
      return [];
    }
    if (!res.ok) return [];
    const data = (await res.json()) as { embedding?: number[] };
    return Array.isArray(data?.embedding) ? data.embedding : [];
  } catch {
    embedCooldownUntil = Date.now() + 2 * 60_000;
    return [];
  }
}

// Gentle background vector backfill: embeds 5 un-embedded recent segments every 12 seconds so hex stays cool!
let embedBusy = false;
async function embedBackfillTick(): Promise<void> {
  if (embedBusy) return;
  embedBusy = true;
  try {
    const batch = store.listUnembeddedSegmentIds(5);
    for (const item of batch) {
      const vec = await embedText(item.text);
      if (vec.length > 0) {
        store.setSegmentEmbedding(item.id, vec);
      } else {
        break;
      }
    }
  } catch {}
  embedBusy = false;
}

// The SQLite store is ready. Serve live requests while filling gaps in the archive.
Bun.serve({
  hostname: HOST,
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === '/v1/health' && req.method === 'GET') {
      return Response.json({ ok: true, service: 'nixfm-rgms', ...store.getStats() });
    }

    if (path === '/v1/segments' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as RgmsSegmentInput | null;
      if (!body || !body.id) {
        return Response.json({ ok: false, error: 'Missing segment id' }, { status: 400 });
      }
      const res = store.ingestSegment(body);
      // Embed freshly ingested segment immediately in background
      if (res.inserted || !body.embedding) {
        const embText = `${body.title || ''} (${(body.hosts || []).join(', ')}): ${body.summary || body.subtitle || ''}`;
        void embedText(embText).then((vec) => {
          if (vec.length > 0) store.setSegmentEmbedding(body.id, vec);
        });
      }
      return Response.json({ ok: true, ...res });
    }

    if (path === '/v1/segments' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || '30');
      const host = url.searchParams.get('host') || undefined;
      const q = url.searchParams.get('q') || undefined;
      const days = Number(url.searchParams.get('days') || '0') || undefined;
      const items = store.listRecentSegments({ limit, host, q, days });
      return Response.json({
        ok: true,
        count: items.length,
        segments: items.map((s) => ({
          id: s.id,
          type: s.type,
          title: s.title,
          subtitle: s.subtitle,
          sourceUrl: s.sourceUrl,
          airedAt: s.airedAt,
          durationSec: s.durationSec,
          hosts: s.hosts,
          summary: s.summary,
        })),
      });
    }

    if (path.startsWith('/v1/segments/') && req.method === 'GET') {
      let segId = '';
      try {
        segId = decodeURIComponent(path.slice('/v1/segments/'.length));
      } catch {
        return Response.json({ ok: false, error: 'Invalid segment id encoding' }, { status: 400 });
      }
      const seg = store.getSegmentById(segId);
      if (!seg) return Response.json({ ok: false, error: 'Segment not found' }, { status: 404 });
      return Response.json({ ok: true, segment: seg });
    }

    if (path === '/v1/recall' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { query?: string; host?: string; limit?: number };
      const query = String(body?.query || '').trim();
      const queryVec = query ? await embedText(query) : [];
      const result = store.recall({
        query,
        host: body?.host,
        limit: body?.limit ?? 5,
        queryVec,
      });
      return Response.json({ ok: true, ...result });
    }

    if (path === '/v1/fred-comments' && req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as RgmsFredCommentInput | null;
      if (!body || !body.comment) {
        return Response.json({ ok: false, error: 'Missing comment' }, { status: 400 });
      }
      const vec = await embedText(`${body.comment} ${body.segmentTitle || ''}`);
      const rec = store.recordFredComment({ ...body, embedding: vec });
      return Response.json({ ok: true, record: rec });
    }

    if (path === '/v1/beefs' && req.method === 'GET') {
      return Response.json({ ok: true, beefs: store.listBeefs() });
    }

    if (path === '/v1/beefs/prompt' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { hosts?: string[] };
      const hosts = Array.isArray(body?.hosts) ? body.hosts.map((h) => String(h)) : [];
      return Response.json({ ok: true, prompt: store.buildBeefPromptForHosts(hosts) });
    }

    if (path === '/v1/continuity' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as {
        hosts?: string[];
        topic?: string;
        excludeSegmentId?: string;
        limit?: number;
      };
      const hosts = Array.isArray(body?.hosts) ? body.hosts.map((h) => String(h)) : [];
      const prompt = store.buildContinuityBrief({
        hosts,
        topic: String(body?.topic || ''),
        excludeSegmentId: body?.excludeSegmentId ? String(body.excludeSegmentId) : undefined,
        limit: body?.limit,
      });
      return Response.json({ ok: true, prompt });
    }

    if (path === '/v1/moments' && req.method === 'GET') {
      const kindRaw = url.searchParams.get('kind') || '';
      const kind = ['beef', 'dread', 'bubbly', 'hottake', 'story'].includes(kindRaw)
        ? (kindRaw as StationMomentKind)
        : undefined;
      const host = url.searchParams.get('host') || undefined;
      const hours = Number(url.searchParams.get('hours') || '0') || undefined;
      const limit = Number(url.searchParams.get('limit') || '20');
      const moments = store.listMoments({ kind, host, hours, limit });
      return Response.json({ ok: true, count: moments.length, moments });
    }

    if (path === '/v1/hosts' && req.method === 'GET') {
      return Response.json({ ok: true, hosts: store.listHostTraits() });
    }

    if (path === '/v1/backfill' && req.method === 'POST') {
      const bf = await store.backfillFromStateDir(STATE_DIR);
      return Response.json({ ok: true, ...bf, stats: store.getStats() });
    }

    return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
  },
});

const initBackfill = await store.backfillFromStateDir(STATE_DIR, { onlyMissing: true });
const initStats = store.getStats();
console.log(
  `[rgms] Radio Global Memory System online at http://${HOST}:${PORT} (db=${DB_PATH}, segments=${initStats.segments}, moments=${initStats.moments}, hostTraits=${initStats.hostTraits}, embedded=${initStats.embeddedSegments}, fredComments=${initStats.fredComments}, beefs=${initStats.beefs.length}, newlyBackfilled=${initBackfill.transcriptSegments + initBackfill.clipSegments + initBackfill.airingSegments})`,
);

setInterval(() => {
  void embedBackfillTick();
}, 12_000);
void embedBackfillTick();
