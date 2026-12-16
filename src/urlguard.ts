// Live Pre-Broadcast URL Verification Gate for NIX/FM.
// Extracts EVERY URL/domain hosts are about to speak — BOTH literal URLs ("github.com/nixfred/galaxium")
// AND LLM-spelled spoken URLs ("github dot com slash nix fred slash galaxium", "foo dot nix fred dot com") —
// verifies each one live over HTTP (HEAD with GET fallback, cached 30 min), and cleanly replaces any
// 404/unreachable/hallucinated URL with a verified live fallback BEFORE TTS ever synthesizes audio.

import { safePublicFetch } from './source-art.ts';

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX = 600;
const FETCH_TIMEOUT_MS = 4000;

interface CacheEntry {
  ok: boolean;
  status: number;
  at: number;
}

const urlCache = new Map<string, CacheEntry>();

const SPOKEN_DIGITS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
};

function pruneCache() {
  if (urlCache.size <= CACHE_MAX) return;
  const oldest = [...urlCache.entries()].sort((a, b) => a[1].at - b[1].at);
  for (let i = 0; i < oldest.length - Math.floor(CACHE_MAX * 0.75); i++) {
    urlCache.delete(oldest[i]![0]);
  }
}

export function normalizeFallbackHost(rawUrl: string): string {
  const cleaned = String(rawUrl || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '');
  return cleaned || 'nixfred.com';
}

export async function checkUrlLive(rawUrl: string): Promise<{ ok: boolean; status: number; url: string }> {
  const url = /^https?:\/\//i.test(rawUrl)
    ? rawUrl.replace(/[.,!?;:)'"\]]+$/, '')
    : `https://${rawUrl.replace(/[.,!?;:)'"\]]+$/, '')}`;
  const key = url.toLowerCase();
  const now = Date.now();
  const cached = urlCache.get(key);
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return { ok: cached.ok, status: cached.status, url };
  }

  let ok = false;
  let status = 0;
  const headers = { 'User-Agent': 'NIX-FM-UrlGuard/1.0 (+https://radio.nixfred.com)' };

  try {
    const parsed = new URL(url);
    const isApexSubpath = parsed.hostname === 'nixfred.com' && parsed.pathname !== '/' && parsed.pathname !== '';

    if (isApexSubpath) {
      // nixfred.com apex-router falls through to the homepage with HTTP 200 on unknown /paths (soft-404!).
      // Verify with GET via SSRF-safe redirect checker: either a real redirect to a live destination OR a distinct page title.
      const fetched = await safePublicFetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!fetched) {
        ok = false;
        status = 0;
      } else {
        const getRes = fetched.res;
        status = getRes.status;
        if (status >= 200 && status < 400) {
          const finalHost = new URL(fetched.finalUrl).hostname.toLowerCase();
          if (finalHost !== 'nixfred.com') {
            ok = true;
            await getRes.body?.cancel().catch(() => {});
          } else {
            const ct = (getRes.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html')) {
              const snippet = (await getRes.text()).slice(0, 6000);
              const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(snippet);
              const title = (titleM?.[1] || '').replace(/\s+/g, ' ').trim().toLowerCase();
              // Root homepage title served on a subpath = soft-404!
              if (title === 'fred nix | ai builder in atlanta' || /\b404\b|not found/i.test(title)) {
                ok = false;
                status = 404;
              } else {
                ok = true;
              }
            } else {
              ok = true;
              await getRes.body?.cancel().catch(() => {});
            }
          }
        } else {
          await getRes.body?.cancel().catch(() => {});
        }
      }
    } else {
      const headFetched = await safePublicFetch(url, {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!headFetched) {
        ok = false;
        status = 0;
      } else {
        status = headFetched.res.status;
        await headFetched.res.body?.cancel().catch(() => {});
        if (status >= 200 && status < 400) {
          ok = true;
        } else if (status === 405 || status === 403 || status === 501) {
          // Some hosts reject HEAD; verify with GET via SSRF-safe redirect checker and cancel body immediately
          const getFetched = await safePublicFetch(url, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (getFetched) {
            status = getFetched.res.status;
            ok = status >= 200 && status < 400;
            await getFetched.res.body?.cancel().catch(() => {});
          }
        }
      }
    }
  } catch {
    ok = false;
    status = 0;
  }

  urlCache.set(key, { ok, status, at: now });
  pruneCache();
  return { ok, status, url };
}

/**
 * Verifies a pre-sourced story/topic/Q&A URL without falsely discarding real publisher links
 * that return HTTP 401/403/429 bot-protection responses to automated HEAD/GET checks.
 */
export async function verifyStorySourceUrl(
  rawUrl: string,
  fallbackUrl = 'https://nixfred.com',
): Promise<string> {
  const trimmed = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return fallbackUrl;
  const check = await checkUrlLive(trimmed);
  if (check.ok) return trimmed;
  // Publishers behind Cloudflare/WAF/paywalls often return 401/403/429 to bot UAs while working fine in browsers.
  if (check.status === 401 || check.status === 403 || check.status === 429) {
    return trimmed;
  }
  return fallbackUrl;
}

const GENERIC_ARTWORK_HUB_HOSTS = new Set([
  'nixfred.com',
  'radio.nixfred.com',
  'nixfm.com',
  'github.com',
  'x.com',
  'twitter.com',
  'omarchy.org',
  'theregister.com',
  'news.ycombinator.com',
  'arstechnica.com',
  'techcrunch.com',
]);

export function isGenericArtworkHubUrl(rawUrl: string): boolean {
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    if ((host === 'radio.nixfred.com' || host === 'nixfm.com') && (path === '' || path === '/space')) {
      return true;
    }
    if (host === 'nixfred.com' && (path === '' || path === '/v8')) {
      return true;
    }
    if (!path && GENERIC_ARTWORK_HUB_HOSTS.has(host)) return true;
    return false;
  } catch {
    return true;
  }
}

