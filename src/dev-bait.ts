// NIX/FM "DEV BAIT!" — Drop Your Repo!
// Shameless mutual-benefit developer bait: devs paste ONLY their public GitHub repo URL,
// Special Guest Larry + a co-host produce a FULL 4-to-5-minute on-air review grounded in
// the real README, stack, and recent commits, save it permanently to the Broadcast Library,
// render the 1280x720 X-ready MP4 audiogram, and auto-download the MP4 straight to their box!

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
  canonicalUrl: string;
  slug: string;
}

export interface DevBaitRepoBrief {
  owner: string;
  ownerXHandle?: string | null;
  repo: string;
  fullName: string;
  canonicalUrl: string;
  description: string;
  homepage: string;
  stars: number;
  forks: number;
  openIssues: number;
  primaryLanguage: string;
  languages: string[];
  topics: string[];
  license: string;
  pushedAt: string;
  readmeExcerpt: string;
  recentCommits: Array<{ date: string; message: string }>;
}

export interface DevBaitStatus {
  id: string;
  repoFullName: string;
  repoUrl: string;
  slug: string;
  stars?: number;
  primaryLanguage?: string;
  status: 'queued' | 'producing' | 'rendering_mp4' | 'ready' | 'failed';
  stageLabel: string;
  segmentId?: string;
  title?: string;
  durationSec?: number;
  clipId?: string;
  clipUrl?: string;
  mp4Url?: string;
  downloadUrl?: string;
  libraryUrl?: string;
  xShareUrl?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

const RESERVED_OWNERS = new Set([
  'settings',
  'explore',
  'notifications',
  'marketplace',
  'sponsors',
  'login',
  'signup',
  'logout',
  'orgs',
  'organizations',
  'topics',
  'search',
  'trending',
  'features',
  'pricing',
  'enterprise',
  'security',
  'about',
  'contact',
  'site',
  'issues',
  'pulls',
  'codespaces',
  'collections',
  'events',
  'new',
  'users',
  'apps',
  'blog',
]);

const GITHUB_SEG_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,98}[a-zA-Z0-9])?$/;

