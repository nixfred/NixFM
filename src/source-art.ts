// Source-first artwork fetcher for NIX/FM 2.0:
// - For GitHub repo segments (Dev Bait, Omarchy community repos, curated repos):
//   extracts the first real hero/banner/screenshot graphic from README.md (skipping badges/icons/SVGs),
//   or falls back to a custom GitHub social preview (repository-images.githubusercontent.com).
// - For news/article segments:
//   extracts the article's sharesheet graphic (og:image / twitter:image / image_src).
// - Validates strict SSRF safety, download cap, real image dimensions (>= 480x240), and sane aspect ratio.
// - Returns null cleanly when no qualifying source graphic exists so SegmentArtEngine falls back to MOSS-Image.

import { lookup } from 'node:dns/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type SourceArtModel = 'REPO README HERO' | 'REPO SOCIAL CARD' | 'ARTICLE SHARESHEET';

export interface SourceGraphicCandidate {
  rawPath: string;
  sourceModel: SourceArtModel;
  imageUrl: string;
  width: number;
  height: number;
}

const SKIP_SOURCE_HOSTS = new Set([
  'nixfred.com',
  'www.nixfred.com',
  'radio.nixfred.com',
  'nixfred.cloud',
  'www.nixfred.cloud',
  'radio.omarchy.org',
  'news.ycombinator.com',
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'reddit.com',
  'www.reddit.com',
  'old.reddit.com',
]);

const GITHUB_NON_REPO_OWNERS = new Set([
  'topics',
  'trending',
  'search',
  'settings',
  'notifications',
  'explore',
  'orgs',
  'sponsors',
  'about',
  'pricing',
  'features',
  'login',
  'signup',
  'marketplace',
  'collections',
  'events',
  'enterprise',
  'security',
  'site',
  'pulls',
  'issues',
]);

const BAD_IMAGE_HOST_FRAGMENTS = [
  'shields.io',
  'badgen.net',
  'codecov.io',
  'coveralls.io',
  'travis-ci.',
  'circleci.com',
  'snyk.io',
  'david-dm.org',
  'sonarcloud.io',
  'codacy.com',
  'goreportcard.com',
  'deepsource.io',
  'komarev.com',
  'seeyoufarm.com',
  'visitor-badge.',
  'star-history.com',
  'contrib.rocks',
  'opencollective.com',
  'buymeacoffee.com',
  'ko-fi.com',
  'patreon.com',
  'avatars.githubusercontent.com',
  'gravatar.com',
  'opengraph.githubassets.com',
  'doubleclick.net',
  'google-analytics.com',
  'api.producthunt.com',
];

const BAD_IMAGE_PATH_RE =
  /(?:\/badge(?:s)?(?:\/|\.|$)|badge\.svg|\/actions\/workflows\/|\/workflows\/|favicon|apple-touch-icon|\/1x1\.|spacer\.gif|\.(?:svg|ico)(?:$|\?))/i;

const FETCH_UA = 'Mozilla/5.0 (compatible; NIXFM-Radio/2.0; +https://radio.nixfred.com)';

function isPrivateOrBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '::' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localhost') ||
    h.endsWith('.ts.net') ||
    h.endsWith('.home.arpa')
  ) {
    return true;
  }
  // IPv6 literals: block link-local / unique-local / loopback / IPv4-mapped private ranges
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true;
    const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(h);
    if (v4Mapped?.[1]) return isPrivateOrBlockedHostname(v4Mapped[1]);
    return /^(?:fc|fd|fe8|fe9|fea|feb|::ffff:|0*:0*:0*:0*:0*:0*:0*:0*1?$)/i.test(h);
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
    if (a >= 224) return true; // multicast / reserved
  }
  return false;
}