export function formatSourceLabelForUrl(rawUrl: string, fallback = 'NixFM.com'): string {
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const host = u.hostname.replace(/^www\./i, '');
    const path = u.pathname.replace(/\/+$/, '');
    if (host.toLowerCase() === 'github.com' && path) {
      const parts = path.split('/').filter(Boolean);
      if (parts.length >= 2) return `github.com/${parts[0]}/${parts[1]}`;
    }
    if (path && path.length <= 28) return `${host}${path}`;
    return host || fallback;
  } catch {
    return fallback;
  }
}

const SCRIPT_URL_RE =
  /(?<![a-z0-9@/_-])(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|dev|cloud|io|app|tech|technology|live|builders|ai))(\/[a-z0-9._~/%-]*)?(?![a-z0-9])/gi;

/**
 * Extracts ordered unique public non-station URLs mentioned in spoken transcript lines.
 * Catches literal domains/URLs AND common spoken forms ("github dot com slash owner slash repo",
 * "omarchy dot nixfred dot com").
 */
export function extractSpokenPublicUrls(lines: Array<{ text: string }>): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    try {
      const u = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      const normPath = u.pathname.replace(/\/+$/, '').toLowerCase();
      if ((host === 'radio.nixfred.com' || host === 'nixfm.com') && (normPath === '' || normPath === '/space')) return;
      const cleaned = u.toString().replace(/\/+$/, '');
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(cleaned);
      }
    } catch {}
  };

  for (const line of lines) {
    const text = String(line?.text || '');
    if (!text) continue;
    for (const m of text.matchAll(SCRIPT_URL_RE)) {
      const host = (m[1] || '').toLowerCase();
      const rawPath = (m[2] || '').replace(/[.,!?;:)'"\]]+$/, '');
      add(`https://${host}${rawPath}`);
    }
    for (const m of text.matchAll(SPOKEN_GITHUB_RE)) {
      const owner = normalizeSpokenSegment(m[1] || '');
      const repo = normalizeSpokenSegment(m[2] || '');
      if (owner && repo) add(`https://github.com/${owner}/${repo}`);
    }
    for (const m of text.matchAll(SPOKEN_NIXFRED_RE)) {
      const sub = m[1] ? normalizeSpokenSegment(m[1]) : '';
      const tld = (m[2] || 'com').toLowerCase();
      const seg = m[3] ? normalizeSpokenSegment(m[3]) : '';
      if (sub && PROSE_WORDS.has(sub)) continue;
      const host = sub ? `${sub}.nixfred.${tld}` : `nixfred.${tld}`;
      add(`https://${host}${seg ? `/${seg}` : ''}`);
    }
  }
  return found;
}

