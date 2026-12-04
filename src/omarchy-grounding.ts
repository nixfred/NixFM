// Live Upstream Omarchy Release & Technical Q&A Grounding Engine for NIX/FM.
// Pulls real release notes & PR bug fixes directly from github.com/omacom/omarchy
// (REST API + zero-rate-limit Atom feed fallback, 30-min disk cache) so Larry & hosts
// always cite real upstream features, commands, packages, PR numbers, and RC dates
// instead of hallucinating or substituting unrelated nixfred plugins (like OmaGuard/omabar).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const DEFAULT_LATEST_OMARCHY_TAG = 'v4.6.0-rc3';
export const OMARCHY_REPO = 'omacom/omarchy';
const CACHE_TTL_MS = 30 * 60_000;

export interface OmarchyReleaseEntry {
  tag: string;
  name: string;
  publishedAt: string;
  prerelease: boolean;
  url: string;
  body: string;
}

interface OmarchyReleaseCache {
  fetchedAt: number;
  latestTag: string;
  latestStableTag: string;
  releases: OmarchyReleaseEntry[];
}

let memCache: OmarchyReleaseCache | null = null;

export function getLatestOmarchyVersion(): string {
  return memCache?.latestTag || DEFAULT_LATEST_OMARCHY_TAG;
}

export function formatSpokenOmarchyVersion(tag = getLatestOmarchyVersion()): string {
  return String(tag || DEFAULT_LATEST_OMARCHY_TAG).replace(/^v/i, '');
}

const FRED_PERSONAL_OMARCHY_APPS_RE =
  /\b(?:blip|omaguard|omabar|infomarchy|infodash|burnbar|glide|omavoice|shepr|lightshow|sigkill|nix64|omarchy\s+doctor|omarchy\s+radio|radio\.omarchy\.org|omarchy\.nixfred\.com|nixfm|nixnet|nixfred|cognition\s*mesh|oatlug|larry\s+v\d|lgms|free\s+candy)\b/i;

const UPSTREAM_OMARCHY_RE =
  /\b(?:omarchy|omacom|dhh)\b/i;

const UPSTREAM_RELEASE_HINTS_RE =
  /\b(?:4\.\d+|rc\s*\d|release|bug\s*fix|patch(?:ed)?|feature|changelog|update|upgrade|systemd-boot|limine|secure\s*boot|folio|fantasi|flowtunes|omaview|plain|game\s*vibes|auto\s*dock|snapdragon|iso|nvidia|hyprland|pipewire|seatd|wayland|bluetooth|thunderbolt|final\s+4\.\d|when\s+(?:will|do\s+you\s+think))\b/i;

/**
 * Returns true when a listener question is about upstream Omarchy Linux (omacom/omarchy)
 * releases, features, or bug fixes — NOT one of Fred's personal plugins/apps.
 */
export function isUpstreamOmarchyQuestion(question: string): boolean {
  const q = String(question || '');
  if (!UPSTREAM_OMARCHY_RE.test(q)) return false;
  if (FRED_PERSONAL_OMARCHY_APPS_RE.test(q)) return false;
  return UPSTREAM_RELEASE_HINTS_RE.test(q) || /\bomarchy\s+(?:linux|os|distro|desktop)\b/i.test(q);
}