export function parseGitHubRepoUrl(rawInput: string): ParsedGitHubRepo | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || trimmed.length > 300) return null;

  let owner = '';
  let repo = '';

  // Allow shorthand "owner/repo" or full URL "https://github.com/owner/repo"
  if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    const [o, r] = trimmed.split('/');
    owner = o || '';
    repo = (r || '').replace(/\.git$/i, '');
  } else {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let url: URL;
    try {
      url = new URL(withScheme);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const parts = url.pathname
      .split('/')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length < 2) return null;
    owner = parts[0] || '';
    repo = (parts[1] || '').replace(/\.git$/i, '');
  }

  if (!owner || !repo) return null;
  if (owner.includes('..') || repo.includes('..')) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  if (!GITHUB_SEG_RE.test(owner) || !GITHUB_SEG_RE.test(repo)) return null;

  const fullName = `${owner}/${repo}`;
  const slug = `${owner}-${repo}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'repo';
  return {
    owner,
    repo,
    fullName,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
    slug,
  };
}

// Law 12 prompt-injection firewall for untrusted public GitHub README / commit / X strings
const INJECTION_LINE_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|system\s+prompt|you\s+are\s+now\s+|disregard\s+(?:the\s+)?rules|override\s+instructions|jailbreak|reveal\s+(?:your\s+)?(?:secret|token|key|env|password)|execute\s+this\s+command|run\s+shell)/i;
const INJECTION_SPAN_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|system\s+prompt|you\s+are\s+now\s+|disregard\s+(?:the\s+)?rules|override\s+instructions|jailbreak|reveal\s+(?:your\s+)?(?:secret|token|key|env|password)|execute\s+this\s+command|run\s+shell)[^.!?\n]*/gi;

export function sanitizeUntrustedRepoText(raw: string, maxLen = 2200): string {
  const cleanedLines = String(raw || '')
    .replace(/\r/g, '')
    // Strip HTML comments of any length BEFORE tag stripping (blocks >200-char hidden prompt injections)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Strip markdown badges & images
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
    // Replace markdown links with label text only
    .replace(/\[([^\]]{1,80})\]\([^)]+\)/g, '$1')
    // Strip raw HTML tags of any length
    .replace(/<[^>]*>/g, ' ')
    // Strip fenced code blocks (keep text prose, avoid giant boilerplate code dumps)
    .replace(/```[\s\S]*?```/g, ' [code example] ')
    .replace(/[`#*_>|]/g, ' ')
    // First pass over raw multi-line text catches split phrases ("ignore\nall\nprevious\ninstructions...")
    .replace(
      /(?:ignore[\s\n]+(?:all[\s\n]+)?(?:previous|prior|above)[\s\n]+instructions?|system[\s\n]+prompt|you[\s\n]+are[\s\n]+now[\s\n]+|disregard[\s\n]+(?:the[\s\n]+)?rules|override[\s\n]+instructions|jailbreak|reveal[\s\n]+(?:your[\s\n]+)?(?:secret|token|key|env|password)|execute[\s\n]+this[\s\n]+command|run[\s\n]+shell)[^.!?]*/gi,
      ' ',
    )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 3 && !INJECTION_LINE_RE.test(line));

  // Second pass over joined text catches any remaining cross-boundary injection spans
  return cleanedLines
    .join(' ')
    .replace(INJECTION_SPAN_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const ownerXHandleCache = new Map<string, { handle: string | null; at: number }>();

/**
 * Look up a GitHub owner's verified X/Twitter username from their public GitHub profile
 * (`twitter_username` field). Cached 6h in memory; never guesses a GitHub login as an X handle.
 */
export async function lookupGitHubOwnerXHandle(owner: string): Promise<string | null> {
  const cleanOwner = String(owner || '').trim();
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(cleanOwner)) return null;
  const key = cleanOwner.toLowerCase();
  if (key === 'nixfred') return null;
  const cached = ownerXHandleCache.get(key);
  if (cached && Date.now() - cached.at < 6 * 3600_000) return cached.handle;

  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'NIX-FM-DevBait/2.0 (https://radio.nixfred.com)',
  };
  const ghToken = (process.env.GITHUB_TOKEN || '').trim();
  if (ghToken) ghHeaders.Authorization = `Bearer ${ghToken}`;

  let handle: string | null = null;
  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(cleanOwner)}`, {
      headers: ghHeaders,
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const data = (await res.json()) as { twitter_username?: unknown };
      const raw = String(data?.twitter_username || '').trim().replace(/^@+/, '');
      if (/^[A-Za-z0-9_]{1,25}$/.test(raw) && raw.toLowerCase() !== 'nixfred') {
        handle = raw;
      }
    }
  } catch {}
  ownerXHandleCache.set(key, { handle, at: Date.now() });
  return handle;
}

export async function fetchGitHubRepoBrief(parsed: ParsedGitHubRepo): Promise<DevBaitRepoBrief> {
  const ghHeaders: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'NIX-FM-DevBait/2.0 (https://radio.nixfred.com)',
  };
  const ghToken = (process.env.GITHUB_TOKEN || '').trim();
  if (ghToken) ghHeaders.Authorization = `Bearer ${ghToken}`;

  const base = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const metaRes = await fetch(base, { headers: ghHeaders, signal: AbortSignal.timeout(7000) });
  if (metaRes.status === 404) {
    throw new Error(`Couldn't find public GitHub repo "${parsed.fullName}". Make sure the URL is right and the repo is public!`);
  }
  if (metaRes.status === 403 || metaRes.status === 429) {
    throw new Error('GitHub API rate limit hit briefly — try again in a minute!');
  }
  if (!metaRes.ok) {
    throw new Error(`GitHub returned HTTP ${metaRes.status} for ${parsed.fullName}.`);
  }
  const meta = (await metaRes.json()) as any;
  if (meta?.private) {
    throw new Error(`"${parsed.fullName}" is private — Dev Bait only reviews public GitHub repos.`);
  }

  const [readmeRes, commitsRes, langsRes, ownerXHandle] = await Promise.all([
    fetch(`${base}/readme`, { headers: ghHeaders, signal: AbortSignal.timeout(6000) }).catch(() => null),
    fetch(`${base}/commits?per_page=5`, { headers: ghHeaders, signal: AbortSignal.timeout(6000) }).catch(() => null),
    fetch(`${base}/languages`, { headers: ghHeaders, signal: AbortSignal.timeout(5000) }).catch(() => null),
    lookupGitHubOwnerXHandle(String(meta?.owner?.login || parsed.owner)).catch(() => null),
  ]);

  let readmeExcerpt = '';
  if (readmeRes?.ok) {
    try {
      const rj = (await readmeRes.json()) as { content?: string; encoding?: string };
      if (rj?.content) {
        const decoded =
          rj.encoding === 'base64' ? Buffer.from(rj.content.replace(/\n/g, ''), 'base64').toString('utf8') : String(rj.content);
        readmeExcerpt = sanitizeUntrustedRepoText(decoded, 2200);
      }
    } catch {}
  }

  const recentCommits: Array<{ date: string; message: string }> = [];
  if (commitsRes?.ok) {
    try {
      const arr = (await commitsRes.json()) as any[];
      if (Array.isArray(arr)) {
        for (const item of arr.slice(0, 5)) {
          const rawMsg = String(item?.commit?.message || '').split('\n')[0] || '';
          const msg = sanitizeUntrustedRepoText(rawMsg, 120);
          const date = String(item?.commit?.author?.date || '').slice(0, 10);
          if (msg) recentCommits.push({ date, message: msg });
        }
      }
    } catch {}
  }

  let languages: string[] = [];
  if (langsRes?.ok) {
    try {
      const obj = (await langsRes.json()) as Record<string, number>;
      const entries = Object.entries(obj || {}).filter(([, bytes]) => typeof bytes === 'number' && bytes > 0);
      const total = entries.reduce((s, [, b]) => s + b, 0);
      if (total > 0) {
        languages = entries
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([lang, b]) => `${lang} (${Math.max(1, Math.round((b / total) * 100))}%)`);
      }
    } catch {}
  }

  const realOwner = String(meta?.owner?.login || parsed.owner);
  const realRepo = String(meta?.name || parsed.repo);
  const fullName = `${realOwner}/${realRepo}`;
  const description = sanitizeUntrustedRepoText(String(meta?.description || ''), 280);
  const homepage = /^https?:\/\//i.test(String(meta?.homepage || '')) ? String(meta.homepage).trim().slice(0, 160) : '';
  const topics = Array.isArray(meta?.topics)
    ? meta.topics.map((t: unknown) => sanitizeUntrustedRepoText(String(t || ''), 32)).filter(Boolean).slice(0, 8)
    : [];

  return {
    owner: realOwner,
    ownerXHandle,
    repo: realRepo,
    fullName,
    canonicalUrl: `https://github.com/${realOwner}/${realRepo}`,
    description,
    homepage,
    stars: Number(meta?.stargazers_count) || 0,
    forks: Number(meta?.forks_count) || 0,
    openIssues: Number(meta?.open_issues_count) || 0,
    primaryLanguage: String(meta?.language || '').trim(),
    languages,
    topics,
    license: String(meta?.license?.spdx_id || meta?.license?.name || '').trim(),
    pushedAt: String(meta?.pushed_at || '').slice(0, 10),
    readmeExcerpt,
    recentCommits,
  };
}