const BRIEF_STOPWORDS = new Set([
  'about', 'after', 'again', 'against', 'always', 'around', 'because', 'before', 'being', 'between',
  'build', 'builder', 'builders', 'could', 'deep', 'every', 'first', 'fresh', 'github', 'hacker',
  'inside', 'launch', 'latest', 'linux', 'local', 'making', 'model', 'models', 'modern', 'never',
  'nixfm', 'nixfred', 'omarchy', 'online', 'other', 'people', 'project', 'radio', 'really', 'register',
  'report', 'review', 'running', 'server', 'shipped', 'should', 'since', 'smart', 'space', 'stack',
  'station', 'still', 'story', 'studio', 'system', 'systems', 'their', 'there', 'these', 'thing',
  'things', 'think', 'those', 'through', 'today', 'under', 'using', 'where', 'which', 'while', 'world',
  'would', 'yours',
]);

/**
 * Returns true when the generated script actually discusses the provided newsBrief
 * (matching its hostname, GitHub repo slug, or >=2 meaningful title keywords).
 */
export function doesScriptDiscussNewsBrief(
  lines: Array<{ text: string }>,
  brief: { title: string; sourceUrl: string; sourceLabel?: string } | null | undefined,
): boolean {
  if (!brief || !brief.sourceUrl) return false;
  const fullText = lines.map((l) => String(l?.text || '')).join(' ').toLowerCase();
  if (!fullText.trim()) return false;

  try {
    const u = new URL(brief.sourceUrl);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const pathParts = u.pathname.split('/').filter(Boolean);
    if (host === 'github.com' && pathParts.length >= 2) {
      const owner = pathParts[0]!.toLowerCase();
      const repo = pathParts[1]!.toLowerCase().replace(/\.git$/, '');
      const repoWords = repo.replace(/[-_]+/g, ' ');
      if (
        fullText.includes(`${owner}/${repo}`) ||
        (repo.length >= 4 && (fullText.includes(repo) || fullText.includes(repoWords)))
      ) {
        return true;
      }
    } else if (host && host !== 'nixfred.com' && host !== 'radio.nixfred.com' && host !== 'nixfm.com') {
      const hostRoot = host.split('.')[0] || '';
      if (fullText.includes(host) || (hostRoot.length >= 5 && !BRIEF_STOPWORDS.has(hostRoot) && fullText.includes(hostRoot))) {
        return true;
      }
      if (pathParts.length >= 1 && host.endsWith('.nixfred.com')) {
        const subSlug = pathParts[0]!.toLowerCase();
        if (subSlug.length >= 4 && fullText.includes(subSlug)) return true;
      }
    } else if (host === 'nixfred.com' && pathParts.length >= 1) {
      const subPath = `nixfred.com/${pathParts[0]!.toLowerCase()}`;
      if (fullText.includes(subPath)) return true;
    }
  } catch {}

  const strippedTitle = String(brief.title || '')
    .replace(/^(?:with fred nix:\s*)?(?:tech news\s*\([^)]+\):|who shipped today:|b-side deep cut:|real app b-side:|real repo spotlight:|omarchy news:|omarchy\.nixfred\.com mix:)\s*/i, '')
    .toLowerCase();
  const titleTokens = Array.from(
    new Set(
      (strippedTitle.match(/[a-z0-9][a-z0-9-]{4,}/g) || []).filter(
        (w) => !BRIEF_STOPWORDS.has(w) && !/^\d+$/.test(w),
      ),
    ),
  );
  if (titleTokens.length === 0) return false;
  const matched = titleTokens.filter((tok) => fullText.includes(tok));
  return matched.length >= Math.min(2, titleTokens.length);
}

