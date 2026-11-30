// NIX/FM 2.0 Privacy-First Global Listener Geo Atlas
// Tracks live and previous listener cities purely from Cloudflare edge geo headers
// (cf-ipcity, cf-region, cf-ipcountry, cf-iplatitude, cf-iplongitude) — ZERO raw IPs ever saved on disk!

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
  }>;
  stats: {
    uniqueCities: number;
    uniqueCountries: number;
    totalSessions: number;
  };
}

const ACTIVE_TTL_MS = 90_000;
const SESSION_COOLDOWN_MS = 20 * 60_000;

function formatCityLabel(city: string, region: string, country: string): string {
  const parts = [city];
  if (region && region.toLowerCase() !== city.toLowerCase()) parts.push(region);
  if (country && country !== 'US') parts.push(country);
  else if (!region && country) parts.push(country);
  return parts.filter(Boolean).join(', ');
}

export class ListenerGeoAtlas {
  private readonly filePath: string;
  private readonly ephemeralSalt = randomBytes(16).toString('hex');
  private readonly active = new Map<string, ActiveVisitor>();
  private readonly lastSessionBump = new Map<string, number>();
  private cities = new Map<string, CityRecord>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(stateDir: string) {
    this.filePath = join(stateDir, 'listener-geo.json');
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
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
      const list = Array.from(this.cities.values())
        .sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime())
        .slice(0, 250);
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), cities: list }, null, 2));
        await rename(tmp, this.filePath);
      } catch {
        await rm(tmp, { force: true }).catch(() => {});
      }
    }, 3000);
  }

  recordVisit(req: Request, rawPeerIp: string, isVerifiedLan: boolean): void {
    const cfCity = (req.headers.get('cf-ipcity') || '').trim();
    const cfRegion = (req.headers.get('cf-region-code') || req.headers.get('cf-region') || '').trim();
    const cfCountry = (req.headers.get('cf-ipcountry') || '').trim().toUpperCase();
    const cfLat = parseFloat(req.headers.get('cf-iplatitude') || '');
    const cfLon = parseFloat(req.headers.get('cf-iplongitude') || '');

    let city = cfCity;
    let region = cfRegion;
    let country = cfCountry;
    let lat = Number.isFinite(cfLat) ? cfLat : NaN;
    let lon = Number.isFinite(cfLon) ? cfLon : NaN;

    if (!city && isVerifiedLan) {
      city = 'Atlanta';
      region = 'GA';
      country = 'US';
      lat = 33.749;
      lon = -84.388;
    }

    if (!city || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (country === 'XX' || country === 'T1') return;

    const ipKey = req.headers.get('cf-connecting-ip') || rawPeerIp || 'lan';
    const ua = (req.headers.get('user-agent') || '').slice(0, 60);
    // Ephemeral salted hash strictly in memory — raw IP never touches disk!
    const visitorId = createHash('sha256').update(`${this.ephemeralSalt}|${ipKey}|${ua}`).digest('hex').slice(0, 16);
    const cityKey = `${city}|${region}|${country}`.toLowerCase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    this.active.set(visitorId, {
      key: cityKey,
      city,
      region,
      country,
      lat: Number(lat.toFixed(3)),
      lon: Number(lon.toFixed(3)),
      lastSeenMs: nowMs,
    });

    const lastBump = this.lastSessionBump.get(`${visitorId}|${cityKey}`) || 0;
    const isNewSession = nowMs - lastBump > SESSION_COOLDOWN_MS;
    if (isNewSession) {
      this.lastSessionBump.set(`${visitorId}|${cityKey}`, nowMs);
    }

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
        lat: Number(lat.toFixed(3)),
        lon: Number(lon.toFixed(3)),
        sessions: 1,
        firstSeen: nowIso,
        lastSeen: nowIso,
      });
    }
    this.scheduleSave();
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
      .sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime())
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
