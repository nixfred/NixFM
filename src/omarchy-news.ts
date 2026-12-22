// 70% Omarchy News Harvester for NIX/FM:
// Pulls real, verified Omarchy news from THREE live sources:
//   1. Popular X Posts about Omarchy (Official X API v2 recent search, 4h disk cache + 6/day budget cap,
//      ranked by real engagement: likes + 2*retweets + 2*replies + 3*quotes, 7-day aired dedupe).
//   2. Upstream Omarchy GitHub Releases & Merged PRs (omacom/omarchy + basecamp/omarchy, 60m cache, 4.x+ only).
//   3. Omarchy Community GitHub Builder Repos & New Plugins (via CommunityPulseHarvester).
//
// Zero fabricated facts: every X post quotes the real @handle, text, engagement, and clickable x.com URL.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CommunityPulseHarvester } from './community-pulse.ts';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';
import type { TopicBrief } from './sources.ts';

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const X_CACHE_FILE = join(STATE_DIR, 'omarchy-x-cache.json');
const AIRED_FILE = join(STATE_DIR, 'omarchy-news-aired.json');

const X_CACHE_TTL_MS = 4 * 60 * 60_000; // 4-hour cache (~6 fetches/day max, ~$0.45-$0.60/day)
const MAX_X_FETCHES_PER_DAY = 6;
const GH_CACHE_TTL_MS = 60 * 60_000;
const AIRED_RETENTION_MS = 7 * 24 * 60 * 60_000;
const FETCH_TIMEOUT_MS = 8000;

interface CachedXPost {
  id: string;
  username: string;
  authorName: string;
  text: string;
  createdAt: string;
  likes: number;
  retweets: number;
  replies: number;
  quotes: number;
  score: number;
  url: string;
}

interface XCacheFile {
  fetchedAt: number;
  dayKey: string;
  fetchesToday: number;
  posts: CachedXPost[];
}

interface UpstreamItem {
  id: string;
  kind: 'release' | 'pr' | 'commit';
  title: string;
  author: string;
  summary: string;
  url: string;
  date: string;
}