/**
 * Resolves the authoritative clickable artwork URL & label for a finished segment so clicking
 * the artwork always routes to the actual URL the hosts discussed, never an unrelated brief or
 * generic self-link when a real project/story URL was named on air.
 */
export function resolveArtworkSourceFromScript(opts: {
  baseSourceUrl: string;
  baseSourceLabel: string;
  lines: Array<{ text: string }>;
  newsBrief?: { title: string; sourceUrl: string; sourceLabel: string } | null;
  defaultUrl?: string;
  defaultLabel?: string;
}): { sourceUrl: string; sourceLabel: string; reason: 'news-brief' | 'base' | 'spoken-url' | 'default' } {
  const defaultUrl = opts.defaultUrl || 'https://radio.nixfred.com/space';
  const defaultLabel = opts.defaultLabel || formatSourceLabelForUrl(defaultUrl);
  const spokenUrls = extractSpokenPublicUrls(opts.lines);
  const specificSpoken = spokenUrls.filter((u) => !isGenericArtworkHubUrl(u));

  // Case 1: Segment carried an optional newsBrief (e.g. Station NIX-1 orbital episodes)
  if (opts.newsBrief !== undefined) {
    if (opts.newsBrief?.sourceUrl && doesScriptDiscussNewsBrief(opts.lines, opts.newsBrief)) {
      return {
        sourceUrl: opts.newsBrief.sourceUrl,
        sourceLabel: opts.newsBrief.sourceLabel || formatSourceLabelForUrl(opts.newsBrief.sourceUrl),
        reason: 'news-brief',
      };
    }
    if (specificSpoken.length > 0) {
      const picked = specificSpoken[specificSpoken.length - 1]!;
      return {
        sourceUrl: picked,
        sourceLabel: formatSourceLabelForUrl(picked),
        reason: 'spoken-url',
      };
    }
    return { sourceUrl: defaultUrl, sourceLabel: defaultLabel, reason: 'default' };
  }

  // Case 2: Dedicated story / Q&A / talk segment
  const baseUrl = String(opts.baseSourceUrl || '').trim();
  const baseIsSpecific = Boolean(baseUrl) && !isGenericArtworkHubUrl(baseUrl);
  if (baseIsSpecific) {
    return {
      sourceUrl: baseUrl,
      sourceLabel: opts.baseSourceLabel || formatSourceLabelForUrl(baseUrl),
      reason: 'base',
    };
  }

  // Base URL was generic/self (e.g. radio.nixfred.com or nixfred.com) — upgrade to the specific URL discussed on air!
  if (specificSpoken.length > 0) {
    const picked = specificSpoken[specificSpoken.length - 1]!;
    return {
      sourceUrl: picked,
      sourceLabel: formatSourceLabelForUrl(picked),
      reason: 'spoken-url',
    };
  }

  return {
    sourceUrl: baseUrl || defaultUrl,
    sourceLabel: opts.baseSourceLabel || defaultLabel,
    reason: baseUrl ? 'base' : 'default',
  };
}

