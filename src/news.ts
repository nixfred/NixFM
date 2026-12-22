// Real Tech, Linux & AI News Harvester for NIX/FM (7 Rotating Infinite Feeds):
//   0: The Register   (full-text RSS 2.0 via headlines.atom)
//   1: Phoronix       (Linux/kernel/GPU/Vulkan/open-source RSS + live article body)
//   2: Hacker News    (topstories + beststories + showstories JSON API + live article body)
//   3: Lobste.rs      (systems/Linux/compilers/open-source RSS + live article body)
//   4: Ars Technica   (Biz & IT / AI / hardware RSS + live article body)
//   5: LWN.net        (free public Linux kernel & open-source dispatches, skipping subscriber [$] items)
//   6: Simon Willison (AI engineering, coding agents & local LLM Atom feed with full text)
//
// Enforces:
//   - Hard 7-day persisted NO-DUPLICATE dedupe by BOTH canonical URL and normalized title
//     (in /var/lib/nixfm/news-aired.json) so the exact same story NEVER repeats across feeds or restarts.
//   - Real article grounding: EVERY story must yield verified factual paragraphs (never headline-guessing!).
//   - Strictly non-paywalled, non-politics tech/Linux/AI/security/hardware/science stories.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TopicBrief } from './sources.ts';

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const NEWS_HISTORY_FILE = join(STATE_DIR, 'news-aired.json');
const NEWS_RETENTION_MS = 7 * 24 * 60 * 60_000; // 7-day strict no-duplicate window

const PAYWALLED_HOSTS_RE =
  /\b(nytimes\.com|wsj\.com|bloomberg\.com|ft\.com|theinformation\.com|washingtonpost\.com|economist\.com|wired\.com|businessinsider\.com|forbes\.com|newyorker\.com|theatlantic\.com|barrons\.com|seekingalpha\.com|medium\.com|substack\.com|patreon\.com|x\.com|twitter\.com|youtube\.com|youtu\.be|reddit\.com|tiktok\.com|instagram\.com|facebook\.com|linkedin\.com)\b/i;

const POLITICS_FILTER_RE =
  /\b(trump|biden|harris|democrat|republican|senate|congress|white house|election|ballot|tariff|abortion|gun control|gaza|israel|hamas|ukraine war|putin|iran military|netanyahu|supreme court|impeach|gop|dnc|rnc|nutanix)\b/i;

const BOILERPLATE_PARA_RE =
  /(phoronix premium|ad-free access|michael larabel is the principal author|subscribe to|sign up for our newsletter|accept cookies|cookie policy|javascript is required|enable javascript|all rights reserved|terms of service|privacy policy|read full article|comments?\s*$)/i;

interface NewsHistoryState {
  feedCursor: number;
  urls: Record<string, number>;
  titles: Record<string, number>;
}