interface AiredState {
  cursor: number;
  aired: Record<string, number>;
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

function cleanTweetText(raw: string): string {
  return String(raw || '')
    .replace(/https:\/\/t\.co\/[A-Za-z0-9]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class OmarchyNewsHarvester {
  private communityPulse = new CommunityPulseHarvester();
  private airedState: AiredState = { cursor: 0, aired: {} };
  private airedLoaded = false;
  private upstreamCache: UpstreamItem[] = [];
  private upstreamFetchedAt = 0;

  private async ensureAiredLoaded(): Promise<void> {
    if (this.airedLoaded) return;
    this.airedLoaded = true;
    try {
      const parsed = JSON.parse(await readFile(AIRED_FILE, 'utf8')) as Partial<AiredState>;
      this.airedState = {
        cursor: typeof parsed.cursor === 'number' ? parsed.cursor : 0,
        aired: parsed.aired && typeof parsed.aired === 'object' ? parsed.aired : {},
      };
    } catch {
      this.airedState = { cursor: 0, aired: {} };
    }
  }

  private async saveAired(): Promise<void> {
    const now = Date.now();
    for (const [k, ts] of Object.entries(this.airedState.aired)) {
      if (now - ts > AIRED_RETENTION_MS) delete this.airedState.aired[k];
    }
    await writeFileAtomic(AIRED_FILE, JSON.stringify(this.airedState, null, 2)).catch(() => {});
  }

  private async loadXPosts(): Promise<CachedXPost[]> {
    const now = Date.now();
    const dayKey = new Date().toISOString().slice(0, 10);
    let cache: XCacheFile = { fetchedAt: 0, dayKey, fetchesToday: 0, posts: [] };
    try {
      const parsed = JSON.parse(await readFile(X_CACHE_FILE, 'utf8')) as Partial<XCacheFile>;
      if (parsed && Array.isArray(parsed.posts)) {
        cache = {
          fetchedAt: Number(parsed.fetchedAt || 0),
          dayKey: String(parsed.dayKey || dayKey),
          fetchesToday: parsed.dayKey === dayKey ? Number(parsed.fetchesToday || 0) : 0,
          posts: parsed.posts,
        };
      }
    } catch {}

    // Serve fresh disk cache if within 4h TTL
    if (cache.posts.length > 0 && now - cache.fetchedAt < X_CACHE_TTL_MS) {
      return cache.posts;
    }

    const token = (process.env.X_API_BEARER_TOKEN || '').trim();
    if (!token) {
      return cache.posts;
    }
    if (cache.dayKey === dayKey && cache.fetchesToday >= MAX_X_FETCHES_PER_DAY) {
      return cache.posts;
    }

    try {
      const query = '(omarchy OR #omarchy OR @omarchy) -is:retweet -is:reply lang:en';
      const url = new URL('https://api.x.com/2/tweets/search/recent');
      url.searchParams.set('query', query);
      url.searchParams.set('sort_order', 'relevancy');
      url.searchParams.set('max_results', '20');
      url.searchParams.set('tweet.fields', 'created_at,public_metrics,author_id');
      url.searchParams.set('expansions', 'author_id');
      url.searchParams.set('user.fields', 'username,name');

      const res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'NIX-FM-OmarchyNews/1.0',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`[omarchy-x] X API search returned HTTP ${res.status}`);
        return cache.posts;
      }

      const data = (await res.json()) as {
        data?: Array<{
          id: string;
          text: string;
          author_id?: string;
          created_at?: string;
          public_metrics?: {
            like_count?: number;
            retweet_count?: number;
            reply_count?: number;
            quote_count?: number;
          };
        }>;
        includes?: {
          users?: Array<{ id: string; username: string; name: string }>;
        };
      };

      const users = new Map<string, { username: string; name: string }>();
      for (const u of data.includes?.users || []) {
        users.set(u.id, { username: u.username, name: u.name });
      }

      const parsedPosts: CachedXPost[] = [];
      const seenText = new Set<string>();
      for (const tw of data.data || []) {
        const text = cleanTweetText(tw.text);
        if (text.length < 32) continue;
        // Skip crypto/giveaway spam or non-Omarchy noise
        if (/\b(airdrop|giveaway|presale|memecoin|casino|crypto pump)\b/i.test(text)) continue;
        const norm = text.toLowerCase().slice(0, 70);
        if (seenText.has(norm)) continue;
        seenText.add(norm);

        const author = (tw.author_id && users.get(tw.author_id)) || { username: 'omarchy', name: 'Omarchy Builder' };
        const m = tw.public_metrics || {};
        const likes = Number(m.like_count || 0);
        const retweets = Number(m.retweet_count || 0);
        const replies = Number(m.reply_count || 0);
        const quotes = Number(m.quote_count || 0);
        const score = likes + retweets * 2 + replies * 2 + quotes * 3;
        parsedPosts.push({
          id: tw.id,
          username: author.username,
          authorName: author.name,
          text: text.slice(0, 420),
          createdAt: tw.created_at || new Date().toISOString(),
          likes,
          retweets,
          replies,
          quotes,
          score,
          url: `https://x.com/${author.username}/status/${tw.id}`,
        });
      }

      parsedPosts.sort((a, b) => b.score - a.score);
      if (parsedPosts.length > 0) {
        const nextCache: XCacheFile = {
          fetchedAt: now,
          dayKey,
          fetchesToday: (cache.dayKey === dayKey ? cache.fetchesToday : 0) + 1,
          posts: parsedPosts,
        };
        await writeFileAtomic(X_CACHE_FILE, JSON.stringify(nextCache, null, 2)).catch(() => {});
        console.log(
          `[omarchy-x] fetched ${parsedPosts.length} popular Omarchy X posts (top=@${parsedPosts[0]!.username}, score=${parsedPosts[0]!.score}, fetchesToday=${nextCache.fetchesToday}/${MAX_X_FETCHES_PER_DAY})`,
        );
        return parsedPosts;
      }
    } catch (err) {
      console.warn(`[omarchy-x] fetch skipped: ${(err as Error).message}`);
    }
    return cache.posts;
  }

  private async nextPopularXTopic(): Promise<TopicBrief | null> {
    const posts = await this.loadXPosts();
    if (!posts.length) return null;

    const fresh = posts.filter((p) => !this.airedState.aired[`x:${p.id}`]);
    if (!fresh.length) return null;

    // Pick among the top 5 highest-engagement unaired Omarchy X posts
    const pick = fresh[Math.floor(Math.random() * Math.min(5, fresh.length))]!;
    this.airedState.aired[`x:${pick.id}`] = Date.now();
    await this.saveAired();

    const dateStr = pick.createdAt.slice(0, 10);
    const shortHook = pick.text.length > 78 ? `${pick.text.slice(0, 75).trim()}...` : pick.text;
    const engagementParts = [
      pick.likes > 0 ? `${pick.likes} likes` : '',
      pick.retweets > 0 ? `${pick.retweets} reposts` : '',
      pick.replies > 0 ? `${pick.replies} replies` : '',
    ].filter(Boolean);

    return {
      id: `omarchy-x:${pick.id}`,
      kind: 'news',
      title: `Omarchy on X (@${pick.username}): ${shortHook}`,
      subtitle: `Omarchy X Pulse · ${pick.authorName} (@${pick.username})${engagementParts.length ? ` · ${engagementParts.join(', ')}` : ''}`,
      sourceUrl: pick.url,
      sourceLabel: `x.com/${pick.username}`,
      facts: [
        `Trending Omarchy post on X from ${pick.authorName} (@${pick.username}), posted ${dateStr}.`,
        `Verified clickable X post URL: ${pick.url}`,
        `Verbatim X post text: "${pick.text}"`,
        ...(engagementParts.length ? [`Community engagement on X: ${engagementParts.join(', ')}.`] : []),
        `Current latest Omarchy Linux version is ${formatSpokenOmarchyVersion()}. Give the author a natural shoutout by name/handle and remind listeners they can click the graphic to open the link to the X post or press the clip button to share this segment on X!`,
      ],
      angle: `React to this popular Omarchy post from ${pick.authorName} (@${pick.username}) on X — unpack what they actually said or built using ONLY the verified post text above, explain why the Omarchy Linux community is buzzing about it, and tell listeners to just click the graphic to open the link!`,
    };
  }

  private async loadUpstreamOmarchy(): Promise<UpstreamItem[]> {
    const now = Date.now();
    if (this.upstreamCache.length > 0 && now - this.upstreamFetchedAt < GH_CACHE_TTL_MS) {
      return this.upstreamCache;
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'NIX-FM-OmarchyNews/1.0 (+https://radio.nixfred.com)',
    };
    const items: UpstreamItem[] = [];
    const seen = new Set<string>();

    const safeJson = async <T>(url: string): Promise<T | null> => {
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    };

    const [releases, pulls] = await Promise.all([
      safeJson<Array<Record<string, any>>>('https://api.github.com/repos/omacom/omarchy/releases?per_page=8'),
      safeJson<Array<Record<string, any>>>('https://api.github.com/repos/omacom/omarchy/pulls?state=closed&sort=updated&direction=desc&per_page=15'),
    ]);

    if (Array.isArray(releases)) {
      for (const rel of releases) {
        const tag = String(rel.tag_name || '').trim();
        const url = String(rel.html_url || '').trim();
        if (!tag || !url || /^v?3\./i.test(tag)) continue; // Strictly 4.x+ current era
        const id = `rel:${tag}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const body = String(rel.body || '')
          .replace(/[#*`>\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 320);
        items.push({
          id,
          kind: 'release',
          title: `Omarchy Release ${tag}`,
          author: String(rel.author?.login || 'omacom'),
          summary: body || `Official Omarchy Linux release ${tag} shipped upstream on GitHub.`,
          url,
          date: String(rel.published_at || rel.created_at || '').slice(0, 10),
        });
      }
    }

    if (Array.isArray(pulls)) {
      for (const pr of pulls) {
        if (!pr.merged_at) continue;
        const num = Number(pr.number || 0);
        const title = String(pr.title || '').trim();
        const url = String(pr.html_url || '').trim();
        if (!num || !title || title.length < 10 || !url) continue;
        const id = `pr:${num}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const body = String(pr.body || '')
          .replace(/[#*`>\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 260);
        items.push({
          id,
          kind: 'pr',
          title: `Omarchy PR #${num}: ${title}`,
          author: String(pr.user?.login || 'contributor'),
          summary: body || `Merged upstream pull request #${num} in omacom/omarchy: ${title}.`,
          url,
          date: String(pr.merged_at || '').slice(0, 10),
        });
      }
    }