function normalizeSpokenSegment(seg: string): string {
  return seg
    .trim()
    .toLowerCase()
    .replace(/\bnix\s+fred\b/g, 'nixfred')
    .replace(/\ba\s+i\s+watch\b/g, 'aiwatch')
    .replace(/\bv\s+eight\b/g, 'v8')
    .replace(/\s+(?:dash|hyphen)\s+/g, '-')
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/g, (w) => SPOKEN_DIGITS[w] || w)
    .replace(/\s+/g, '')
    .replace(/[.,!?;:'"]+$/g, '');
}

export interface BlockedUrlFinding {
  raw: string;
  url: string;
  status: number;
  replacement: string;
}

const LITERAL_URL_RE =
  /(?<![a-z0-9@/_-])(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|dev|cloud|io|app|tech|technology|live|builders))(\/[a-z0-9._~/%-]*)?(?![a-z0-9])/gi;

// Spoken GitHub URLs like "github dot com slash nix fred slash galaxium" or "github dot com slash nixfred slash burn-bar"
const SPOKEN_GITHUB_RE =
  /\bgithub\s+dot\s+com\s+slash\s+(nix\s*fred|[a-z0-9-]+)\s+slash\s+([a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?:\s+(?:dash|hyphen)\s+[a-z0-9_-]+)*)/gi;

// Spoken nixfred.* URLs like "solarsystem dot nix fred dot com" or "nix fred dot com slash V eight" or "nix fred dot cloud"
const SPOKEN_NIXFRED_RE =
  /\b(?:([a-z0-9-]+(?:\s+(?:dash|hyphen)\s+[a-z0-9-]+)*|a\s+i\s+watch)\s+dot\s+)?nix\s*fred\s+dot\s+(com|cloud|tech)(?:\s+slash\s+(v\s+eight|[a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?:\s+(?:dash|hyphen)\s+[a-z0-9_-]+)*))?/gi;

// Other spoken public domains like "cognition dash mesh dot com", "blip dot technology", "fakeapp dot io"
const SPOKEN_GENERIC_RE =
  /\b([a-z0-9-]+(?:\s+(?:dash|hyphen)\s+[a-z0-9-]+)*)\s+dot\s+(com|org|net|dev|cloud|io|app|tech|technology|live|builders)(?:\s+slash\s+([a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?:\s+(?:dash|hyphen)\s+[a-z0-9_-]+)*))?/gi;

// Common English words that might precede "dot com" in prose (e.g. "a dot com bubble") — skip false positives
const PROSE_WORDS = new Set([
  'a', 'an', 'the', 'that', 'this', 'my', 'your', 'his', 'her', 'our', 'their',
  'any', 'every', 'some', 'one', 'no', 'old', 'new', 'big', 'good', 'bad', 'free',
]);

async function resolveSafeFallback(candidateFallbackUrl: string): Promise<string> {
  const host = normalizeFallbackHost(candidateFallbackUrl);
  if (host && host !== 'nixfred.com') {
    const check = await checkUrlLive(`https://${host}`);
    if (check.ok) return host;
  }
  return 'nixfred.com';
}

function replaceDeadGithubPhrase(text: string, rawMatch: string, fallbackHost: string): string {
  const esc = rawMatch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Avoid awkward "hosted on GitHub at solarsystem.nixfred.com" when replacing a hallucinated GitHub repo!
  const hostedRe = new RegExp(
    `\\b(?:(?:it['’]?s\\s+)?open[- ]source,?\\s+)?(?:hosted\\s+)?on\\s+github\\s+(?:at|over\\s+at)\\s+${esc}`,
    'gi',
  );
  if (hostedRe.test(text)) {
    return text.replace(hostedRe, `live at ${fallbackHost}`);
  }
  return text.replace(new RegExp(esc, 'g'), fallbackHost);
}