export function isSafePublicHttpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    // Block non-standard ports (prevents SSRF against internal HTTP services like :7700/:8000/:11434)
    if (u.port && u.port !== '80' && u.port !== '443') return null;
    if (isPrivateOrBlockedHostname(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * Full SSRF-safe URL validator: checks literal hostname/port AND resolves DNS to ensure
 * every A/AAAA target is strictly public (blocks DNS rebinding to 127.x / 10.x / 100.64/10).
 */
export async function isSafeResolvedPublicUrl(raw: string): Promise<URL | null> {
  const u = isSafePublicHttpUrl(raw);
  if (!u) return null;
  try {
    const records = await lookup(u.hostname, { all: true, verbatim: true });
    if (!records.length) return null;
    for (const rec of records) {
      if (isPrivateOrBlockedHostname(rec.address)) return null;
    }
    return u;
  } catch {
    return null;
  }
}

/**
 * Redirect-safe public HTTP fetch: re-validates every hop against DNS + private/loopback/Tailscale
 * IP ranges before following 3xx redirects so an external domain can never redirect into the LAN.
 */
export async function safePublicFetch(
  rawUrl: string,
  init: RequestInit = {},
  maxHops = 3,
): Promise<{ res: Response; finalUrl: string } | null> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    const safe = await isSafeResolvedPublicUrl(currentUrl);
    if (!safe) return null;
    const res = await fetch(safe.toString(), { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc || hop === maxHops) return null;
      try {
        currentUrl = new URL(loc, safe.toString()).toString();
      } catch {
        return null;
      }
      continue;
    }
    return { res, finalUrl: safe.toString() };
  }
  return null;
}

export function parseGitHubRepoUrl(raw: string): { owner: string; repo: string } | null {
  const u = isSafePublicHttpUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  if (GITHUB_NON_REPO_OWNERS.has(owner.toLowerCase())) return null;
  if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo };
}

export function isBadgeOrUnusableImageUrl(rawUrl: string): boolean {
  const u = isSafePublicHttpUrl(rawUrl);
  if (!u) return true;
  const host = u.hostname.toLowerCase();
  for (const frag of BAD_IMAGE_HOST_FRAGMENTS) {
    if (host === frag || host.endsWith(`.${frag}`) || host.includes(frag)) return true;
  }
  const pathAndQuery = `${u.pathname}${u.search}`;
  if (BAD_IMAGE_PATH_RE.test(pathAndQuery)) return true;
  return false;
}

export function shouldTrySourceArt(sourceUrl?: string, kind?: string): boolean {
  if (!sourceUrl) return false;
  if (kind === 'street' || kind === 'larry' || kind === 'takeover') return false;
  const u = isSafePublicHttpUrl(sourceUrl);
  if (!u) return false;
  if (SKIP_SOURCE_HOSTS.has(u.hostname.toLowerCase())) return false;
  if (parseGitHubRepoUrl(sourceUrl)) return true;
  // Require a non-root article path for external news/blog URLs
  return u.pathname.length > 1;
}

function unescapeHtmlAttr(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();
}

