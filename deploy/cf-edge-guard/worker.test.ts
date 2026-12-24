import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import guard from './worker.js';
import redirect from './site.toml';
import edge from './wrangler.toml';
import directRoutes from './direct-routes.json';
import tunnel from '../config/cloudflared-ingress.example.json';

async function visit(request: Request, origin: (request: Request, init?: RequestInit) => Promise<Response>, vars = edge.vars) {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = origin as typeof fetch;
    return await guard.fetch(request, vars);
  } finally {
    globalThis.fetch = original;
  }
}

describe('NIX/FM public domains', () => {
  test('only www is a custom domain and the apex reaches the station tunnel', () => {
    expect(redirect.routes).toEqual([{ pattern: 'www.nixfm.com', custom_domain: true }]);
    expect(edge.routes).toContainEqual({ pattern: 'nixfm.com/*', zone_name: 'nixfm.com' });
    expect(edge.vars).not.toHaveProperty('STATION_ORIGIN');
    const ingress = tunnel.config.ingress.filter(rule => rule.hostname === 'example.com');
    expect(ingress).toEqual([
      { hostname: 'example.com', path: '^/stream\\.mp3$', service: 'http://<EDGE_HOST_IP>:8000' },
      { hostname: 'example.com', service: 'http://<EDGE_HOST_IP>:7700' },
    ]);
  });

  test('the player hits the timing mirror even when the public MP3 bypasses nginx', () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const page = source('../../public/v2/new.html');
    const engine = page.slice(page.indexOf('function activeStreamUrl()'), page.indexOf('function syncRewindUi()'));
    const stream = new Function('state', 'isTvMode', engine + '\nreturn activeStreamUrl();');
    const path = stream({channel:1}, false);
    expect(stream({channel:1}, true)).toBe('/stream.mp3');
    expect(stream({channel:2}, false)).toBe('/omarchy.mp3');
    expect(stream({channel:1, rewindBackSec:30}, false)).toBe('/api/rewind/stream.mp3?back=30');
    for (const host of ['example.com', 'live.example.com', 'radio.example.com']) {
      const rule = tunnel.config.ingress.find(r => r.hostname === host && (!r.path || new RegExp(r.path).test(path)));
      expect(rule?.service).toBe('http://<EDGE_HOST_IP>:7700');
    }
    expect(directRoutes.some(r => r.script === null && ('nixfm.com' + path).startsWith(r.pattern.slice(0,-1)))).toBe(true);
    const nginx = source('../edge/nginx-nixfm-edge.conf');
    expect(nginx).toContain('location = ' + path + ' {\n        rewrite ^ /stream.mp3 last;');
    expect(nginx).toContain('location = /stream.mp3 {\n        mirror /_geo_ping_ch1;');
    expect(nginx).toContain('proxy_set_header X-NixFM-Tune $arg_tune;');
  });

  test('direct routes bypass the page guard for media while preserving health and listener APIs', () => {
    const direct = (path: string) => directRoutes.some(route =>
      route.script === null && route.pattern.endsWith('*') &&
      ('nixfm.com' + path).startsWith(route.pattern.slice(0, -1)));
    for (const path of ['/stream.mp3?x=1', '/omarchy.mp3', '/standby.mp3', '/iptv/ch1/stream.m3u8',
      '/art/song.png', '/clips/name.mp4', '/ch2/cover.jpg', '/api/ch2/track/1/audio.mp3']) {
      expect(direct(path)).toBe(true);
    }
    for (const path of ['/', '/omarchy', '/api/health', '/api/now-playing', '/api/ch2/state']) {
      expect(direct(path)).toBe(false);
    }
  });

  test('www and plain HTTP keep the request path and query on the HTTPS apex', async () => {
    for (const host of ['https://www.nixfm.com', 'http://nixfm.com', 'http://www.nixfm.com']) {
      for (const path of ['/omarchy/bside/4?x=one%20two&ch=2', '//example.org/clip?i=1']) {
        const result = await guard.fetch(new Request(host + path), host.includes('www.') ? redirect.vars : edge.vars);
        expect(result.status).toBe(308);
        expect(result.headers.get('location')).toBe('https://nixfm.com' + path);
      }
    }
  });

  test('apex forwards the actual request, including the body, and preserves the Tesla redirect', async () => {
    const request = new Request('https://nixfm.com/api/example?ch=2', {
      method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{"channel":2}',
    });
    const result = await visit(request, async (upstream, init) => {
      expect(upstream.url).toBe('https://nixfm.com/api/example?ch=2');
      expect(upstream.method).toBe('POST');
      expect(await upstream.json()).toEqual({channel:2});
      expect(init?.redirect).toBe('manual');
      return new Response(null, { status:302, headers:{ Location:'/tesla?ch=2' } });
    });
    expect(result.status).toBe(302);
    expect(result.headers.get('location')).toBe('/tesla?ch=2');
  });

  test('the recovery origin streams both mounts and partial media without the page timeout', async () => {
    for (const path of ['/stream.mp3', '/omarchy.mp3', '/api/events', '/iptv/ch1/stream.m3u8', '/clips/id.mp4']) {
      const request = new Request('https://nixfm.com' + path, {headers:{Range:'bytes=8-15'}});
      const result = await visit(request, async (upstream, init) => {
        expect(upstream.url).toBe('https://live.nixfm.com' + path);
        expect(upstream.headers.get('range')).toBe('bytes=8-15');
        expect(init?.signal).toBeUndefined();
        return new Response('12345678', { status:206, headers:{ 'Content-Range':'bytes 8-15/20' } });
      }, redirect.vars);
      expect(result.status).toBe(206);
      expect(result.headers.get('content-range')).toBe('bytes 8-15/20');
      expect(await result.text()).toBe('12345678');
    }
  });

  test('failover keeps the player and JSON health status distinct', async () => {
    const offline = async () => new Response(null, {status:530});
    const root = await visit(new Request('https://nixfm.com/'), offline);
    expect(root.status).toBe(503);
    expect(await root.text()).toContain('NIX/FM 4.0');
    const health = await visit(new Request('https://nixfm.com/api/health'), offline);
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({status:'standby'});
  });

  test('legacy hosts stay reachable for browsers with a cached 301', async () => {
    for (const host of ['radio.nixfred.com', 'nixfm.nixfred.com']) {
      const url = 'https://' + host + '/4?ch=2';
      const result = await visit(new Request(url), async (upstream) => new Response(upstream.url));
      expect(await result.text()).toBe(url);
    }
  });
});
