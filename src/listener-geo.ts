// NIX/FM 2.0 Privacy-First Global Listener Geo Atlas
// Tracks live and previous listener cities from Cloudflare edge geo headers
// (cf-ipcity, cf-region, cf-ipcountry, cf-iplatitude, cf-iplongitude) WITH automatic
// RAM-only public IP geolocation fallback (ipwho.is -> ip-api.com) when Cloudflare
// free-tier headers only include cf-connecting-ip — ZERO raw IPs ever saved on disk!

import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface CityRecord {
  key: string;
  city: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
  sessions: number;
  firstSeen: string;
  lastSeen: string;
}

interface ActiveVisitor {
  key: string;
  city: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
  lastSeenMs: number;
  channel: 1 | 2;
  ttlMs?: number;
}

interface ResolvedGeo {
  city: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
}

export interface ListenerAtlasSnapshot {
  liveCount: number;
  ch1Count: number;
  ch2Count: number;
  liveCities: Array<{
    key: string;
    label: string;
    city: string;
    region: string;
    country: string;
    lat: number;
    lon: number;
    listeners: number;
    ch1Listeners: number;
    ch2Listeners: number;
  }>;
  recentCities: Array<{
    key: string;
    label: string;
    city: string;
    region: string;
    country: string;
    lat: number;
    lon: number;
    sessions: number;
    lastSeen: string;
    isLive: boolean;
    liveListeners: number;
    ch1Listeners: number;
    ch2Listeners: number;
  }>;
  stats: {
    uniqueCities: number;
    uniqueCountries: number;
    totalSessions: number;
  };
}