export async function verifyAndSanitizeTextUrls(
  inputText: string,
  fallbackUrl = 'https://nixfred.com',
): Promise<{ text: string; blocked: BlockedUrlFinding[] }> {
  let text = inputText;
  const blocked: BlockedUrlFinding[] = [];
  let cachedFallbackHost: string | null = null;
  const getFallback = async () => {
    if (!cachedFallbackHost) cachedFallbackHost = await resolveSafeFallback(fallbackUrl);
    return cachedFallbackHost;
  };

  // Pass 1: Literal URLs & domains
  const literalMatches = [...text.matchAll(LITERAL_URL_RE)];
  for (const m of literalMatches) {
    const raw = m[0];
    const host = (m[1] || '').toLowerCase();
    const rawPath = (m[2] || '').replace(/[.,!?;:)'"\]]+$/, '');
    const candidate = `https://${host}${rawPath}`;
    const res = await checkUrlLive(candidate);
    if (!res.ok) {
      const fb = await getFallback();
      const isGh = host === 'github.com';
      text = isGh ? replaceDeadGithubPhrase(text, raw, fb) : text.replace(raw, fb);
      blocked.push({ raw, url: res.url, status: res.status, replacement: fb });
    }
  }

  // Pass 2: Spoken GitHub URLs ("github dot com slash nix fred slash galaxium")
  for (const m of [...text.matchAll(SPOKEN_GITHUB_RE)]) {
    const raw = m[0];
    const owner = normalizeSpokenSegment(m[1] || '');
    const repo = normalizeSpokenSegment(m[2] || '');
    if (!owner || !repo) continue;
    const candidate = `https://github.com/${owner}/${repo}`;
    const res = await checkUrlLive(candidate);
    if (!res.ok) {
      const fb = await getFallback();
      text = replaceDeadGithubPhrase(text, raw, fb);
      blocked.push({ raw, url: res.url, status: res.status, replacement: fb });
    }
  }

  // Pass 3: Spoken nixfred.* URLs ("solarsystem dot nix fred dot com", "nix fred dot com slash fake")
  for (const m of [...text.matchAll(SPOKEN_NIXFRED_RE)]) {
    const raw = m[0];
    const sub = m[1] ? normalizeSpokenSegment(m[1]) : '';
    const tld = (m[2] || 'com').toLowerCase();
    const seg = m[3] ? normalizeSpokenSegment(m[3]) : '';
    if (sub && PROSE_WORDS.has(sub)) continue;
    const host = sub ? `${sub}.nixfred.${tld}` : `nixfred.${tld}`;
    const candidate = `https://${host}${seg ? `/${seg}` : ''}`;
    const res = await checkUrlLive(candidate);
    if (!res.ok) {
      const fb = await getFallback();
      text = text.replace(raw, fb);
      blocked.push({ raw, url: res.url, status: res.status, replacement: fb });
    }
  }

  // Pass 4: Other spoken domains ("fakeapp dot io", "cognition dash mesh dot com")
  for (const m of [...text.matchAll(SPOKEN_GENERIC_RE)]) {
    const raw = m[0];
    const first = normalizeSpokenSegment(m[1] || '');
    const tld = (m[2] || '').toLowerCase();
    const seg = m[3] ? normalizeSpokenSegment(m[3]) : '';
    if (!first || PROSE_WORDS.has(first) || first === 'nixfred' || first === 'github' || first === 'fred') continue;
    const candidate = `https://${first}.${tld}${seg ? `/${seg}` : ''}`;
    const res = await checkUrlLive(candidate);
    if (!res.ok) {
      const fb = await getFallback();
      text = text.replace(raw, fb);
      blocked.push({ raw, url: res.url, status: res.status, replacement: fb });
    }
  }

  return { text, blocked };
}

export async function verifyDialogueTurns<T extends { text: string }>(
  turns: T[],
  fallbackUrl = 'https://nixfred.com',
): Promise<T[]> {
  const out: T[] = [];
  for (const t of turns) {
    const { text, blocked } = await verifyAndSanitizeTextUrls(t.text, fallbackUrl);
    for (const b of blocked) {
      console.warn(
        `[url-guard] BLOCKED dead/hallucinated URL "${b.raw}" (${b.url} -> HTTP ${b.status || 'ERR'}) -> replaced with "${b.replacement}"`,
      );
    }
    out.push({ ...t, text });
  }
  return out;
}