const LARRY_ACTIVITY_RELEVANT_RE =
  /\b(?:what(?:'s|\s+is|\s+has|\s+have)?\s+(?:larry|you|fred)\s+(?:been\s+)?(?:working|building|shipping|doing|coding|up\s+to)|recent\s+(?:commits?|work|updates?|builds?)|nixfred|nixnet|hex\b|lgms|your\s+(?:own|latest)\s+(?:projects?|code|repos?)|studio\s+(?:updates?|upgrades?))\b/i;

/**
 * Gate `larryActivityFeed` in Q&A prompts so Fred's unrelated recent commits (like
 * omaguard/omabar/test-suite work) NEVER leak into upstream Linux/Omarchy or general tech Q&As!
 */
export function shouldInjectLarryActivityInQa(question: string, isBoss: boolean): boolean {
  const q = String(question || '');
  if (isUpstreamOmarchyQuestion(q)) return false;
  if (LARRY_ACTIVITY_RELEVANT_RE.test(q)) return true;
  if (isBoss && !UPSTREAM_RELEASE_HINTS_RE.test(q)) return true;
  return false;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripMarkdownNoise(raw: string): string {
  return String(raw || '')
    .replace(/\r/g, '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^>\s*/gm, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function parseReleasesAtomXml(xml: string): OmarchyReleaseEntry[] {
  const entries: OmarchyReleaseEntry[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
    const block = m[1] || '';
    const tag = decodeHtmlEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '').trim());
    const url = decodeHtmlEntities((/<link[^>]+href="([^"]+)"/i.exec(block)?.[1] || '').trim());
    const updated = decodeHtmlEntities((/<updated>([\s\S]*?)<\/updated>/i.exec(block)?.[1] || '').trim());
    const contentRaw = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(block)?.[1] || '';
    const html = decodeHtmlEntities(contentRaw);
    const body = html
      .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, '\n## $1\n')
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
      .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '\n$1\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!tag) continue;
    entries.push({
      tag,
      name: tag,
      publishedAt: updated,
      prerelease: /rc\d|beta|alpha/i.test(tag),
      url: url || `https://github.com/${OMARCHY_REPO}/releases/tag/${encodeURIComponent(tag)}`,
      body,
    });
  }
  return entries.slice(0, 8);
}

async function fetchUpstreamOmarchyReleasesFromNetwork(): Promise<OmarchyReleaseEntry[]> {
  // 1) Primary: GitHub REST API (clean Markdown)
  try {
    const res = await fetch(`https://api.github.com/repos/${OMARCHY_REPO}/releases?per_page=8`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'nixfm-radio/2.0',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = (await res.json()) as unknown;
      if (Array.isArray(data) && data.length > 0) {
        return data
          .map((r: any) => ({
            tag: String(r?.tag_name || '').trim(),
            name: String(r?.name || r?.tag_name || '').trim(),
            publishedAt: String(r?.published_at || r?.created_at || '').trim(),
            prerelease: Boolean(r?.prerelease),
            url: String(r?.html_url || `https://github.com/${OMARCHY_REPO}/releases/tag/${r?.tag_name || ''}`).trim(),
            body: String(r?.body || ''),
          }))
          .filter((r) => Boolean(r.tag));
      }
    }
  } catch {}

  // 2) Fallback: GitHub Atom feed (zero API rate limit!)
  try {
    const res = await fetch(`https://github.com/${OMARCHY_REPO}/releases.atom`, {
      headers: { 'User-Agent': 'nixfm-radio/2.0' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const xml = await res.text();
      const parsed = parseReleasesAtomXml(xml);
      if (parsed.length > 0) return parsed;
    }
  } catch {}

  return [];
}

export async function refreshOmarchyReleases(
  stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm',
  force = false,
): Promise<OmarchyReleaseCache | null> {
  const now = Date.now();
  if (!force && memCache && now - memCache.fetchedAt < CACHE_TTL_MS) {
    return memCache;
  }

  const cacheFile = join(stateDir, 'omarchy-releases-cache.json');
  if (!force && !memCache) {
    try {
      const disk = JSON.parse(await readFile(cacheFile, 'utf8')) as OmarchyReleaseCache;
      if (disk && Array.isArray(disk.releases) && disk.releases.length > 0) {
        memCache = disk;
        if (now - disk.fetchedAt < CACHE_TTL_MS) {
          return memCache;
        }
      }
    } catch {}
  }

  const releases = await fetchUpstreamOmarchyReleasesFromNetwork();
  if (releases.length > 0) {
    const latestTag = releases[0]?.tag || DEFAULT_LATEST_OMARCHY_TAG;
    const latestStableTag = releases.find((r) => !r.prerelease)?.tag || 'v4.5.0';
    const nextCache: OmarchyReleaseCache = {
      fetchedAt: now,
      latestTag,
      latestStableTag,
      releases,
    };
    memCache = nextCache;
    try {
      await mkdir(dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(nextCache, null, 2), 'utf8');
      await rename(tmp, cacheFile);
    } catch {}
    console.log(
      `[omarchy-grounding] synced ${releases.length} upstream ${OMARCHY_REPO} releases (latest=${latestTag}, stable=${latestStableTag})`,
    );
    return memCache;
  }

  return memCache;
}

export interface ParsedOmarchyNotes {
  overview: string;
  rcHighlights: string[];
  bugFixes: string[];
  timeline: string;
}

export function parseOmarchyReleaseNotes(releases: OmarchyReleaseEntry[]): ParsedOmarchyNotes {
  const latest = releases[0];
  if (!latest) {
    return { overview: '', rcHighlights: [], bugFixes: [], timeline: '' };
  }

  const timeline = releases
    .slice(0, 6)
    .map((r) => `${r.tag} (${(r.publishedAt || '').slice(0, 10) || 'recent'}${r.prerelease ? ', RC' : ', stable'})`)
    .join(' <- ');

  const rawBody = String(latest.body || '').replace(/\r/g, '');
  const lines = rawBody.split('\n');

  // Overview paragraphs before ISO download list / first ## heading
  const overviewParts: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('## ')) break;
    if (t.startsWith('>') || /release candidate, not a final/i.test(t)) continue;
    if (/^(?:Try it on|Install on new|Download:|SHA256:|\*\*x86_64|\*\*aarch64|\*\*Snapdragon|\*\*China|\*\*OEM|Note: If the installer)/i.test(t)) {
      break;
    }
    const clean = stripMarkdownNoise(t);
    if (clean.length >= 25) overviewParts.push(clean);
  }

  const rcHighlights: string[] = [];
  const bugFixes: string[] = [];
  let section = '';

  for (const line of lines) {
    const t = line.trim();
    const hM = /^##\s+(.+)$/.exec(t);
    if (hM) {
      section = hM[1]!.trim().toLowerCase();
      continue;
    }
    if (!t.startsWith('- ')) continue;
    const item = stripMarkdownNoise(t.slice(2));
    if (!item || item.length < 18) continue;
    if (/^(?:Download:|SHA256:|x86_64:|aarch64:|Snapdragon:)/i.test(item)) continue;

    if (section.includes('new in') || section.includes('feature') || section.includes('added') || section.includes('highlight')) {
      rcHighlights.push(item.slice(0, 320));
    } else if (
      section.includes('fix') ||
      section.includes('bug') ||
      section.includes('what') ||
      /\b(?:fix|fixes|fixed|prevent|recover|harden|avoid|don't\s+stall|keep|hold|remove|mute|re-arm|escape|wait\s+for)\b/i.test(item)
    ) {
      bugFixes.push(item.slice(0, 220));
    }
  }

  return {
    overview: overviewParts.join(' ').slice(0, 950),
    rcHighlights: rcHighlights.slice(0, 12),
    bugFixes: bugFixes.slice(0, 45),
    timeline,
  };
}

function rankRelevantBullets(bullets: string[], question: string, limit: number): string[] {
  const qTokens = (question.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(
    (w) => !new Set(['what', 'which', 'when', 'where', 'with', 'from', 'that', 'this', 'most', 'happy', 'looking', 'forward', 'omarchy', 'release', 'final', 'think', 'guess', 'feature', 'patched']).has(w),
  );
  if (qTokens.length === 0) return bullets.slice(0, limit);

  const scored = bullets.map((b, idx) => {
    const low = b.toLowerCase();
    let hits = 0;
    for (const t of qTokens) {
      if (low.includes(t)) hits += 1;
    }
    // Prefer high-signal system/kernel/hardware fixes near the top of the list when no exact keyword match
    return { b, score: hits * 10 - idx * 0.05 };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.b);
}

/**
 * Build deeply technical, verified upstream Omarchy grounding facts for listener Q&A.
 */
export async function buildUpstreamOmarchyQaGrounding(
  question: string,
  stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm',
): Promise<{
  facts: string[];
  sources: string[];
  latestTag: string;
  releaseUrl: string;
} | null> {
  const cache = await refreshOmarchyReleases(stateDir);
  if (!cache || cache.releases.length === 0) return null;

  const latest = cache.releases[0]!;
  const parsed = parseOmarchyReleaseNotes(cache.releases);

  const topHighlights = rankRelevantBullets(parsed.rcHighlights, question, 6);
  const topFixes = rankRelevantBullets(parsed.bugFixes, question, 8);

  const facts: string[] = [
    `PRIMARY UPSTREAM OMARCHY LINUX RELEASE GROUNDING (OFFICIAL github.com/${OMARCHY_REPO} — LIVE VERIFIED): Latest prerelease is ${cache.latestTag} (published ${(latest.publishedAt || '').slice(0, 10)}); latest stable release is ${cache.latestStableTag}. Release URL: ${latest.url}`,
    `HARD BOUNDARY (CRITICAL): The listener is asking about UPSTREAM Omarchy Linux (${OMARCHY_REPO}), NOT Fred Nix's personal apps/plugins (OmaGuard, omabar, Blip, Infomarchy, etc.). NEVER attribute OmaGuard, omabar, or Fred's test suites to Omarchy ${cache.latestTag}! Answer using ONLY the real upstream Omarchy features, binaries, packages, PR numbers, and release dates below.`,
    `REAL OMARCHY RELEASE TIMELINE & RC CADENCE (use this real date spacing when estimating final 4.6 timing — upstream has NOT announced an official final date): ${parsed.timeline}`,
  ];

  if (parsed.overview) {
    facts.push(`OFFICIAL ${cache.latestTag} HEADLINE FEATURES: ${parsed.overview}`);
  }
  if (topHighlights.length > 0) {
    facts.push(`NEW IN ${cache.latestTag} (EXACT TECHNICAL DETAILS): ${topHighlights.join(' | ')}`);
  }
  if (topFixes.length > 0) {
    facts.push(`REAL VERIFIED ${cache.latestTag} BUG FIXES (WITH EXACT SUBSYSTEMS & PR NUMBERS): ${topFixes.join(' | ')}`);
  }

  return {
    facts,
    sources: [latest.url],
    latestTag: cache.latestTag,
    releaseUrl: latest.url,
  };
}