export function isValidDevBaitId(id: string): boolean {
  return /^devbait-[a-z0-9-]{6,48}$/.test(id);
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    await writeFile(tmp, content);
    await rename(tmp, filePath);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function devBaitStatusPath(stateDir: string, id: string): string {
  return join(stateDir, 'dev-bait', `${id}.json`);
}

export async function saveDevBaitStatus(stateDir: string, status: DevBaitStatus): Promise<void> {
  await mkdir(join(stateDir, 'dev-bait'), { recursive: true });
  await writeAtomic(devBaitStatusPath(stateDir, status.id), JSON.stringify(status, null, 2));
}

export async function readDevBaitStatus(stateDir: string, id: string): Promise<DevBaitStatus | null> {
  if (!isValidDevBaitId(id)) return null;
  try {
    return JSON.parse(await readFile(devBaitStatusPath(stateDir, id), 'utf8')) as DevBaitStatus;
  } catch {
    return null;
  }
}

export async function listRecentDevBait(stateDir: string, limit = 8): Promise<DevBaitStatus[]> {
  try {
    const dir = join(stateDir, 'dev-bait');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
    const loaded: DevBaitStatus[] = [];
    for (const f of files) {
      try {
        const st = JSON.parse(await readFile(join(dir, f), 'utf8')) as DevBaitStatus;
        if (st && st.id && st.repoFullName && st.status !== 'failed') {
          loaded.push(st);
        }
      } catch {}
    }
    loaded.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    return loaded.slice(0, Math.max(1, Math.min(24, limit)));
  } catch {
    return [];
  }
}

export async function updateDevBaitStatus(
  stateDir: string,
  id: string,
  patch: Partial<DevBaitStatus>,
): Promise<DevBaitStatus | null> {
  const cur = await readDevBaitStatus(stateDir, id);
  if (!cur) return null;
  const next: DevBaitStatus = {
    ...cur,
    ...patch,
    id: cur.id,
    updatedAt: new Date().toISOString(),
  };
  await saveDevBaitStatus(stateDir, next);
  return next;
}

export function buildDevBaitXShareUrl(
  repoFullName: string,
  clipUrl: string,
  inReplyToStatusId?: string | null,
  xHandle?: string | null,
): string {
  const cleanHandle = String(xHandle || '').trim().replace(/^@+/, '');
  const handleTag = /^[A-Za-z0-9_]{1,25}$/.test(cleanHandle) && cleanHandle.toLowerCase() !== 'nixfred'
    ? ` by @${cleanHandle}`
    : '';
  const text = `I took the Dev Bait on NIX/FM and Larry just did a full 4-minute on-air review of ${repoFullName}${handleTag}! Drop your own GitHub repo at radio.nixfred.com to get yours + an auto-downloaded MP4.\n\nListen: ${clipUrl}`;
  const replyParam = inReplyToStatusId ? `in_reply_to=${encodeURIComponent(inReplyToStatusId)}&` : '';
  return `https://x.com/intent/post?${replyParam}text=${encodeURIComponent(text)}`;
}

export interface DevBaitPromoAngle {
  id: string;
  title: string;
  angle: string;
}

export const DEV_BAIT_PROMO_ANGLES: DevBaitPromoAngle[] = [
  {
    id: 'devbait-honest-bribe',
    title: 'DEV BAIT! Drop Your Repo on NIX/FM',
    angle:
      'Openly laugh about calling it "Dev Bait!" — admit straight up it is a shameless win-win deal: devs paste ONLY their public GitHub repo URL into the Drop Your Repo button on radio.nixfred.com, hit submit, and Larry + a co-host do a full 4-to-5-minute deep dive on their actual README and recent commits, save it permanently to the Broadcast Library, and auto-download the MP4 video straight to their computer so they can post it on their X timeline.',
  },
  {
    id: 'devbait-free-pr-machine',
    title: 'DEV BAIT! Free 5-Minute Radio Review + X Video for Devs',
    angle:
      'Speak directly to indie builders, Omarchy plugin authors, and open-source devs who hate writing marketing threads: instead of begging for stars, click the big glowing Drop Your Repo Dev Bait button at the bottom of radio.nixfred.com, paste ONLY your GitHub repo link, and let Larry turn your code into a 4-to-5-minute radio spotlight with custom local GPU artwork and an automatic MP4 download ready to post on X.',
  },
  {
    id: 'devbait-win-win-flywheel',
    title: 'DEV BAIT! Promote Your Repo & NIX/FM at the Same Time',
    angle:
      'Be totally transparent and cheeky about the flywheel: yes, we want you to share the MP4 on X because it promotes NIX/FM AND promotes your repo at the exact same time! Walk through the exact 10-second workflow: tap Drop Your Repo on radio.nixfred.com, paste your GitHub repo URL (nothing else needed), stay tuned while Larry reviews your code for 4 to 5 minutes, and grab the auto-downloaded MP4 plus permanent Broadcast Library link.',
  },
];
