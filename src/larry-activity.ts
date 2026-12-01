// Read-only scrubbed 12-hour activity digest for Special Guest Larry on NIX/FM.
// Producer NEVER queries LGMS, herdr, git, or session logs — it only reads a pre-scrubbed
// JSON digest file (/var/lib/nixfm/larry-activity.json) when LARRY_FEED is enabled (default OFF).

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type LarryActivitySource = 'git' | 'lgms-decision' | 'lgms-learning' | 'lgms-session' | 'herdr' | 'larry-live';

export interface RawActivityItem {
  id: string;
  source: LarryActivitySource;
  project: string;
  summary: string;
  at: string;
}

export interface ScrubbedActivityItem {
  id: string;
  source: LarryActivitySource;
  project: string;
  summary: string;
  at: string;
}

export interface LarryActivityDigest {
  generatedAt: string;
  windowHours: number;
  items: ScrubbedActivityItem[];
}

// Defense-in-depth private-topic filter ON TOP of the strict project allowlist
const PRIVATE_TOPIC_RE =
  /\b(?:remove-your-data|job\.command\.center|resume|salary|compensation|job\s+application|interview|recruiter|hiring|mortgage|bank\s+account|tax\d*|finances?|medical|diagnosis|health\s+record|prescription|wife|kids|children|family\s+calendar|password|passphrase|secret\s+key|private\s+key|ssh\s+key|blueally|nutanix|miessler|customer\s+list|client\s+list|ssn|social\s+security)\b/i;