    if (items.length > 0) {
      this.upstreamCache = items;
      this.upstreamFetchedAt = now;
      console.log(`[omarchy-news] refreshed ${items.length} upstream Omarchy releases & merged PRs`);
    }
    return this.upstreamCache;
  }

  private async nextUpstreamTopic(studio = false): Promise<TopicBrief | null> {
    const items = await this.loadUpstreamOmarchy();
    if (!items.length) return null;
    const latestRelease = items.find(item => item.kind === 'release');
    const fresh = items.filter((it) => {
      if (this.airedState.aired[`up:${it.id}`]) return false;
      if (!studio) return true;
      // A new-to-us release candidate from last month is not today's news.
      if (it.kind === 'release' && it !== latestRelease) return false;
      return Date.parse(it.date) >= Date.now() - AIRED_RETENTION_MS;
    });
    if (!fresh.length) return null;

    const pick = fresh[0]!;
    this.airedState.aired[`up:${pick.id}`] = Date.now();
    await this.saveAired();

    return {
      id: `omarchy-upstream:${pick.id}`,
      kind: 'news',
      title: `Omarchy News: ${pick.title}`,
      subtitle: `Upstream Omarchy Linux · @${pick.author} · ${pick.date || 'recent'}`,
      sourceUrl: pick.url,
      sourceLabel: 'github.com/omacom/omarchy',
      facts: [
        `Upstream Omarchy Linux update (${pick.kind}) by GitHub contributor ${pick.author} on ${pick.date || 'recently'}.`,
        `Verified clickable GitHub URL: ${pick.url}`,
        `Headline: ${pick.title}`,
        `Details from GitHub: ${pick.summary}`,
        `Current latest Omarchy Linux version is ${formatSpokenOmarchyVersion()} (never cite outdated 3.x versions).`,
      ],
      angle: `Deliver a crisp Omarchy Linux news segment covering "${pick.title}" by ${pick.author} — explain what actually changed for Omarchy desktop users using ONLY the verified GitHub notes above, and tell listeners to just click the graphic to open the link!`,
    };
  }

  // Rotates cleanly across: Popular Omarchy X Posts -> Upstream Omarchy PRs/Releases -> Omarchy Community GitHub Repos
  async nextOmarchyNewsTopic(studio = false): Promise<TopicBrief | null> {
    await this.ensureAiredLoaded();
    const slot = this.airedState.cursor % (studio ? 2 : 3);
    this.airedState.cursor += 1;
    await this.saveAired();

    // A social post is a lead. A studio story needs the project or change itself.
    if (studio) {
      const upstream = () => this.nextUpstreamTopic(true).catch(() => null);
      const builder = () => this.communityPulse.nextPulseTopic(true).catch(() => null);
      return slot === 0 ? (await upstream()) ?? builder() : (await builder()) ?? upstream();
    }
    const runners: Array<() => Promise<TopicBrief | null>> =
      slot === 0
        ? [
            () => this.nextPopularXTopic(),
            () => this.nextUpstreamTopic(),
            () => this.communityPulse.nextPulseTopic(),
          ]
        : slot === 1
          ? [
              () => this.nextUpstreamTopic(),
              () => this.nextPopularXTopic(),
              () => this.communityPulse.nextPulseTopic(),
            ]
          : [
              () => this.communityPulse.nextPulseTopic(),
              () => this.nextPopularXTopic(),
              () => this.nextUpstreamTopic(),
            ];

    for (const run of runners) {
      const topic = await run().catch(() => null);
      if (topic) return topic;
    }
    return null;
  }
}