function resolveGitHubImageUrl(rawSrc: string, owner: string, repo: string, branch: string): string | null {
  const cleaned = unescapeHtmlAttr(rawSrc).replace(/^<|>$/g, '').trim();
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('#')) return null;

  if (/^https?:\/\//i.test(cleaned)) {
    // Convert github.com/o/r/blob/branch/path -> raw.githubusercontent.com/o/r/branch/path
    const blobMatch = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/blob\/([^?#]+)/i.exec(cleaned);
    if (blobMatch) {
      return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
    }
    const rawMatch = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/raw\/([^?#]+)/i.exec(cleaned);
    if (rawMatch) {
      return `https://raw.githubusercontent.com/${rawMatch[1]}/${rawMatch[2]}/${rawMatch[3]}`;
    }
    return cleaned;
  }

  if (cleaned.startsWith('//')) {
    return `https:${cleaned}`;
  }

  const rel = cleaned.replace(/^\.?\//, '');
  if (!rel || rel.includes('..')) return null;
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${rel}`;
}

export function extractReadmeImageCandidates(
  markdown: string,
  owner: string,
  repo: string,
  defaultBranch = 'HEAD',
): string[] {
  // Strip fenced code blocks so example README snippets are ignored
  const stripped = markdown.replace(/```[\s\S]*?```/g, '');
  const hits: Array<{ index: number; url: string }> = [];

  // 1) Markdown images: ![alt](url "optional title")
  const mdRe = /!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(stripped)) !== null) {
    const resolved = resolveGitHubImageUrl(m[1] || '', owner, repo, defaultBranch);
    if (resolved) hits.push({ index: m.index, url: resolved });
  }

  // 2) HTML <img ... src="..."> tags (skip explicit tiny pixel dimensions, but NEVER percentage widths like width="100%")
  const imgRe = /<img\b([^>]{1,600})>/gi;
  while ((m = imgRe.exec(stripped)) !== null) {
    const attrs = m[1] || '';
    const wMatch = /\bwidth\s*=\s*["']?(\d{1,4})(?:px)?(?=["']|\s|$)/i.exec(attrs);
    const hMatch = /\bheight\s*=\s*["']?(\d{1,4})(?:px)?(?=["']|\s|$)/i.exec(attrs);
    if (wMatch && Number(wMatch[1]) > 0 && Number(wMatch[1]) < 120) continue;
    if (hMatch && Number(hMatch[1]) > 0 && Number(hMatch[1]) < 60) continue;
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
    const rawSrc = srcMatch?.[1] || srcMatch?.[2] || srcMatch?.[3] || '';
    const resolved = resolveGitHubImageUrl(rawSrc, owner, repo, defaultBranch);
    if (resolved) hits.push({ index: m.index, url: resolved });
  }

  hits.sort((a, b) => a.index - b.index);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    if (seen.has(h.url)) continue;
    if (isBadgeOrUnusableImageUrl(h.url)) continue;
    seen.add(h.url);
    out.push(h.url);
  }
  return out;
}

export function extractSharesheetImageCandidates(html: string, pageUrl: string): string[] {
  const headChunk = html.slice(0, 96_000);
  const byKey = new Map<string, string[]>();
  const add = (key: string, raw: string) => {
    const clean = unescapeHtmlAttr(raw);
    if (!clean || clean.startsWith('data:')) return;
    try {
      const abs = new URL(clean, pageUrl).toString();
      if (isBadgeOrUnusableImageUrl(abs)) return;
      const arr = byKey.get(key) || [];
      if (!arr.includes(abs)) arr.push(abs);
      byKey.set(key, arr);
    } catch {}
  };

  const metaRe = /<meta\b([^>]{1,800})>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(headChunk)) !== null) {
    const attrs = m[1] || '';
    const keyMatch = /\b(?:property|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const valMatch = /\bcontent\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const k = (keyMatch?.[1] || keyMatch?.[2] || '').trim().toLowerCase();
    const v = (valMatch?.[1] || valMatch?.[2] || '').trim();
    if (!k || !v) continue;
    if (k === 'og:image:secure_url' || k === 'og:image' || k === 'twitter:image:src' || k === 'twitter:image') {
      add(k, v);
    }
  }

  const linkRe = /<link\b([^>]{1,600})>/gi;
  while ((m = linkRe.exec(headChunk)) !== null) {
    const attrs = m[1] || '';
    if (!/\brel\s*=\s*(?:"[^"]*\bimage_src\b[^"]*"|'[^']*\bimage_src\b[^']*')/i.test(attrs)) continue;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const v = (hrefMatch?.[1] || hrefMatch?.[2] || '').trim();
    if (v) add('image_src', v);
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const key of ['og:image:secure_url', 'og:image', 'twitter:image:src', 'twitter:image', 'image_src']) {
    for (const url of byKey.get(key) || []) {
      if (!seen.has(url)) {
        seen.add(url);
        ordered.push(url);
      }
    }
  }
  return ordered;
}

async function fetchTextCapped(
  url: string,
  headers: Record<string, string>,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ text: string; finalUrl: string } | null> {
  const fetched = await safePublicFetch(url, {
    headers: { 'User-Agent': FETCH_UA, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => null);
  if (!fetched || !fetched.res.ok) return null;
  const { res, finalUrl } = fetched;
  const reader = res.body?.getReader();
  if (!reader) {
    const text = (await res.text().catch(() => '')).slice(0, maxBytes);
    return text ? { text, finalUrl } : null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
    }
  } catch {
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), finalUrl };
}

async function probeImageSize(filePath: string): Promise<{ width: number; height: number } | null> {
  const p = Bun.spawn(
    [
      'ffprobe',
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0:s=x',
      filePath,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  if (code !== 0) return null;
  const m = /(\d+)x(\d+)/.exec(stdout.trim());
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}

async function downloadAndValidateImage(
  imageUrl: string,
  workDir: string,
  idx: number,
): Promise<{ rawPath: string; width: number; height: number } | null> {
  if (isBadgeOrUnusableImageUrl(imageUrl)) return null;
  const fetched = await safePublicFetch(imageUrl, {
    headers: {
      'User-Agent': FETCH_UA,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!fetched || !fetched.res.ok) return null;
  const res = fetched.res;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct && (ct.includes('svg') || ct.includes('text/html') || ct.includes('application/json'))) {
    return null;
  }
  const lenHeader = Number(res.headers.get('content-length') || '0');
  if (lenHeader > 8 * 1024 * 1024) return null;

  const buf = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (buf.byteLength < 4096 || buf.byteLength > 8 * 1024 * 1024) return null;

  const rawPath = join(workDir, `source-${idx}.img`);
  await writeFile(rawPath, buf);
  const dims = await probeImageSize(rawPath);
  if (!dims) return null;

  const aspect = dims.width / dims.height;
  // Quality floor: skip tiny favicons/logos/badges and extreme banner strips
  if (dims.width < 480 || dims.height < 240) return null;
  if (aspect < 0.75 || aspect > 3.5) return null;
  return { rawPath, width: dims.width, height: dims.height };
}

async function fetchGitHubReadme(owner: string, repo: string): Promise<string | null> {
  const ghToken = (process.env.GITHUB_TOKEN || '').trim();
  const apiHeaders: Record<string, string> = {
    Accept: 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
  };
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`;
  const apiRes = await fetchTextCapped(apiUrl, apiHeaders, 256 * 1024, 6_000);
  if (apiRes?.text) return apiRes.text;

  // Fallback directly to raw.githubusercontent.com if API rate-limited
  for (const name of ['README.md', 'readme.md']) {
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/HEAD/${name}`;
    const rawRes = await fetchTextCapped(rawUrl, { Accept: 'text/plain' }, 256 * 1024, 6_000);
    if (rawRes?.text) return rawRes.text;
  }
  return null;
}

export async function fetchSourceGraphic(
  sourceUrl: string,
  kind: string | undefined,
  workDir: string,
): Promise<SourceGraphicCandidate | null> {
  if (!shouldTrySourceArt(sourceUrl, kind)) return null;

  const gh = parseGitHubRepoUrl(sourceUrl);
  if (gh) {
    // 1) Try hero/banner/screenshot graphic from README.md first
    const md = await fetchGitHubReadme(gh.owner, gh.repo);
    if (md) {
      const candidates = extractReadmeImageCandidates(md, gh.owner, gh.repo, 'HEAD').slice(0, 5);
      for (let i = 0; i < candidates.length; i++) {
        const imgUrl = candidates[i]!;
        const dl = await downloadAndValidateImage(imgUrl, workDir, i);
        if (dl) {
          return {
            rawPath: dl.rawPath,
            sourceModel: 'REPO README HERO',
            imageUrl: imgUrl,
            width: dl.width,
            height: dl.height,
          };
        }
      }
    }

    // 2) Fallback: custom uploaded GitHub social preview (repository-images.githubusercontent.com)
    const repoPage = await fetchTextCapped(
      `https://github.com/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`,
      { Accept: 'text/html,application/xhtml+xml' },
      256 * 1024,
      6_000,
    );
    if (repoPage?.text) {
      const ogCandidates = extractSharesheetImageCandidates(repoPage.text, repoPage.finalUrl)
        .filter((u) => u.includes('repository-images.githubusercontent.com'))
        .slice(0, 2);
      for (let i = 0; i < ogCandidates.length; i++) {
        const imgUrl = ogCandidates[i]!;
        const dl = await downloadAndValidateImage(imgUrl, workDir, 20 + i);
        if (dl) {
          return {
            rawPath: dl.rawPath,
            sourceModel: 'REPO SOCIAL CARD',
            imageUrl: imgUrl,
            width: dl.width,
            height: dl.height,
          };
        }
      }
    }
    return null;
  }

  // External news report / blog article: fetch sharesheet og:image / twitter:image
  const page = await fetchTextCapped(
    sourceUrl,
    { Accept: 'text/html,application/xhtml+xml' },
    384 * 1024,
    6_000,
  );
  if (!page?.text) return null;

  const candidates = extractSharesheetImageCandidates(page.text, page.finalUrl).slice(0, 3);
  for (let i = 0; i < candidates.length; i++) {
    const imgUrl = candidates[i]!;
    const dl = await downloadAndValidateImage(imgUrl, workDir, 40 + i);
    if (dl) {
      return {
        rawPath: dl.rawPath,
        sourceModel: 'ARTICLE SHARESHEET',
        imageUrl: imgUrl,
        width: dl.width,
        height: dl.height,
      };
    }
  }
  return null;
}
