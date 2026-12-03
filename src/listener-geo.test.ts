import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInternalNonListener, ListenerGeoAtlas } from './listener-geo.ts';

function makeCfReq(url: string, ip: string, ua: string, city: string, region: string, lat: string, lon: string): Request {
  return new Request(url, {
    headers: {
      'user-agent': ua,
      'cf-connecting-ip': ip,
      'cf-ipcity': city,
      'cf-region-code': region,
      'cf-ipcountry': 'US',
      'cf-iplatitude': lat,
      'cf-iplongitude': lon,
    },
  });
}

describe('ListenerGeoAtlas live counts, dedupe & bot filtering', () => {
  test('unifies browser tab UA and Safari/iOS AppleCoreMedia audio UA from the same IP into 1 live listener', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-geo-test-'));
    try {
      const atlas = new ListenerGeoAtlas(dir);
      await atlas.load();

      // Same listener IP hitting /api/now-playing with Safari and /stream.mp3 with AppleCoreMedia
      atlas.recordVisit(
        makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.10', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1', 'Fort Collins', 'CO', '40.585', '-105.084'),
        '10.0.0.203',
        false,
      );
      atlas.recordVisit(
        makeCfReq('https://radio.nixfred.com/stream.mp3', '198.51.100.10', 'AppleCoreMedia/1.0.0.22A3354 (iPhone; U; CPU OS 18_0)', 'Fort Collins', 'CO', '40.585', '-105.084'),
        '10.0.0.203',
        false,
      );

      const snap = atlas.getSnapshot();
      expect(snap.liveCount).toBe(1);
      expect(snap.liveCities.length).toBe(1);
      expect(snap.liveCities[0]!.label).toBe('Fort Collins, CO');
      expect(snap.liveCities[0]!.listeners).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('filters bots, link unfurlers, YouTube FFmpeg Lavf relay, and ?tv=1 kiosk polls', () => {
    expect(isInternalNonListener(new Request('http://10.0.0.46:7700/api/now-playing?tv=1', { headers: { 'user-agent': 'Mozilla/5.0 Chromium' } }), '10.0.0.128')).toBe(true);
    expect(isInternalNonListener(new Request('http://10.0.0.46:7700/stream.mp3', { headers: { 'user-agent': 'Lavf/61.7.100' } }), '10.0.0.128')).toBe(true);
    expect(isInternalNonListener(makeCfReq('https://radio.nixfred.com/', '198.51.100.55', 'Twitterbot/1.0', 'San Jose', 'CA', '37.338', '-121.886'), '10.0.0.203')).toBe(true);
    expect(isInternalNonListener(makeCfReq('https://radio.nixfred.com/', '198.51.100.56', 'Discordbot/2.0', 'San Jose', 'CA', '37.338', '-121.886'), '10.0.0.203')).toBe(true);
    expect(isInternalNonListener(makeCfReq('https://radio.nixfred.com/', '198.51.100.57', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0', 'San Jose', 'CA', '37.338', '-121.886'), '10.0.0.203')).toBe(true);
    // Real listener passes
    expect(isInternalNonListener(makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.99', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0', 'New York City', 'NY', '40.714', '-74.006'), '10.0.0.203')).toBe(false);
  });

  test('sorts live cities by liveListeners descending and liveCount matches sum of liveCities', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-geo-sort-'));
    try {
      const atlas = new ListenerGeoAtlas(dir);
      await atlas.load();

      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.1', 'Mozilla/5.0', 'New York City', 'NY', '40.714', '-74.006'), '10.0.0.203', false);
      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.2', 'Mozilla/5.0', 'Atlanta', 'GA', '33.749', '-84.388'), '10.0.0.203', false);
      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.3', 'Mozilla/5.0', 'Atlanta', 'GA', '33.749', '-84.388'), '10.0.0.203', false);

      const snap = atlas.getSnapshot();
      expect(snap.liveCount).toBe(3);
      expect(snap.liveCities.reduce((a, b) => a + b.listeners, 0)).toBe(snap.liveCount);
      expect(snap.recentCities[0]!.label).toBe('Atlanta, GA');
      expect(snap.recentCities[0]!.liveListeners).toBe(2);
      expect(snap.recentCities[1]!.label).toBe('New York City, NY');
      expect(snap.recentCities[1]!.liveListeners).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('trusts Broadcast Edge proxy peer IP (10.0.0.47) and persists live cities across restart with zero raw IPs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-geo-edge-'));
    try {
      const atlas1 = new ListenerGeoAtlas(dir);
      await atlas1.load();
      atlas1.recordVisit(
        makeCfReq('https://radio.nixfred.com/api/now-playing', '198.51.100.77', 'Mozilla/5.0', 'Reno', 'NV', '39.530', '-119.814'),
        '10.0.0.47',
        false,
      );
      await atlas1.flushNow();

      // Simulate Studio VM restart loading listener-geo.json from disk
      const atlas2 = new ListenerGeoAtlas(dir);
      await atlas2.load();
      const snap = atlas2.getSnapshot();
      expect(snap.liveCount).toBe(1);
      expect(snap.liveCities[0]!.label).toBe('Reno, NV');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('tracks per-channel live counts (CH 1 vs CH 2) across cities and restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-geo-ch-'));
    try {
      const atlas = new ListenerGeoAtlas(dir);
      await atlas.load();
      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/api/now-playing?ch=1', '198.51.100.11', 'Mozilla/5.0', 'Atlanta', 'GA', '33.749', '-84.388'), '10.0.0.47', false, 1);
      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/api/ch2/state', '198.51.100.12', 'Mozilla/5.0', 'Atlanta', 'GA', '33.749', '-84.388'), '10.0.0.47', false, 2);
      atlas.recordVisit(makeCfReq('https://radio.nixfred.com/omarchy.mp3', '198.51.100.13', 'Mozilla/5.0', 'Zurich', 'ZH', '47.376', '8.541'), '10.0.0.47', false, 2);

      const snap = atlas.getSnapshot();
      expect(snap.liveCount).toBe(3);
      expect(snap.ch1Count).toBe(1);
      expect(snap.ch2Count).toBe(2);
      const atl = snap.liveCities.find((c) => c.city === 'Atlanta');
      expect(atl?.ch1Listeners).toBe(1);
      expect(atl?.ch2Listeners).toBe(1);
      const zur = snap.liveCities.find((c) => c.city === 'Zurich');
      expect(zur?.ch2Listeners).toBe(1);
      expect(zur?.ch1Listeners).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('persists extended stream TTL (25m) from Edge audio mirror across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-geo-ttl-'));
    try {
      const atlas1 = new ListenerGeoAtlas(dir);
      await atlas1.load();
      atlas1.recordVisit(
        makeCfReq('http://10.0.0.46:7700/internal/edge-geo?ch=2', '198.51.100.88', 'VLC/3.0.21', 'Austin', 'TX', '30.267', '-97.743'),
        '10.0.0.47',
        false,
        2,
        25 * 60_000,
      );
      await atlas1.flushNow();

      const atlas2 = new ListenerGeoAtlas(dir);
      await atlas2.load();
      const snap = atlas2.getSnapshot();
      expect(snap.liveCount).toBe(1);
      expect(snap.ch2Count).toBe(1);
      expect(snap.liveCities[0]!.label).toBe('Austin, TX');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('maps public Cloudflare curl/terminal audio listeners to real cities while still blocking LAN relays and web scrapers', () => {
    // Public listener streaming /omarchy.mp3 via curl | mpv through Cloudflare -> allowed!
    expect(
      isInternalNonListener(
        makeCfReq('http://10.0.0.46:7700/internal/edge-geo?ch=2', '198.51.100.42', 'curl/8.14.1', 'Denver', 'CO', '39.739', '-104.990'),
        '10.0.0.47',
      ),
    ).toBe(false);
    // Public curl scraping homepage -> blocked
    expect(
      isInternalNonListener(
        makeCfReq('https://radio.nixfred.com/', '198.51.100.42', 'curl/8.14.1', 'Denver', 'CO', '39.739', '-104.990'),
        '10.0.0.47',
      ),
    ).toBe(true);
    // Internal LAN YouTube FFmpeg relay -> blocked
    expect(
      isInternalNonListener(
        new Request('http://10.0.0.46:7700/stream.mp3', { headers: { 'user-agent': 'Lavf/61.7.103' } }),
        '10.0.0.128',
      ),
    ).toBe(true);
  });
});