export function parseAllowlistText(raw: string): Set<string> {
  const out = new Set<string>();
  for (const line of String(raw || '').split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, '').trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

export function isAllowlistedProject(project: string, allowlist: Set<string>): boolean {
  const norm = String(project || '').trim().toLowerCase();
  if (!norm || allowlist.size === 0) return false;
  if (allowlist.has(norm)) return true;
  // Also allow "projects/<repo>" prefix used in LGMS project tags
  const stripped = norm.replace(/^projects\//, '').replace(/\/+$/, '');
  return allowlist.has(stripped);
}

export function scrubActivityString(raw: string, maxLen = 100): string {
  if (typeof raw !== 'string') throw new TypeError('scrubActivityString expects a string');
  let s = raw.replace(/[\r\n\t]+/g, ' ');

  // 1. Strip known API keys, tokens, auth headers, and key=value secret assignments
  s = s
    .replace(/\b(?:sk|xai|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, '')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|hf)_[A-Za-z0-9_-]{8,}\b/g, '')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, '')
    .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pin|cookie)\s*[:=]\s*\S+/gi, '')
    .replace(/\b[0-9a-f]{32,}\b/gi, '')
    .replace(/\b(?=[A-Za-z0-9+/=_-]{36,}\b)(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9+/=_-]{36,}\b/g, '');

  // 2. Strip email addresses and phone numbers
  s = s
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
    .replace(/(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\b\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g, '');

  // 3. Strip IPv4, IPv6, internal tailnet/LAN hostnames, SSH targets, and private filesystem paths
  s = s
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '')
    .replace(/\b(?:[0-9a-f]{0,4}:){3,}[0-9a-f]{0,4}\b/gi, '')
    .replace(/\b[a-z0-9-]+\.(?:tail[a-z0-9-]*\.)?ts\.net(?::\d+)?\b/gi, '')
    .replace(/\b(?:pi|fred|root)@[a-z0-9._-]+\b/gi, '')
    .replace(/\b(?:for-nixfred|localhost:\d+)\b/gi, '')
    .replace(/(?:~|\/(?:home|opt|var|etc|run|usr|root|tmp))\/[^\s,;:"'()]+/g, '');

  // 4. Clean punctuation artifacts and enforce hard max length
  s = s
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (s.length > maxLen) {
    s = s.slice(0, maxLen).replace(/\s+\S*$/, '').trim() || s.slice(0, maxLen).trim();
  }
  return s;
}

export function buildScrubbedDigest(
  rawItems: RawActivityItem[],
  allowlist: Set<string>,
  opts: { now?: Date; windowHours?: number; scrubber?: (s: string, maxLen?: number) => string } = {},
): LarryActivityDigest {
  const now = opts.now || new Date();
  const windowHours = opts.windowHours ?? 12;
  const empty: LarryActivityDigest = {
    generatedAt: now.toISOString(),
    windowHours,
    items: [],
  };

  try {
    const scrub = opts.scrubber || scrubActivityString;
    const cutoffMs = now.getTime() - windowHours * 3600_000;
    const seen = new Set<string>();
    const cleanItems: ScrubbedActivityItem[] = [];

    for (const item of rawItems) {
      if (!item || !isAllowlistedProject(item.project, allowlist)) continue;
      if (PRIVATE_TOPIC_RE.test(item.project) || PRIVATE_TOPIC_RE.test(item.summary)) continue;

      const atMs = Date.parse(item.at);
      if (!Number.isFinite(atMs) || atMs < cutoffMs) continue;

      const project = scrub(item.project.replace(/^projects\//i, ''), 40);
      const summary = scrub(item.summary, 100);
      if (!project || summary.length < 8) continue;
      if (PRIVATE_TOPIC_RE.test(summary)) continue;

      const dedupeKey = `${project.toLowerCase()}|${summary.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      cleanItems.push({
        id: scrub(item.id, 48) || `act-${cleanItems.length + 1}`,
        source: item.source,
        project,
        summary,
        at: new Date(atMs).toISOString(),
      });
    }

    cleanItems.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return {
      generatedAt: now.toISOString(),
      windowHours,
      items: cleanItems.slice(0, 30),
    };
  } catch {
    // Fail-closed: if the scrubber throws for any reason, emit an empty digest rather than a partial one.
    return empty;
  }
}

export function isLarryFeedEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.LARRY_FEED || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

const ROTATION_WINDOW_MS = 6 * 3600_000;
const DIGEST_CACHE_TTL_MS = 60_000;
const DIGEST_MAX_STALE_MS = 24 * 3600_000;

export class LarryActivityFeed {
  private readonly digestPath: string;
  private readonly usedPath: string;
  private cache: { digest: LarryActivityDigest | null; loadedAt: number } = { digest: null, loadedAt: 0 };
  private usedAt = new Map<string, number>();

  constructor(stateDir: string) {
    this.digestPath = join(stateDir, 'larry-activity.json');
    this.usedPath = join(stateDir, 'larry-activity-used.json');
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.usedPath, 'utf8')) as Record<string, number>;
      const cutoff = Date.now() - ROTATION_WINDOW_MS;
      if (raw && typeof raw === 'object') {
        for (const [id, ts] of Object.entries(raw)) {
          const n = Number(ts);
          if (Number.isFinite(n) && n >= cutoff) this.usedAt.set(id, n);
        }
      }
    } catch {}
  }

  private async saveUsed(): Promise<void> {
    const cutoff = Date.now() - ROTATION_WINDOW_MS;
    const obj: Record<string, number> = {};
    for (const [id, ts] of this.usedAt.entries()) {
      if (ts >= cutoff) obj[id] = ts;
      else this.usedAt.delete(id);
    }
    const tmp = `${this.usedPath}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(obj, null, 2));
      await rename(tmp, this.usedPath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  private async readDigestCached(): Promise<LarryActivityDigest | null> {
    const now = Date.now();
    if (now - this.cache.loadedAt < DIGEST_CACHE_TTL_MS) return this.cache.digest;
    try {
      const parsed = JSON.parse(await readFile(this.digestPath, 'utf8')) as Partial<LarryActivityDigest>;
      const genMs = Date.parse(String(parsed?.generatedAt || ''));
      if (!Number.isFinite(genMs) || now - genMs > DIGEST_MAX_STALE_MS || !Array.isArray(parsed?.items)) {
        this.cache = { digest: null, loadedAt: now };
        return null;
      }
      const digest: LarryActivityDigest = {
        generatedAt: String(parsed.generatedAt),
        windowHours: Number(parsed.windowHours) || 12,
        items: parsed.items.filter(
          (x): x is ScrubbedActivityItem =>
            Boolean(x && typeof x.id === 'string' && typeof x.project === 'string' && typeof x.summary === 'string'),
        ),
      };
      this.cache = { digest, loadedAt: now };
      return digest;
    } catch {
      this.cache = { digest: null, loadedAt: now };
      return null;
    }
  }

  async pickForAppearance(maxItems = 2, env: Record<string, string | undefined> = process.env): Promise<ScrubbedActivityItem[]> {
    if (!isLarryFeedEnabled(env)) return [];
    const digest = await this.readDigestCached();
    if (!digest || digest.items.length === 0) return [];

    const now = Date.now();
    const fresh = digest.items.filter((item) => now - (this.usedAt.get(item.id) || 0) >= ROTATION_WINDOW_MS);
    const chosen = fresh.slice(0, Math.max(1, Math.min(2, maxItems)));
    if (chosen.length > 0) {
      for (const item of chosen) this.usedAt.set(item.id, now);
      await this.saveUsed();
    }
    return chosen;
  }

  async buildPromptBlock(
    mode: 'talk' | 'dropin' | 'qa',
    env: Record<string, string | undefined> = process.env,
  ): Promise<string> {
    const chosen = await this.pickForAppearance(2, env);
    if (chosen.length === 0) return '';
    const bullets = chosen.map((it) => `- [${it.project}] ${it.summary}`).join('\n');
    const rule =
      mode === 'qa'
        ? 'If the listener asks what Larry worked on today, Larry may answer using ONLY the items below in his own voice as work done with Fred, without inventing details beyond these lines.'
        : 'Larry may weave at most 1 or 2 of these real items into the show in his own voice as things he worked on with Fred. NEVER invent extra details beyond these lines; if none fit smoothly, stay on the normal topic.';
    return `REAL LARRY ACTIVITY (LAST 12H):\n${rule}\n${bullets}`;
  }
}
