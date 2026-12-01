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
  liveCities: Array<{
    key: string;
    label: string;
    city: string;
    region: string;
    country: string;
    lat: number;
    lon: number;
    listeners: number;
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
  }>;
  stats: {
    uniqueCities: number;
    uniqueCountries: number;
    totalSessions: number;
  };
}

const ACTIVE_TTL_MS = 90_000;
const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000; // Real visit = new visitor OR returning after >= 30 min idle
const IP_CACHE_TTL_MS = 6 * 3600_000;
const IP_FAIL_TTL_MS = 10 * 60_000;

function isPrivateOrLocalIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^::ffff:/, '').trim();
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  return false;
}

function isInternalNonListener(req: Request, rawPeerIp: string): boolean {
  const ip = rawPeerIp.replace(/^::ffff:/, '').trim();
  const cfIp = (req.headers.get('cf-connecting-ip') || '').trim();
  const ua = (req.headers.get('user-agent') || '').trim();
  const referer = (req.headers.get('referer') || '').trim();
  const url = new URL(req.url);

  // Skip internal loopback probes, producer checks, curl, FFmpeg YouTube relay, and headless ?tv=1 capture
  if (!cfIp && (ip === '127.0.0.1' || ip === '::1')) return true;
  if (/\b(?:curl|wget|lavf|ffmpeg|bun\/|nix-fm-|python-urllib|go-http-client|uptimerobot|pingdom)\b/i.test(ua)) return true;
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
  private saltDate = new Date().toISOString().slice(0, 10);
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
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.saltDate) {
      this.saltDate = today;
      this.ephemeralSalt = randomBytes(16).toString('hex');
      this.lastActivity.clear();
    }
    return this.ephemeralSalt;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
      const today = new Date().toISOString().slice(0, 10);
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

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(async () => {
      this.saveTimer = null;
      const nowMs = Date.now();
      const recentVisitors: Record<string, number> = {};
      for (const [vid, ts] of this.lastActivity.entries()) {
        if (nowMs - ts < SESSION_IDLE_TIMEOUT_MS) {
          recentVisitors[vid] = ts;
        } else {
          this.lastActivity.delete(vid);
        }
      }
      const list = Array.from(this.cities.values())
        .sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime())
        .slice(0, 250);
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
    }, 3000);
  }

  private applyResolvedVisit(visitorId: string, geo: ResolvedGeo): void {
    const city = geo.city.trim();
    const region = geo.region.trim();
    const country = geo.country.trim().toUpperCase();
    if (!city || !Number.isFinite(geo.lat) || !Number.isFinite(geo.lon)) return;
    if (country === 'XX' || country === 'T1') return;

    const cityKey = `${city}|${region}|${country}`.toLowerCase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    this.active.set(visitorId, {
      key: cityKey,
      city,
      region,
      country,
      lat: Number(geo.lat.toFixed(3)),
      lon: Number(geo.lon.toFixed(3)),
      lastSeenMs: nowMs,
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
    // Fallback: ip-api.com (free, zero key)
    try {
      const r = await fetch(
        `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,city,region,countryCode,lat,lon`,
        {
          headers: { 'User-Agent': 'NIX-FM-Geo/2.0' },
          signal: AbortSignal.timeout(4000),
        },
      );
      if (r.ok) {
        const d = (await r.json()) as any;
        if (d?.status === 'success' && d?.city && typeof d.lat === 'number' && typeof d.lon === 'number') {
          return {
            city: String(d.city).trim(),
            region: String(d.region || '').trim(),
            country: String(d.countryCode || '').trim().toUpperCase(),
            lat: d.lat,
            lon: d.lon,
          };
        }
      }
    } catch {}
    return null;
  }

  recordVisit(req: Request, rawPeerIp: string, isVerifiedLan: boolean): void {
    if (isInternalNonListener(req, rawPeerIp)) return;

    const cfCity = (req.headers.get('cf-ipcity') || '').trim();
    const cfRegion = (req.headers.get('cf-region-code') || req.headers.get('cf-region') || '').trim();
    const cfCountry = (req.headers.get('cf-ipcountry') || '').trim().toUpperCase();
    const cfLat = parseFloat(req.headers.get('cf-iplatitude') || '');
    const cfLon = parseFloat(req.headers.get('cf-iplongitude') || '');

    const xffFirst = (req.headers.get('x-forwarded-for') || '').split(',')[0]?.trim() || '';
    const clientIp = (req.headers.get('cf-connecting-ip') || xffFirst || rawPeerIp || 'lan').replace(/^::ffff:/, '').trim();
    const ua = (req.headers.get('user-agent') || '').slice(0, 60);
    // Daily salted hash — raw IP never touches disk, and server restarts never double-count open tabs!
    const visitorId = createHash('sha256').update(`${this.getDailySalt()}|${clientIp}|${ua}`).digest('hex').slice(0, 16);

    // 1. Fast path: Cloudflare managed location headers present
    if (cfCity && Number.isFinite(cfLat) && Number.isFinite(cfLon)) {
      this.applyResolvedVisit(visitorId, { city: cfCity, region: cfRegion, country: cfCountry, lat: cfLat, lon: cfLon });
      return;
    }

    // 2. Public IP without Cloudflare city headers: resolve via RAM-only IP geo cache (ipwho.is -> ip-api.com)
    if (clientIp && !isPrivateOrLocalIp(clientIp)) {
      const nowMs = Date.now();
      const cached = this.ipGeoCache.get(clientIp);
      if (cached && cached.expiresAt > nowMs) {
        if (cached.geo) this.applyResolvedVisit(visitorId, cached.geo);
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
              this.applyResolvedVisit(visitorId, geo);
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
      this.applyResolvedVisit(visitorId, {
        city: 'Atlanta',
        region: 'GA',
        country: 'US',
        lat: 33.749,
        lon: -84.388,
      });
    }
  }

  getSnapshot(): ListenerAtlasSnapshot {
    const nowMs = Date.now();
    const liveMap = new Map<string, { city: string; region: string; country: string; lat: number; lon: number; listeners: number }>();

    for (const [vid, v] of this.active.entries()) {
      if (nowMs - v.lastSeenMs > ACTIVE_TTL_MS) {
        this.active.delete(vid);
        continue;
      }
      const cur = liveMap.get(v.key);
      if (cur) cur.listeners += 1;
      else liveMap.set(v.key, { city: v.city, region: v.region, country: v.country, lat: v.lat, lon: v.lon, listeners: 1 });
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
        const aLive = liveMap.has(a.key) ? 1 : 0;
        const bLive = liveMap.has(b.key) ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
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
      }));

    const countries = new Set<string>();
    let totalSessions = 0;
    for (const c of this.cities.values()) {
      if (c.country) countries.add(c.country);
      totalSessions += c.sessions;
    }

    return {
      liveCount: liveCities.reduce((a, b) => a + b.listeners, 0),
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
