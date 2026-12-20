import { describe, expect, test } from 'bun:test';
import guard from './worker.js';

const site = { STATION_ORIGIN: 'live.nixfm.com', MAINTENANCE_MODE: 'auto' };

async function visit(request: Request, origin: (request: Request, init?: RequestInit) => Promise<Response>) {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = origin as typeof fetch;
    return await guard.fetch(request, site);
  } finally {
    globalThis.fetch = original;
  }
}

describe('NIX/FM public domains', () => {
  test('www and plain HTTP keep the request path and query on the HTTPS apex', async () => {
    for (const host of ['https://www.nixfm.com', 'http://nixfm.com', 'http://www.nixfm.com']) {
      for (const path of ['/omarchy/bside/4?x=one%20two&ch=2', '//example.org/clip?i=1']) {
        const result = await guard.fetch(new Request(host + path), site);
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
      expect(upstream.url).toBe('https://live.nixfm.com/api/example?ch=2');
      expect(upstream.method).toBe('POST');
      expect(await upstream.json()).toEqual({channel:2});
      expect(init?.redirect).toBe('manual');
      return new Response(null, { status:302, headers:{ Location:'/tesla?ch=2' } });
    });
    expect(result.status).toBe(302);
    expect(result.headers.get('location')).toBe('/tesla?ch=2');
  });

  test('both mounts, HLS, SSE and partial media stream without the page timeout', async () => {
    for (const path of ['/stream.mp3', '/omarchy.mp3', '/api/events', '/iptv/ch1/stream.m3u8', '/clips/id.mp4']) {
      const request = new Request('https://nixfm.com' + path, {headers:{Range:'bytes=8-15'}});
      const result = await visit(request, async (upstream, init) => {
        expect(upstream.url).toBe('https://live.nixfm.com' + path);
        expect(upstream.headers.get('range')).toBe('bytes=8-15');
        expect(init?.signal).toBeUndefined();
        return new Response('12345678', { status:206, headers:{ 'Content-Range':'bytes 8-15/20' } });
      });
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
