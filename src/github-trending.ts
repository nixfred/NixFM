// NIX/FM Daily GitHub Trending Top-3 Harvester (https://github.com/trending)
// Fetches the top 3 trending GitHub repositories of the day, enriches each with
// live README excerpts + GitHub metadata, and guarantees each daily #1/#2/#3 airs
// cleanly once per Eastern calendar day with zero repeats across restarts.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TopicBrief } from './sources.ts';

export interface TrendingRepoItem {
  rank: number;
  repo: string; // owner/name
  url: string;
  description: string;
  language: string;
  totalStars: string;
  starsToday: string;
}

interface TrendingState {
  seenKeys: Record<string, number>; // "YYYY-MM-DD:owner/repo" -> timestamp
}

const RETENTION_MS = 7 * 86_400_000;

function getEasternDayKey(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * Pure parser for https://github.com/trending HTML returning the top N repositories of the day.
 */
export function parseGithubTrendingHtml(html: string, limit = 3): TrendingRepoItem[] {
  const articles = html.match(/<article\s+class="Box-row"[^>]*>[\s\S]*?<\/article>/gi) || [];
  const out: TrendingRepoItem[] = [];
  for (const art of articles) {
    if (out.length >= limit) break;
    const repoMatch = /<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"/?#]+\/[^"/?#]+)"/i.exec(art);
    if (!repoMatch) continue;
    const repo = repoMatch[1]!.trim();
    const descMatch = /<p\s+class="col-9[^>]*>([\s\S]*?)<\/p>/i.exec(art);
    const description = descMatch
      ? decodeHtmlEntities(descMatch[1]!.replace(/<[^>]+>/g, ' '))
          .replace(/\s+/g, ' ')
          .trim()
      : '';
    const langMatch = /itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/i.exec(art);
    const language = langMatch ? decodeHtmlEntities(langMatch[1]!.replace(/<[^>]+>/g, '')).trim() : '';
    const todayMatch = /([\d,]+)\s+stars\s+today/i.exec(art);
    const starsToday = todayMatch ? todayMatch[1]!.trim() : '';
    const totalMatch = /href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?([\d,]+)\s*<\/a>/i.exec(art);
    const totalStars = totalMatch ? totalMatch[1]!.trim() : '';

    out.push({
      rank: out.length + 1,
      repo,
      url: `https://github.com/${repo}`,
      description,
      language,
      totalStars,
      starsToday,
    });
  }
  return out;
}

function cleanReadmeSnippet(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`~>|]+/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 620);
}

async function fetchReadmeFacts(repo: string): Promise<string[]> {
  const facts: string[] = [];
  try {
    const apiRes = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: { 'User-Agent': 'NIX-FM/2.0', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(5000),
    });
    if (apiRes.ok) {
      const d = (await apiRes.json()) as any;
      if (d?.stargazers_count) {
        facts.push(
          `GitHub stats: ${Number(d.stargazers_count).toLocaleString('en-US')} total stars, ${Number(d.forks_count || 0).toLocaleString('en-US')} forks${d.license?.spdx_id ? `, licensed under ${d.license.spdx_id}` : ''}.`,
        );
      }
      if (Array.isArray(d?.topics) && d.topics.length) {
        facts.push(`Repository topics: ${d.topics.slice(0, 6).join(', ')}.`);
      }
    }
  } catch {}
  for (const branch of ['main', 'master']) {
    try {
      const r = await fetch(`https://raw.githubusercontent.com/${repo}/${branch}/README.md`, {
        headers: { 'User-Agent': 'NIX-FM/2.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        const text = await r.text();
        const snippet = cleanReadmeSnippet(text);
        if (snippet.length > 60) {
          facts.push(`From the repo README: ${snippet}`);
          break;
        }
      }
    } catch {}
  }
  return facts;
}

export class GithubTrendingHarvester {
  private readonly statePath: string;
  private state: TrendingState = { seenKeys: {} };
  private loaded = false;
  private cache: { day: string; fetchedAt: number; items: TrendingRepoItem[] } | null = null;

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'github-trending-seen.json');
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<TrendingState>;
      if (raw?.seenKeys && typeof raw.seenKeys === 'object') {
        this.state.seenKeys = { ...raw.seenKeys };
      }
    } catch {}
  }

  private async save(): Promise<void> {
    const now = Date.now();
    for (const [k, ts] of Object.entries(this.state.seenKeys)) {
      if (now - ts > RETENTION_MS) delete this.state.seenKeys[k];
    }
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(this.state, null, 2));
      await rename(tmp, this.statePath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  async fetchTop3(now = new Date()): Promise<TrendingRepoItem[]> {
    const day = getEasternDayKey(now);
    if (this.cache && this.cache.day === day && Date.now() - this.cache.fetchedAt < 3 * 3600_000) {
      return this.cache.items;
    }
    try {
      const res = await fetch('https://github.com/trending?since=daily', {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) NIX-FM/2.0' },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) return this.cache?.items || [];
      const html = await res.text();
      const items = parseGithubTrendingHtml(html, 3);
      if (items.length > 0) {
        this.cache = { day, fetchedAt: Date.now(), items };
        console.log(
          `[github-trending] synced Top ${items.length} of ${day}: ${items.map((x) => `#${x.rank} ${x.repo} (+${x.starsToday || '?'})`).join(' | ')}`,
        );
      }
      return items;
    } catch {
      return this.cache?.items || [];
    }
  }

  async nextTrendingTopic(now = new Date()): Promise<TopicBrief | null> {
    await this.ensureLoaded();
    const day = getEasternDayKey(now);
    const items = await this.fetchTop3(now);
    if (!items.length) return null;

    const fresh = items.find((it) => !this.state.seenKeys[`${day}:${it.repo.toLowerCase()}`]);
    if (!fresh) return null;

    this.state.seenKeys[`${day}:${fresh.repo.toLowerCase()}`] = Date.now();
    await this.save();

    const extraFacts = await fetchReadmeFacts(fresh.repo);
    const facts = [
      `Ranked #${fresh.rank} trending repository of the day on github.com/trending (${day}): ${fresh.repo} (${fresh.url}).`,
      fresh.description ? `Description: ${fresh.description}` : `Public repository at ${fresh.url}.`,
      [
        fresh.language ? `Primary language: ${fresh.language}` : '',
        fresh.starsToday ? `Momentum: +${fresh.starsToday} stars today` : '',
        fresh.totalStars ? `${fresh.totalStars} total stars` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      ...extraFacts,
    ].filter(Boolean);

    return {
      id: `gh-trending:${day}:${fresh.repo.toLowerCase()}`,
      kind: 'news',
      title: `GitHub Trending #${fresh.rank} Today: ${fresh.repo}`,
      subtitle: `${fresh.language || 'Open Source'}${fresh.starsToday ? ` · +${fresh.starsToday} stars today` : ''} · github.com/trending`,
      sourceUrl: fresh.url,
      sourceLabel: `GitHub Trending #${fresh.rank}`,
      facts,
      angle: `Break down why ${fresh.repo} is #${fresh.rank} on GitHub Trending today — what real problem it solves, what the README shows under the hood, whether the star surge is hype or genuinely useful to builders, and remind listeners to just click the graphic to open the link and inspect the repo!`,
    };
  }
}