const ACTIVE_TTL_MS = 150_000; // 2.5 min so cold Studio VM reboots (~45-60s) preserve active city check-ins cleanly
const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000; // Real visit = new visitor OR returning after >= 30 min idle
const IP_CACHE_TTL_MS = 6 * 3600_000;
const IP_FAIL_TTL_MS = 10 * 60_000;
const TUNNEL_CONNECTOR_IPS = new Set(
  (process.env.NIXFM_TUNNEL_IPS || '10.0.0.203,10.0.0.47')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

function getEasternDateKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function cleanGeoText(raw: string, maxLen = 48): string {
  return raw.replace(/[^a-zA-Z0-9 ,.'-]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function isPrivateOrLocalIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^::ffff:/, '').trim();
  if (!ip) return true;
  if (ip === '::1' || ip === '::' || ip === '0.0.0.0' || ip === 'localhost' || ip.startsWith('127.')) return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  return false;
}

export function isInternalNonListener(req: Request, rawPeerIp: string): boolean {
  const ip = rawPeerIp.replace(/^::ffff:/, '').trim();
  const trustedEdge = TUNNEL_CONNECTOR_IPS.has(ip);
  const cfIp = trustedEdge ? (req.headers.get('cf-connecting-ip') || '').trim() : '';
  const ua = (req.headers.get('user-agent') || '').trim();
  const referer = (req.headers.get('referer') || '').trim();
  const url = new URL(req.url);

  // Skip internal loopback probes, producer checks, internal LAN FFmpeg/curl probes, headless ?tv=1 capture, and crawlers/link-unfurlers.
  // Allow real external listeners streaming audio via terminal/media players (curl, mpv, vlc, ffmpeg) when routed through Cloudflare!
  if (!cfIp && (ip.startsWith('127.') || ip === '::1')) return true;
  if (
    /\b(?:bun\/|nix-fm-|python-urllib|python-requests|go-http-client|okhttp|uptimerobot|pingdom|headlesschrome|lighthouse|twitterbot|facebookexternalhit|meta-externalagent|discordbot|slackbot|whatsapp|telegrambot|applebot|googlebot|bingbot|bingpreview|duckduckbot|yandex|bytespider|gptbot|claudebot|anthropic|oai-searchbot|perplexitybot|semrush|ahrefs|mj12bot|dotbot|petalbot|slurp|spider|crawler|unfurl)\b/i.test(
      ua,
    )
  ) {
    return true;
  }
  const isAudioStreamReq =
    url.pathname === '/stream.mp3' ||
    url.pathname === '/omarchy.mp3' ||
    url.pathname === '/internal/edge-geo';
  if (/\b(?:curl|wget|lavf|ffmpeg)\b/i.test(ua)) {
    // Block internal LAN relays (e.g. YouTube FFmpeg on 10.0.0.128) and non-audio scrapers,
    // but count real public Cloudflare listeners streaming audio from terminal players!
    if (!cfIp || !isAudioStreamReq) return true;
  }
  if (!cfIp && (url.searchParams.get('tv') === '1' || /[?&]tv=1\b/.test(referer))) return true;
  return false;
}

function formatCityLabel(city: string, region: string, country: string): string {
  const parts = [city];
  if (region && region.toLowerCase() !== city.toLowerCase()) parts.push(region);
  if (country && country !== 'US') parts.push(country);
  else if (!region && country) parts.push(country);
  return parts.filter(Boolean).join(', ');
}

export class ListenerGeoAtlas {
  private readonly filePath: string;
  private saltDate = getEasternDateKey();
  private ephemeralSalt = randomBytes(16).toString('hex');
  private readonly active = new Map<string, ActiveVisitor>();
  // Tracks last seen timestamp per salted visitorId (30-min idle gap = new visit; continuous open tab = 1 visit!)
  private readonly lastActivity = new Map<string, number>();
  private readonly ipGeoCache = new Map<string, { geo: ResolvedGeo | null; expiresAt: number }>();
  private readonly inFlightLookups = new Set<string>();
  private cities = new Map<string, CityRecord>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(stateDir: string) {
    this.filePath = join(stateDir, 'listener-geo.json');
  }

  private getDailySalt(): string {
    const today = getEasternDateKey();
    if (today !== this.saltDate) {
      this.saltDate = today;
      // Rotate salt ONLY when no active session is open across midnight; prune expired >30m entries
      // instead of clearing active sessions so an overnight open tab never mints a fake second visit.
      const nowMs = Date.now();
      for (const [vid, ts] of this.lastActivity.entries()) {
        if (nowMs - ts >= SESSION_IDLE_TIMEOUT_MS) this.lastActivity.delete(vid);
      }
      if (this.lastActivity.size === 0) {
        this.ephemeralSalt = randomBytes(16).toString('hex');
      }
    }
    return this.ephemeralSalt;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
      const today = getEasternDateKey();
      if (raw?.saltDate === today && typeof raw?.salt === 'string' && raw.salt.length >= 16) {
        this.saltDate = raw.saltDate;
        this.ephemeralSalt = raw.salt;
      }
      if (raw?.recentVisitors && typeof raw.recentVisitors === 'object') {
        const nowMs = Date.now();
        for (const [vid, ts] of Object.entries(raw.recentVisitors)) {
          const n = Number(ts);
          if (Number.isFinite(n) && nowMs - n < SESSION_IDLE_TIMEOUT_MS) {
            this.lastActivity.set(vid, n);
          }
        }
      }
      if (raw?.activeVisitors && typeof raw.activeVisitors === 'object') {
        const nowMs = Date.now();
        for (const [vid, v] of Object.entries(raw.activeVisitors)) {
          const rec = v as Partial<ActiveVisitor>;
          const recTtl = typeof rec?.ttlMs === 'number' && rec.ttlMs > 0 ? rec.ttlMs : ACTIVE_TTL_MS;
          if (
            rec?.key &&
            rec?.city &&
            typeof rec.lat === 'number' &&
            typeof rec.lon === 'number' &&
            typeof rec.lastSeenMs === 'number' &&
            nowMs - rec.lastSeenMs < recTtl
          ) {
            this.active.set(vid, {
              key: String(rec.key),
              city: String(rec.city),
              region: String(rec.region || ''),
              country: String(rec.country || ''),
              lat: rec.lat,
              lon: rec.lon,
              lastSeenMs: rec.lastSeenMs,
              channel: rec.channel === 2 ? 2 : 1,
              ...(typeof rec.ttlMs === 'number' && rec.ttlMs > 0 ? { ttlMs: rec.ttlMs } : {}),
            });
          }
        }
      }
      if (Array.isArray(raw?.cities)) {
        for (const c of raw.cities) {
          if (c?.key && typeof c.lat === 'number' && typeof c.lon === 'number') {
            this.cities.set(String(c.key), c as CityRecord);
          }
        }
      }
    } catch {}
    // Ensure Studio HQ (Atlanta, GA) is always seeded as home base
    if (this.cities.size === 0) {
      const nowIso = new Date().toISOString();
      this.cities.set('atlanta|ga|us', {
        key: 'atlanta|ga|us',
        city: 'Atlanta',
        region: 'GA',
        country: 'US',
        lat: 33.749,
        lon: -84.388,
        sessions: 1,
        firstSeen: nowIso,
        lastSeen: nowIso,
      });
    }
  }

  async flushNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const nowMs = Date.now();
    const recentVisitors: Record<string, number> = {};
    for (const [vid, ts] of this.lastActivity.entries()) {
      if (nowMs - ts < SESSION_IDLE_TIMEOUT_MS) {
        recentVisitors[vid] = ts;
      } else {
        this.lastActivity.delete(vid);
      }
    }
    const activeVisitors: Record<string, ActiveVisitor> = {};
    for (const [vid, v] of this.active.entries()) {
      const ttl = v.ttlMs && v.ttlMs > 0 ? v.ttlMs : ACTIVE_TTL_MS;
      if (nowMs - v.lastSeenMs <= ttl) {
        activeVisitors[vid] = v;
      } else {
        this.active.delete(vid);
      }
    }
    const list = Array.from(this.cities.values())
      .sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime())
      .slice(0, 250);
    // Keep RAM map bounded to the same 250-city cap saved to disk
    if (this.cities.size > 250) {
      this.cities = new Map(list.map((c) => [c.key, c]));
    }
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    try {
      await writeFile(
        tmp,
        JSON.stringify(
          {
            updatedAt: new Date().toISOString(),
            saltDate: this.saltDate,
            salt: this.ephemeralSalt,
            recentVisitors,
            activeVisitors,
            cities: list,
          },
          null,
          2,
        ),
      );
      await rename(tmp, this.filePath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flushNow();
    }, 3000);
  }

  private applyResolvedVisit(visitorId: string, geo: ResolvedGeo, channel: 1 | 2 = 1, ttlMs?: number): void {
    const city = geo.city.trim();
    const region = geo.region.trim();
    const country = geo.country.trim().toUpperCase();
    if (!city || !Number.isFinite(geo.lat) || !Number.isFinite(geo.lon)) return;
    if (country === 'XX' || country === 'T1') return;

    const cityKey = `${city}|${region}|${country}`.toLowerCase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const prevActive = this.active.get(visitorId);
    const effectiveTtlMs =
      ttlMs && ttlMs > 0
        ? ttlMs
        : prevActive && prevActive.channel === channel && prevActive.ttlMs && prevActive.ttlMs > ACTIVE_TTL_MS
          ? prevActive.ttlMs
          : undefined;

    this.active.set(visitorId, {
      key: cityKey,
      city,
      region,
      country,
      lat: Number(geo.lat.toFixed(3)),
      lon: Number(geo.lon.toFixed(3)),
      lastSeenMs: nowMs,
      channel,
      ...(effectiveTtlMs ? { ttlMs: effectiveTtlMs } : {}),
    });

    // Industry-standard session rule: ONLY count a new visit if this visitor has been
    // absent/idle for >= 30 minutes. A continuously open browser tab counts as ONE visit!
    const prevActivity = this.lastActivity.get(visitorId) || 0;
    const isNewSession = prevActivity === 0 || nowMs - prevActivity >= SESSION_IDLE_TIMEOUT_MS;
    this.lastActivity.set(visitorId, nowMs);

    const existing = this.cities.get(cityKey);
    if (existing) {
      existing.lastSeen = nowIso;
      if (isNewSession) existing.sessions += 1;
    } else {
      this.cities.set(cityKey, {
        key: cityKey,
        city,
        region,
        country,
        lat: Number(geo.lat.toFixed(3)),
        lon: Number(geo.lon.toFixed(3)),
        sessions: 1,
        firstSeen: nowIso,
        lastSeen: nowIso,
      });
    }
    this.scheduleSave();
  }

  private async lookupPublicIpGeo(ip: string): Promise<ResolvedGeo | null> {
    // Primary: ipwho.is (HTTPS, free, zero key)
    try {
      const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
        headers: { 'User-Agent': 'NIX-FM-Geo/2.0' },
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        const d = (await r.json()) as any;
        if (d?.success && d?.city && typeof d.latitude === 'number' && typeof d.longitude === 'number') {
          return {
            city: String(d.city).trim(),
            region: String(d.region_code || d.region || '').trim(),
            country: String(d.country_code || '').trim().toUpperCase(),
            lat: d.latitude,
            lon: d.longitude,
          };
        }
      }
    } catch {}
    // Fallback: ipapi.co (HTTPS, free, zero key)
    try {
      const r = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
        headers: { 'User-Agent': 'NIX-FM-Geo/2.0' },
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        const d = (await r.json()) as any;
        if (!d?.error && d?.city && typeof d.latitude === 'number' && typeof d.longitude === 'number') {
          return {
            city: cleanGeoText(String(d.city)),
            region: cleanGeoText(String(d.region_code || d.region || ''), 24),
            country: cleanGeoText(String(d.country_code || ''), 4).toUpperCase(),
            lat: d.latitude,
            lon: d.longitude,
          };
        }
      }
    } catch {}
    return null;
  }

  recordVisit(req: Request, rawPeerIp: string, isVerifiedLan: boolean, channel: 1 | 2 = 1, ttlMs?: number): void {
    if (isInternalNonListener(req, rawPeerIp)) return;

    const peer = rawPeerIp.replace(/^::ffff:/, '').trim();
    const trustedEdge = TUNNEL_CONNECTOR_IPS.has(peer);
    const cfCity = trustedEdge ? cleanGeoText(req.headers.get('cf-ipcity') || '') : '';
    const cfRegion = trustedEdge ? cleanGeoText(req.headers.get('cf-region-code') || req.headers.get('cf-region') || '', 24) : '';
    const cfCountry = trustedEdge ? cleanGeoText(req.headers.get('cf-ipcountry') || '', 4).toUpperCase() : '';
    const cfLat = trustedEdge ? parseFloat(req.headers.get('cf-iplatitude') || '') : NaN;
    const cfLon = trustedEdge ? parseFloat(req.headers.get('cf-iplongitude') || '') : NaN;

    const xffFirst = trustedEdge ? (req.headers.get('x-forwarded-for') || '').split(',')[0]?.trim() || '' : '';
    const clientIp = (trustedEdge ? (req.headers.get('cf-connecting-ip') || xffFirst || peer) : (peer || 'lan')).replace(/^::ffff:/, '').trim();
    // Daily salted IP hash — raw IP never touches disk, server restarts never double-count open tabs,
    // and Safari/iOS/mobile <audio> media UAs (e.g. AppleCoreMedia) stay unified with the same listener's browser tab!
    const visitorId = createHash('sha256').update(`${this.getDailySalt()}|${clientIp}`).digest('hex').slice(0, 16);

    // 1. Fast path: Cloudflare managed location headers present
    if (cfCity && Number.isFinite(cfLat) && Number.isFinite(cfLon)) {
      this.applyResolvedVisit(visitorId, { city: cfCity, region: cfRegion, country: cfCountry, lat: cfLat, lon: cfLon }, channel, ttlMs);
      return;
    }

    // 2. Public IP without Cloudflare city headers: resolve via RAM-only IP geo cache (ipwho.is -> ip-api.com)
    if (clientIp && !isPrivateOrLocalIp(clientIp)) {
      const nowMs = Date.now();
      const cached = this.ipGeoCache.get(clientIp);
      if (cached && cached.expiresAt > nowMs) {
        if (cached.geo) this.applyResolvedVisit(visitorId, cached.geo, channel, ttlMs);
        return;
      }
      if (!this.inFlightLookups.has(clientIp)) {
        this.inFlightLookups.add(clientIp);
        if (this.ipGeoCache.size > 2000) {
          const oldest = this.ipGeoCache.keys().next().value;
          if (oldest) this.ipGeoCache.delete(oldest);
        }
        void this.lookupPublicIpGeo(clientIp)
          .then((geo) => {
            this.ipGeoCache.set(clientIp, {
              geo,
              expiresAt: Date.now() + (geo ? IP_CACHE_TTL_MS : IP_FAIL_TTL_MS),
            });
            if (geo) {
              this.applyResolvedVisit(visitorId, geo, channel, ttlMs);
            }
          })
          .finally(() => {
            this.inFlightLookups.delete(clientIp);
          });
      }
      return;
    }

    // 3. Direct LAN / Tailnet verified Fred browser -> Atlanta Studio HQ
    if (isVerifiedLan) {
      this.applyResolvedVisit(
        visitorId,
        {
          city: 'Atlanta',
          region: 'GA',
          country: 'US',
          lat: 33.749,
          lon: -84.388,
        },
        channel,
        ttlMs,
      );
    }
  }

  getSnapshot(): ListenerAtlasSnapshot {
    const nowMs = Date.now();
    const liveMap = new Map<
      string,
      { city: string; region: string; country: string; lat: number; lon: number; listeners: number; ch1Listeners: number; ch2Listeners: number }
    >();

    let ch1Count = 0;
    let ch2Count = 0;
    for (const [vid, v] of this.active.entries()) {
      const ttl = v.ttlMs && v.ttlMs > 0 ? v.ttlMs : ACTIVE_TTL_MS;
      if (nowMs - v.lastSeenMs > ttl) {
        this.active.delete(vid);
        continue;
      }
      const isCh2 = v.channel === 2;
      if (isCh2) ch2Count += 1;
      else ch1Count += 1;
      const cur = liveMap.get(v.key);
      if (cur) {
        cur.listeners += 1;
        if (isCh2) cur.ch2Listeners += 1;
        else cur.ch1Listeners += 1;
      } else {
        liveMap.set(v.key, {
          city: v.city,
          region: v.region,
          country: v.country,
          lat: v.lat,
          lon: v.lon,
          listeners: 1,
          ch1Listeners: isCh2 ? 0 : 1,
          ch2Listeners: isCh2 ? 1 : 0,
        });
      }
    }

    const liveCities = Array.from(liveMap.entries())
      .map(([key, v]) => ({
        key,
        label: formatCityLabel(v.city, v.region, v.country),
        ...v,
      }))
      .sort((a, b) => b.listeners - a.listeners);

    const recentCities = Array.from(this.cities.values())
      .sort((a, b) => {
        const aLiveCount = liveMap.get(a.key)?.listeners || 0;
        const bLiveCount = liveMap.get(b.key)?.listeners || 0;
        if (aLiveCount !== bLiveCount) return bLiveCount - aLiveCount;
        return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
      })
      .slice(0, 60)
      .map((c) => ({
        key: c.key,
        label: formatCityLabel(c.city, c.region, c.country),
        city: c.city,
        region: c.region,
        country: c.country,
        lat: c.lat,
        lon: c.lon,
        sessions: c.sessions,
        lastSeen: c.lastSeen,
        isLive: liveMap.has(c.key),
        liveListeners: liveMap.get(c.key)?.listeners || 0,
        ch1Listeners: liveMap.get(c.key)?.ch1Listeners || 0,
        ch2Listeners: liveMap.get(c.key)?.ch2Listeners || 0,
      }));

    const countries = new Set<string>();
    let totalSessions = 0;
    for (const c of this.cities.values()) {
      if (c.country) countries.add(c.country);
      totalSessions += c.sessions;
    }

    return {
      liveCount: liveCities.reduce((a, b) => a + b.listeners, 0),
      ch1Count,
      ch2Count,
      liveCities,
      recentCities,
      stats: {
        uniqueCities: this.cities.size,
        uniqueCountries: countries.size,
        totalSessions,
      },
    };
  }
}