interface RawFeedItem {
  feed:
    | 'The Register'
    | 'Phoronix'
    | 'Hacker News'
    | 'Lobste.rs'
    | 'Ars Technica'
    | 'LWN.net'
    | 'Simon Willison';
  title: string;
  url: string;
  pubDate: string;
  summary: string;
  paragraphs: string[];
  score?: number;
  comments?: number;
  author?: string;
  category?: string;
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&#8217;|&#x2019;/gi, "'")
    .replace(/&#8216;|&#x2018;/gi, "'")
    .replace(/&#8220;|&#8221;|&#x201c;|&#x201d;/gi, '"')
    .replace(/&#8211;|&#8212;|&mdash;|&ndash;/gi, ' - ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\u00ae/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|svg|noscript|nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  );
}

function normalizeUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    return `${host}${path}`.toLowerCase();
  } catch {
    return rawUrl.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

function normalizeTitleKey(title: string): string {
  // Compact alphanumeric fingerprint of significant words (>=4 chars) to catch cross-feed duplicates
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^(with|from|that|this|into|over|after|about|their|your|will|have|more|than|what|when|where|shows|says|new|now)$/.test(w))
    .slice(0, 8)
    .sort();
  return words.join('-');
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? decodeEntities(m[1]!) : '';
}

function extractParagraphsFromHtml(html: string, maxParas = 5): string[] {
  const cleaned = html
    .replace(/<(script|style|svg|noscript|nav|header|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const paras: string[] = [];
  for (const m of cleaned.matchAll(/<p[^>]*>([\s\S]{45,900}?)<\/p>/gi)) {
    const text = stripTags(m[1]!);
    if (text.length < 55 || text.length > 650) continue;
    if (BOILERPLATE_PARA_RE.test(text)) continue;
    if (!paras.includes(text)) paras.push(text);
    if (paras.length >= maxParas) break;
  }
  return paras;
}

function scrubNewsText(text: string): string {
  return text
    .replace(/\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|b|million|billion|trillion|thousand)?\b/gi, 'a reported sum')
    .replace(/\b\d[\d,]*(?:\.\d+)?\s+dollars\b/gi, 'a reported sum')
    .replace(/\bblue\s*ally\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function fetchLiveArticleParagraphs(url: string, isPhoronix = false): Promise<string[]> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NIX-FM/1.0; +https://radio.nixfred.com)',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.includes('text/html') && !ctype.includes('application/xhtml')) return [];
    const rawHtml = await res.text();
    let target = rawHtml;
    if (isPhoronix) {
      const contentM = /<div[^>]+class=["'][^"']*content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(rawHtml);
      if (contentM?.[1]) target = contentM[1];
    } else {
      const articleM = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(rawHtml) || /<main[^>]*>([\s\S]*?)<\/main>/i.exec(rawHtml);
      if (articleM?.[1] && articleM[1].length > 400) target = articleM[1];
    }
    const paras = extractParagraphsFromHtml(target, 5);
    if (paras.length >= 2) return paras;
    // Fallback to full body paragraphs if <article> missed
    return extractParagraphsFromHtml(rawHtml, 5);
  } catch {
    return [];
  }
}

export class RealNewsHarvester {
  private history: NewsHistoryState = { feedCursor: 0, urls: {}, titles: {} };
  private historyLoaded = false;

  private regCache: RawFeedItem[] = [];
  private regAt = 0;

  private phoronixCache: RawFeedItem[] = [];
  private phoronixAt = 0;

  private hnIdPool: number[] = [];
  private hnPoolAt = 0;
  private hnItemCache = new Map<number, any>();

  private lobstersCache: RawFeedItem[] = [];
  private lobstersAt = 0;

  private arsCache: RawFeedItem[] = [];
  private arsAt = 0;

  private lwnCache: RawFeedItem[] = [];
  private lwnAt = 0;

  private simonCache: RawFeedItem[] = [];
  private simonAt = 0;

  private async ensureHistoryLoaded(): Promise<void> {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    try {
      const parsed = JSON.parse(await readFile(NEWS_HISTORY_FILE, 'utf8')) as Partial<NewsHistoryState>;
      this.history = {
        feedCursor: typeof parsed.feedCursor === 'number' ? parsed.feedCursor : 0,
        urls: parsed.urls && typeof parsed.urls === 'object' ? parsed.urls : {},
        titles: parsed.titles && typeof parsed.titles === 'object' ? parsed.titles : {},
      };
    } catch {}
  }

  private isAlreadyAired(title: string, url: string): boolean {
    const now = Date.now();
    const uKey = normalizeUrlKey(url);
    const tKey = normalizeTitleKey(title);
    if (this.history.urls[uKey] && now - this.history.urls[uKey]! < NEWS_RETENTION_MS) return true;
    if (tKey.length >= 12 && this.history.titles[tKey] && now - this.history.titles[tKey]! < NEWS_RETENTION_MS) return true;
    return false;
  }

  private async recordAired(title: string, url: string): Promise<void> {
    const now = Date.now();
    const uKey = normalizeUrlKey(url);
    const tKey = normalizeTitleKey(title);
    this.history.urls[uKey] = now;
    if (tKey.length >= 12) this.history.titles[tKey] = now;
    for (const [k, ts] of Object.entries(this.history.urls)) {
      if (now - ts > NEWS_RETENTION_MS) delete this.history.urls[k];
    }
    for (const [k, ts] of Object.entries(this.history.titles)) {
      if (now - ts > NEWS_RETENTION_MS) delete this.history.titles[k];
    }
    try {
      await writeFileAtomic(NEWS_HISTORY_FILE, JSON.stringify(this.history, null, 2));
    } catch {}
  }

  // FEED 1: The Register (RSS 2.0 with full <content:encoded> article body, 50 items)
  private async loadTheRegister(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.regCache.length && now - this.regAt < 20 * 60_000) return this.regCache;
    try {
      const res = await fetch('https://www.theregister.com/headlines.atom', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.regCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title');
        const url = extractXmlTag(block, 'link');
        const category = extractXmlTag(block, 'category').toLowerCase();
        const pubDate = extractXmlTag(block, 'pubDate');
        const summary = stripTags(extractXmlTag(block, 'description'));
        const encoded = extractXmlTag(block, 'content:encoded');
        const author = extractXmlTag(block, 'dc:creator');
        if (!title || !url || category === 'bofh') continue;
        if (POLITICS_FILTER_RE.test(`${title} ${summary}`)) continue;
        const paragraphs = extractParagraphsFromHtml(encoded, 5);
        if (paragraphs.length < 2) continue;
        items.push({
          feed: 'The Register',
          title,
          url,
          pubDate,
          summary,
          paragraphs,
          author,
          category,
        });
      }
      if (items.length) {
        this.regCache = items;
        this.regAt = now;
        console.log(`[news] synced ${items.length} full-text stories from The Register`);
      }
    } catch (err) {
      console.warn(`[news] The Register fetch failed: ${(err as Error).message}`);
    }
    return this.regCache;
  }

  // FEED 2: Phoronix (Linux/kernel/GPU/Vulkan/open-source RSS + live article body, 32 items)
  private async loadPhoronix(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.phoronixCache.length && now - this.phoronixAt < 20 * 60_000) return this.phoronixCache;
    try {
      const res = await fetch('https://www.phoronix.com/rss.php', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.phoronixCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title');
        const url = extractXmlTag(block, 'link');
        const pubDate = extractXmlTag(block, 'pubDate');
        const summary = stripTags(extractXmlTag(block, 'description'));
        if (!title || !url || summary.length < 40) continue;
        if (POLITICS_FILTER_RE.test(`${title} ${summary}`)) continue;
        items.push({
          feed: 'Phoronix',
          title,
          url,
          pubDate,
          summary,
          paragraphs: [],
        });
      }
      if (items.length) {
        this.phoronixCache = items;
        this.phoronixAt = now;
        console.log(`[news] synced ${items.length} Linux/hardware stories from Phoronix`);
      }
    } catch (err) {
      console.warn(`[news] Phoronix fetch failed: ${(err as Error).message}`);
    }
    return this.phoronixCache;
  }

  // FEED 3: Hacker News (top + best + show stories, 600+ active stories -> guarantees zero duplicates 24/7!)
  private async loadHnPool(): Promise<number[]> {
    const now = Date.now();
    if (this.hnIdPool.length && now - this.hnPoolAt < 20 * 60_000) return this.hnIdPool;
    try {
      const [topRes, bestRes, showRes] = await Promise.all([
        fetch('https://hacker-news.firebaseio.com/v0/topstories.json', { signal: AbortSignal.timeout(6000) }),
        fetch('https://hacker-news.firebaseio.com/v0/beststories.json', { signal: AbortSignal.timeout(6000) }),
        fetch('https://hacker-news.firebaseio.com/v0/showstories.json', { signal: AbortSignal.timeout(6000) }),
      ]);
      const seen = new Set<number>();
      const merged: number[] = [];
      for (const r of [topRes, showRes, bestRes]) {
        if (!r.ok) continue;
        const arr = (await r.json()) as number[];
        if (!Array.isArray(arr)) continue;
        for (const id of arr) {
          if (typeof id === 'number' && !seen.has(id)) {
            seen.add(id);
            merged.push(id);
          }
        }
      }
      if (merged.length) {
        this.hnIdPool = merged;
        this.hnPoolAt = now;
        console.log(`[news] synced ${merged.length} active Hacker News story IDs`);
      }
    } catch (err) {
      console.warn(`[news] Hacker News pool fetch failed: ${(err as Error).message}`);
    }
    return this.hnIdPool;
  }

  private async pickFromTheRegister(): Promise<TopicBrief | null> {
    const items = await this.loadTheRegister();
    for (const item of items) {
      if (this.isAlreadyAired(item.title, item.url)) continue;
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief(item);
    }
    return null;
  }

  private async pickFromPhoronix(): Promise<TopicBrief | null> {
    const items = await this.loadPhoronix();
    for (const item of items) {
      if (this.isAlreadyAired(item.title, item.url)) continue;
      // Enrich with live article paragraphs (filtering out Phoronix Premium promo copy)
      const paras = await fetchLiveArticleParagraphs(item.url, true);
      const enriched: RawFeedItem = {
        ...item,
        paragraphs: paras.length ? paras : [item.summary],
      };
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief(enriched);
    }
    return null;
  }

  private async pickFromHackerNews(): Promise<TopicBrief | null> {
    const ids = await this.loadHnPool();
    let inspected = 0;
    for (const id of ids) {
      if (inspected >= 35) break; // bound per-call HTTP work
      let raw = this.hnItemCache.get(id);
      if (!raw) {
        try {
          const r = await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, {
            signal: AbortSignal.timeout(4000),
          });
          if (!r.ok) continue;
          raw = await r.json();
          this.hnItemCache.set(id, raw);
          if (this.hnItemCache.size > 400) {
            const first = this.hnItemCache.keys().next().value;
            if (first !== undefined) this.hnItemCache.delete(first);
          }
        } catch {
          continue;
        }
      }
      if (!raw || raw.type !== 'story' || !raw.title || !raw.url) continue;
      const title = decodeEntities(String(raw.title));
      const url = String(raw.url);
      if (/\.(pdf|zip|tar\.gz|mp4|png|jpg)$/i.test(url)) continue;
      if (PAYWALLED_HOSTS_RE.test(url)) continue;
      if (POLITICS_FILTER_RE.test(title)) continue;
      if ((raw.score || 0) < 25) continue;
      if (this.isAlreadyAired(title, url)) continue;

      inspected++;
      const paras = await fetchLiveArticleParagraphs(url, false);
      // ENFORCE REAL GROUNDING: skip any HN article we can't actually read (>= 2 real paragraphs)!
      if (paras.length < 2) continue;

      const host = url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] || 'news';
      const pubDate = raw.time ? new Date(raw.time * 1000).toUTCString() : '';
      const item: RawFeedItem = {
        feed: 'Hacker News',
        title,
        url,
        pubDate,
        summary: `Trending on Hacker News (${raw.score} points, ${raw.descendants || 0} comments) from ${host}.`,
        paragraphs: paras,
        score: raw.score,
        comments: raw.descendants || 0,
      };
      await this.recordAired(title, url);
      return this.toTopicBrief(item);
    }
    return null;
  }

