// NIX/FM Live HLS HTTP Server (LAN origin behind Broadcast Edge CT 131 nginx)
// Serves atomic RAM-backed HLS playlists and MPEG-TS segments for CH 1 and CH 2 from /dev/shm/nixfm-hls.

import { stat } from 'node:fs/promises';
import { join } from 'node:path';

const PORT = Number(process.env.NIXFM_HLS_PORT || '19380');
const BIND_HOST = process.env.NIXFM_HLS_BIND || '0.0.0.0';
const HLS_ROOT = process.env.NIXFM_HLS_DIR || '/dev/shm/nixfm-hls';

const SAFE_PATH_RE = /^\/(ch1|ch2)\/(stream\.m3u8|seg-\d{1,9}\.ts)$/;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

async function channelHealth(ch: 'ch1' | 'ch2'): Promise<{ live: boolean; ageSec: number | null }> {
  try {
    const st = await stat(join(HLS_ROOT, ch, 'stream.m3u8'));
    const ageSec = Math.max(0, Number(((Date.now() - st.mtimeMs) / 1000).toFixed(1)));
    return { live: ageSec < 15 && st.size > 40, ageSec };
  } catch {
    return { live: false, ageSec: null };
  }
}

Bun.serve({
  port: PORT,
  hostname: BIND_HOST,
  development: false,
  async fetch(req) {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: CORS_HEADERS });
    }
    const url = new URL(req.url);
    if (url.pathname === '/health') {
      const [ch1, ch2] = await Promise.all([channelHealth('ch1'), channelHealth('ch2')]);
      return Response.json(
        { ok: ch1.live || ch2.live, ch1, ch2, root: HLS_ROOT },
        { headers: { 'Cache-Control': 'no-cache', ...CORS_HEADERS } },
      );
    }
    const match = SAFE_PATH_RE.exec(url.pathname);
    if (!match) {
      return new Response('Not found', { status: 404, headers: CORS_HEADERS });
    }
    const [, ch, file] = match;
    const fullPath = join(HLS_ROOT, ch!, file!);
    const f = Bun.file(fullPath);
    if (!(await f.exists())) {
      return new Response('Stream warming up', { status: 404, headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS } });
    }
    const isPlaylist = file!.endsWith('.m3u8');
    const headers: Record<string, string> = {
      'Content-Type': isPlaylist ? 'application/vnd.apple.mpegurl; charset=utf-8' : 'video/mp2t',
      'Cache-Control': isPlaylist ? 'no-cache, no-store, must-revalidate' : 'public, max-age=60',
      ...CORS_HEADERS,
    };
    if (req.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(f.size) } });
    }
    return new Response(f, { status: 200, headers });
  },
});

console.log(`[nixfm-hls-server] Serving ${HLS_ROOT} on http://${BIND_HOST}:${PORT}`);
