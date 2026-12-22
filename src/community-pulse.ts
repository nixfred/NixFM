// Live Omarchy & Builder Community Pulse ("Who Shipped Today") for NIX/FM.
// Fetches fresh public GitHub activity across the Omarchy ecosystem (community plugins, tools,
// basecamp/omarchy releases, and nixfred pushes), caches for 45 minutes, deduplicates aired
// spotlights across restarts, and produces 100% grounded TopicBriefs so community builders
// hear their real shipped repos shouted out on air and share the clip to X.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TopicBrief } from './sources.ts';

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const PULSE_AIRED_FILE = join(STATE_DIR, 'community-pulse-aired.json');
const CACHE_TTL_MS = 45 * 60_000;
const FETCH_TIMEOUT_MS = 6000;

interface PulseRepo {
  id: string;
  fullName: string;
  owner: string;
  name: string;
  description: string;
  url: string;
  stars: number;
  language: string;
  pushedAt: string;
  topics: string[];
  kindLabel: string;
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export class CommunityPulseHarvester {
  private cache: PulseRepo[] = [];
  private lastFetchAt = 0;
  private aired: Record<string, number> = {};
  private loaded = false;

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(PULSE_AIRED_FILE, 'utf8')) as Record<string, number>;
      if (parsed && typeof parsed === 'object') this.aired = parsed;
    } catch {
      this.aired = {};
    }
  }

  private async saveAired(): Promise<void> {
    const now = Date.now();
    // 48-hour dedupe window per community repo
    for (const [k, ts] of Object.entries(this.aired)) {
      if (now - ts > 48 * 3600_000) delete this.aired[k];
    }
    await writeFileAtomic(PULSE_AIRED_FILE, JSON.stringify(this.aired, null, 2)).catch(() => {});
  }

  private async fetchJson<T>(url: string): Promise<T | null> {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'NIX-FM-CommunityPulse/1.0 (+https://radio.nixfred.com)',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  private async refreshIfStale(studio: boolean): Promise<void> {
    if (this.cache.length > 0 && Date.now() - this.lastFetchAt < CACHE_TTL_MS) return;
    const sinceDate = new Date(Date.now() - 45 * 86400_000).toISOString().slice(0, 10);
    const [omarchySearch, omarchyReleases] = await Promise.all([
      this.fetchJson<{ items?: Array<Record<string, any>> }>(
        `https://api.github.com/search/repositories?q=omarchy+pushed:>=${sinceDate}&sort=updated&order=desc&per_page=${studio ? 100 : 14}`,
      ),
      this.fetchJson<Array<Record<string, any>>>(
        'https://api.github.com/repos/omacom/omarchy/releases?per_page=4',
      ),
    ]);

    const items: PulseRepo[] = [];
    const seen = new Set<string>();

    if (Array.isArray(omarchyReleases)) {
      for (const rel of omarchyReleases) {
        const tag = String(rel.tag_name || '').trim();
        const url = String(rel.html_url || '').trim();
        if (!tag || !url) continue;
        // Skip older 3.x tags so we never confuse listeners about 4.6rc1+ releases
        if (/^v?3\./i.test(tag)) continue;
        const bodySnippet = String(rel.body || '')
          .replace(/[#*`>\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 220);
        const key = `release:omacom/omarchy:${tag}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          id: key,
          fullName: `omacom/omarchy ${tag}`,
          owner: 'omacom',
          name: `omarchy ${tag}`,
          description: bodySnippet || `Official Omarchy Linux release ${tag} published on GitHub.`,
          url,
          stars: 0,
          language: 'Shell/Linux',
          pushedAt: String(rel.published_at || rel.created_at || ''),
          topics: ['omarchy', 'release'],
          kindLabel: 'Official Omarchy Release',
        });
      }
    }

    if (Array.isArray(omarchySearch?.items)) {
      for (const r of omarchySearch.items) {
        const fullName = String(r.full_name || '').trim();
        const desc = String(r.description || '').replace(/\s+/g, ' ').trim();
        const url = String(r.html_url || '').trim();
        if (!fullName || !url || r.fork || !desc || desc.length < 12) continue;
        if (seen.has(fullName)) continue;
        seen.add(fullName);
        items.push({
          id: `repo:${fullName.toLowerCase()}`,
          fullName,
          owner: String(r.owner?.login || fullName.split('/')[0] || 'community'),
          name: String(r.name || fullName.split('/')[1] || fullName),
          description: desc.slice(0, 240),
          url,
          stars: Number(r.stargazers_count || 0),
          language: String(r.language || 'Open Source'),
          pushedAt: String(r.pushed_at || r.updated_at || ''),
          topics: Array.isArray(r.topics) ? r.topics.slice(0, 5).map(String) : [],
          kindLabel: 'Omarchy Community Builder Repo',
        });
      }
    }

    if (items.length > 0) {
      this.cache = items;
      this.lastFetchAt = Date.now();
      console.log(`[community-pulse] refreshed ${items.length} live Omarchy community repos/releases`);
    }
  }

  async nextPulseTopic(studio = false): Promise<TopicBrief | null> {
    await this.ensureLoaded();
    await this.refreshIfStale(studio);
    if (this.cache.length === 0) return null;

    // Prefer repos not aired in the last 48h, prioritizing non-aired fresh pushes
    // Upstream owns releases in the studio. Exhaustion yields to another
    // source instead of picking another of the first six recently aired repos.
    const cutoff = Date.now() - 48 * 3600_000;
    const fresh = this.cache.filter(r => studio
      ? r.id.startsWith('repo:') && r.description.length >= 35 && (this.aired[r.id] || 0) < cutoff
      : !this.aired[r.id]);
    if (studio && !fresh.length) return null;
    const pool = fresh.length > 0 ? fresh : this.cache;
    const picked = pool[Math.floor(Math.random() * Math.min(pool.length, 6))]!;

    this.aired[picked.id] = Date.now();
    await this.saveAired();

    const pushedDate = picked.pushedAt ? picked.pushedAt.slice(0, 10) : 'recently';
    const facts = [
      `Community Spotlight ("Who Shipped Today") featuring GitHub project ${picked.fullName} built by ${picked.owner}.`,
      `Verified clickable GitHub URL: ${picked.url}`,
      `Project summary: ${picked.description}`,
      `Primary language/stack: ${picked.language}${picked.stars > 0 ? ` (${picked.stars} GitHub stars)` : ''}.`,
      `Latest GitHub activity recorded on ${pushedDate}.`,
      ...(picked.topics.length ? [`Topics tagged on the repo: ${picked.topics.join(', ')}.`] : []),
      ...(studio ? [] : ['Shout out the builder handle cleanly by name and remind them they can press the Clip button on NixFM.com to share this mention on X!']),
    ];

    return {
      id: `community-pulse-${picked.id.replace(/[^a-z0-9]+/gi, '-')}`,
      kind: 'github',
      title: studio ? `Omarchy builders / ${picked.fullName}` : `Who Shipped Today: ${picked.fullName}`,
      subtitle: `Community Pulse · ${picked.kindLabel} · github.com/${picked.owner}`,
      sourceUrl: picked.url,
      sourceLabel: `github.com/${picked.fullName}`,
      facts,
      angle: `Give ${picked.owner} a genuine, grounded builder shoutout for shipping ${picked.name}, break down what problem it solves for Omarchy/Linux folks using ONLY the verified summary above, and tell listeners (and the builder!) they can just click the graphic to open the link or press the clip button to share it on X.`,
    };
  }
}