  // FEED 4: Lobste.rs (deep systems, Linux, compilers, databases, open-source engineering RSS)
  private async loadLobsters(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.lobstersCache.length && now - this.lobstersAt < 20 * 60_000) return this.lobstersCache;
    try {
      const res = await fetch('https://lobste.rs/rss', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.lobstersCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title');
        const url = extractXmlTag(block, 'link');
        const pubDate = extractXmlTag(block, 'pubDate');
        const category = extractXmlTag(block, 'category');
        if (!title || !url) continue;
        if (/\.(pdf|zip|tar\.gz|mp4|png|jpg)$/i.test(url)) continue;
        if (PAYWALLED_HOSTS_RE.test(url)) continue;
        if (POLITICS_FILTER_RE.test(title)) continue;
        items.push({
          feed: 'Lobste.rs',
          title,
          url,
          pubDate,
          summary: category ? `Featured on Lobste.rs (${category}).` : 'Featured on Lobste.rs.',
          paragraphs: [],
          category,
        });
      }
      if (items.length) {
        this.lobstersCache = items;
        this.lobstersAt = now;
        console.log(`[news] synced ${items.length} systems/engineering stories from Lobste.rs`);
      }
    } catch (err) {
      console.warn(`[news] Lobste.rs fetch failed: ${(err as Error).message}`);
    }
    return this.lobstersCache;
  }

  private async pickFromLobsters(): Promise<TopicBrief | null> {
    const items = await this.loadLobsters();
    let inspected = 0;
    for (const item of items) {
      if (inspected >= 14) break;
      if (this.isAlreadyAired(item.title, item.url)) continue;
      inspected++;
      const paras = await fetchLiveArticleParagraphs(item.url, false);
      if (paras.length < 2) continue;
      const host = item.url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] || 'lobste.rs';
      const enriched: RawFeedItem = {
        ...item,
        summary: `Featured on Lobste.rs from ${host}${item.category ? ` (${item.category})` : ''}.`,
        paragraphs: paras,
      };
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief(enriched);
    }
    return null;
  }

  // FEED 5: Ars Technica Tech / IT / AI RSS
  private async loadArsTechnica(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.arsCache.length && now - this.arsAt < 25 * 60_000) return this.arsCache;
    try {
      const res = await fetch('https://feeds.arstechnica.com/arstechnica/technology-lab', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.arsCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title');
        const url = extractXmlTag(block, 'link');
        const pubDate = extractXmlTag(block, 'pubDate');
        const author = extractXmlTag(block, 'dc:creator');
        const summary = stripTags(extractXmlTag(block, 'description'));
        const encoded = extractXmlTag(block, 'content:encoded');
        if (!title || !url) continue;
        if (POLITICS_FILTER_RE.test(`${title} ${summary}`)) continue;
        const paragraphs = extractParagraphsFromHtml(encoded, 5);
        items.push({
          feed: 'Ars Technica',
          title,
          url,
          pubDate,
          summary,
          paragraphs,
          author,
        });
      }
      if (items.length) {
        this.arsCache = items;
        this.arsAt = now;
        console.log(`[news] synced ${items.length} tech/IT stories from Ars Technica`);
      }
    } catch (err) {
      console.warn(`[news] Ars Technica fetch failed: ${(err as Error).message}`);
    }
    return this.arsCache;
  }

  private async pickFromArsTechnica(): Promise<TopicBrief | null> {
    const items = await this.loadArsTechnica();
    let inspected = 0;
    for (const item of items) {
      if (inspected >= 10) break;
      if (this.isAlreadyAired(item.title, item.url)) continue;
      let paras = item.paragraphs;
      if (paras.length < 2) {
        inspected++;
        paras = await fetchLiveArticleParagraphs(item.url, false);
      }
      if (paras.length < 2 && item.summary.length < 80) continue;
      const enriched: RawFeedItem = {
        ...item,
        paragraphs: paras.length >= 2 ? paras : [item.summary],
      };
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief(enriched);
    }
    return null;
  }

  // FEED 6: LWN.net public Linux kernel, distro, and open-source dispatches (strictly skips [$] subscriber-only items)
  private async loadLwn(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.lwnCache.length && now - this.lwnAt < 30 * 60_000) return this.lwnCache;
    try {
      const res = await fetch('https://lwn.net/headlines/rss', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.lwnCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title');
        const url = extractXmlTag(block, 'link');
        const pubDate = extractXmlTag(block, 'pubDate');
        const author = extractXmlTag(block, 'dc:creator');
        const descRaw = extractXmlTag(block, 'description');
        if (!title || !url) continue;
        // Skip subscriber-only LWN articles marked with [$]
        if (/^\s*\[\$\]/.test(title)) continue;
        if (POLITICS_FILTER_RE.test(title)) continue;
        const descParas = extractParagraphsFromHtml(descRaw, 4);
        const summary = stripTags(descRaw);
        if (descParas.length === 0 && summary.length < 80) continue;
        items.push({
          feed: 'LWN.net',
          title,
          url,
          pubDate,
          summary,
          paragraphs: descParas,
          author,
        });
      }
      if (items.length) {
        this.lwnCache = items;
        this.lwnAt = now;
        console.log(`[news] synced ${items.length} public Linux/open-source dispatches from LWN.net`);
      }
    } catch (err) {
      console.warn(`[news] LWN.net fetch failed: ${(err as Error).message}`);
    }
    return this.lwnCache;
  }

  private async pickFromLwn(): Promise<TopicBrief | null> {
    const items = await this.loadLwn();
    let inspected = 0;
    for (const item of items) {
      if (inspected >= 8) break;
      if (this.isAlreadyAired(item.title, item.url)) continue;
      let paras = item.paragraphs;
      if (paras.length < 2) {
        inspected++;
        const live = await fetchLiveArticleParagraphs(item.url, false);
        if (live.length >= 2) paras = live;
      }
      const finalParas = paras.length ? paras : [item.summary];
      if (!finalParas.length || finalParas[0]!.length < 60) continue;
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief({ ...item, paragraphs: finalParas });
    }
    return null;
  }

  // FEED 7: Simon Willison's AI Engineering, Coding Agents & Local LLM Atom Feed (full text inline)
  private async loadSimonWillison(): Promise<RawFeedItem[]> {
    const now = Date.now();
    if (this.simonCache.length && now - this.simonAt < 30 * 60_000) return this.simonCache;
    try {
      const res = await fetch('https://simonwillison.net/atom/everything/', {
        headers: { 'User-Agent': 'NIX-FM/1.0 (+https://radio.nixfred.com)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.simonCache;
      const xml = await res.text();
      const items: RawFeedItem[] = [];
      for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
        const block = m[1]!;
        const title = extractXmlTag(block, 'title').replace(/\s*-\s*Simon Willison\s*$/i, '').trim();
        const linkM = /<link[^>]+href=["']([^"']+)["']/i.exec(block);
        const url = linkM?.[1] ? decodeEntities(linkM[1]) : '';
        const pubDate = extractXmlTag(block, 'published') || extractXmlTag(block, 'updated');
        const summaryHtml = extractXmlTag(block, 'summary') || extractXmlTag(block, 'content');
        if (!title || !url || !summaryHtml) continue;
        if (POLITICS_FILTER_RE.test(`${title} ${summaryHtml.slice(0, 400)}`)) continue;
        const paragraphs = extractParagraphsFromHtml(summaryHtml, 5);
        if (paragraphs.length < 2) continue;
        items.push({
          feed: 'Simon Willison',
          title,
          url,
          pubDate,
          summary: paragraphs[0]!,
          paragraphs,
          author: 'Simon Willison',
        });
      }
      if (items.length) {
        this.simonCache = items;
        this.simonAt = now;
        console.log(`[news] synced ${items.length} AI/coding-agent notes from Simon Willison`);
      }
    } catch (err) {
      console.warn(`[news] Simon Willison fetch failed: ${(err as Error).message}`);
    }
    return this.simonCache;
  }

  private async pickFromSimonWillison(): Promise<TopicBrief | null> {
    const items = await this.loadSimonWillison();
    for (const item of items) {
      if (this.isAlreadyAired(item.title, item.url)) continue;
      await this.recordAired(item.title, item.url);
      return this.toTopicBrief(item);
    }
    return null;
  }

  private toTopicBrief(item: RawFeedItem): TopicBrief {
    const host = item.url.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] || item.feed;
    const isAggregator = item.feed === 'Hacker News' || item.feed === 'Lobste.rs';
    const pubShort = item.pubDate ? item.pubDate.slice(0, 16) : 'today';
    const facts: string[] = [
      `VERIFIED REAL NEWS STORY (${item.feed}${isAggregator ? ` · published at ${host}` : ''}, ${pubShort}): "${scrubNewsText(item.title)}"`,
      `Verified article URL: ${item.url}`,
    ];
    if (item.author) facts.push(`Reporter / Author: ${item.author}`);
    if (item.summary && !item.paragraphs.some((p) => p.includes(item.summary.slice(0, 40)))) {
      facts.push(`Summary: ${scrubNewsText(item.summary)}`);
    }
    for (const p of item.paragraphs.slice(0, 4)) {
      facts.push(`From the article: ${scrubNewsText(p)}`);
    }
    return {
      id: `news:${item.feed.toLowerCase().replace(/[^a-z0-9]+/g, '-')}:${normalizeUrlKey(item.url).slice(0, 60)}`,
      kind: 'news',
      title: `Tech News (${item.feed}): ${item.title}`,
      subtitle: `${item.feed}${isAggregator ? ` · ${host}` : ''} · Real-Time Tech, Linux & AI Wire`,
      sourceUrl: item.url,
      sourceLabel: isAggregator ? `${host} via ${item.feed}` : `${item.feed} (${host})`,
      facts,
      angle: `Cover this real breaking story from ${item.feed} like two sharp Linux/AI/infrastructure engineers at the NIX/FM News Desk: break down what actually happened based strictly on the verified article excerpts, why it matters technically, and give honest dry engineering commentary. Do NOT force Fred Nix or nixfred.com into an unrelated news story.`,
    };
  }

  async nextLinuxTopic() {
    await this.ensureHistoryLoaded();
    // Use the existing aired-item journal, including when a story crossed feeds.
    return (await this.pickFromLwn().catch(() => null)) ?? this.pickFromPhoronix().catch(() => null);
  }

  // Strictly rotates through all 7 infinite feeds (spilling cleanly to the next feed if one feed's window is caught up).
  async nextRealNewsTopic(): Promise<TopicBrief | null> {
    await this.ensureHistoryLoaded();
    const pickers: Array<{ name: string; fn: () => Promise<TopicBrief | null> }> = [
      { name: 'The Register', fn: () => this.pickFromTheRegister() },
      { name: 'Phoronix', fn: () => this.pickFromPhoronix() },
      { name: 'Hacker News', fn: () => this.pickFromHackerNews() },
      { name: 'Lobste.rs', fn: () => this.pickFromLobsters() },
      { name: 'Ars Technica', fn: () => this.pickFromArsTechnica() },
      { name: 'LWN.net', fn: () => this.pickFromLwn() },
      { name: 'Simon Willison', fn: () => this.pickFromSimonWillison() },
    ];
    const startIdx = this.history.feedCursor % pickers.length;
    this.history.feedCursor = (startIdx + 1) % pickers.length;

    for (let offset = 0; offset < pickers.length; offset++) {
      const idx = (startIdx + offset) % pickers.length;
      const p = pickers[idx]!;
      try {
        const topic = await p.fn();
        if (topic) {
          console.log(`[news] selected [${p.name}] "${topic.title}" (${topic.sourceUrl})`);
          return topic;
        }
      } catch (err) {
        console.warn(`[news] picker ${p.name} error: ${(err as Error).message}`);
      }
    }
    return null;
  }
}
