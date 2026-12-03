import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Persistent Long-Term Memory of Verified Fred Comments for NIX/FM Hosts.
 *
 * Unlike public listener Q&A (which StudioLoreJournal intentionally skips so
 * random public callers don't pollute host memory), verified Fred comments
 * (Studio Line Q&A, verified @nixfred YouTube comments, Fred voice call-ins,
 * and Studio Mode live banners) are persisted long-term in
 * `${STATE_DIR}/fred-memory.jsonl` with optional local Ollama embeddings
 * (`nomic-embed-text`) + keyword fallback.
 *
 * Every host (and Larry) receives both Fred's most recent comments AND the top
 * semantically related past comments so they remember what Fred said earlier
 * today, yesterday, or weeks ago.
 */

export type FredMemorySource = 'studio-line' | 'youtube-verified' | 'studio-banner' | 'voice-call';

export interface FredMemoryEntry {
  id: string;
  at: string;
  source: FredMemorySource;
  comment: string;
  urls: string[];
  hosts?: string[];
  replySummary?: string;
  vec?: number[];
}

export interface FredMemoryRecallOptions {
  ollamaUrl?: string;
  embedModel?: string;
  recentLimit?: number;
  relatedLimit?: number;
  now?: Date;
}

const MAX_STORED_ENTRIES = 500;

function scrubForPublicBroadcastMemory(raw: string): string {
  return String(raw || '')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[redacted]')
    .replace(/\b(?:10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private-ip]')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private-ip]')
    .replace(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private-ip]')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPublicUrls(text: string): string[] {
  const matches = text.match(/\b(?:https?:\/\/[^\s"'<>()]+|github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/gi) || [];
  const clean = matches.map((u) => u.replace(/[.,!?;:]+$/, ''));
  return Array.from(new Set(clean)).slice(0, 5);
}

function tokenize(text: string): string[] {
  const STOP = new Set([
    'this', 'that', 'with', 'from', 'have', 'what', 'when', 'where', 'which', 'about', 'just',
    'they', 'them', 'their', 'there', 'here', 'your', 'would', 'could', 'should', 'really',
    'very', 'some', 'thanks', 'listening', 'guys', 'larry', 'fred', 'tell', 'like', 'know',
  ]);
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{2,}/g) || []).filter((w) => !STOP.has(w));
}

function cosine(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

async function embedViaOllama(text: string, ollamaUrl?: string, embedModel = 'nomic-embed-text'): Promise<number[]> {
  if (!ollamaUrl || !text.trim()) return [];
  try {
    const res = await fetch(`${ollamaUrl.replace(/\/+$/, '')}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: embedModel, prompt: text.slice(0, 800) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { embedding?: number[] };
    return Array.isArray(data?.embedding) ? data.embedding : [];
  } catch {
    return [];
  }
}

export function formatRelativeAge(iso: string, now = new Date()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'earlier';
  const diffSec = Math.max(0, Math.floor((now.getTime() - ms) / 1000));
  if (diffSec < 90) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return iso.slice(0, 10);
}

export class FredLongTermMemory {
  private readonly filePath: string;
  private entries: FredMemoryEntry[] = [];
  private lastMtimeMs = 0;

  constructor(stateDir: string) {
    this.filePath = join(stateDir, 'fred-memory.jsonl');
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed: FredMemoryEntry[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as FredMemoryEntry;
          if (obj && typeof obj.comment === 'string' && obj.comment.trim()) {
            parsed.push(obj);
          }
        } catch {}
      }
      this.entries = parsed.slice(-MAX_STORED_ENTRIES);
    } catch {
      this.entries = [];
    }
  }

  /** Reload from disk if another process (e.g. server.ts posting a banner) appended new entries. */
  async refreshFromDisk(): Promise<void> {
    try {
      const { stat } = await import('node:fs/promises');
      const st = await stat(this.filePath);
      if (st.mtimeMs !== this.lastMtimeMs) {
        await this.load();
        this.lastMtimeMs = st.mtimeMs;
      }
    } catch {}
  }

  count(): number {
    return this.entries.length;
  }

  all(): FredMemoryEntry[] {
    return [...this.entries];
  }

  async record(
    input: {
      source: FredMemorySource;
      comment: string;
      urls?: string[];
      hosts?: string[];
      replySummary?: string;
      at?: string;
    },
    opts?: { ollamaUrl?: string; embedModel?: string },
  ): Promise<FredMemoryEntry | null> {
    const cleanComment = scrubForPublicBroadcastMemory(input.comment).slice(0, 420);
    if (cleanComment.length < 2) return null;

    await this.refreshFromDisk();

    const cleanReply = input.replySummary
      ? scrubForPublicBroadcastMemory(input.replySummary).slice(0, 260)
      : undefined;
    const urls = Array.from(
      new Set([...(input.urls || []), ...extractPublicUrls(cleanComment)].map((u) => u.trim()).filter(Boolean)),
    ).slice(0, 5);

    // Avoid exact duplicate back-to-back writes within 30 seconds
    const last = this.entries[this.entries.length - 1];
    if (last && last.comment.toLowerCase() === cleanComment.toLowerCase()) {
      const dt = Math.abs(Date.now() - (Date.parse(last.at) || 0));
      if (dt < 30_000) return last;
    }

    const embedText = [cleanComment, urls.join(' '), cleanReply || ''].filter(Boolean).join(' — ');
    const vec = await embedViaOllama(embedText, opts?.ollamaUrl, opts?.embedModel);

    const entry: FredMemoryEntry = {
      id: `fm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: input.at || new Date().toISOString(),
      source: input.source,
      comment: cleanComment,
      urls,
      ...(input.hosts && input.hosts.length ? { hosts: input.hosts.slice(0, 3) } : {}),
      ...(cleanReply ? { replySummary: cleanReply } : {}),
      ...(vec.length > 0 ? { vec } : {}),
    };

    this.entries.push(entry);
    await mkdir(dirname(this.filePath), { recursive: true });
    if (this.entries.length > MAX_STORED_ENTRIES) {
      this.entries = this.entries.slice(-MAX_STORED_ENTRIES);
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      await writeFile(tmp, this.entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
      await rename(tmp, this.filePath);
    } else {
      await appendFile(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    }
    return entry;
  }

  async retrieve(
    query: string,
    opts: FredMemoryRecallOptions = {},
  ): Promise<{ recent: FredMemoryEntry[]; related: FredMemoryEntry[] }> {
    await this.refreshFromDisk();
    if (this.entries.length === 0) return { recent: [], related: [] };

    const recentLimit = opts.recentLimit ?? 3;
    const relatedLimit = opts.relatedLimit ?? 3;

    const recent = this.entries.slice(-recentLimit).reverse();
    const recentIds = new Set(recent.map((e) => e.id));

    const older = this.entries.filter((e) => !recentIds.has(e.id));
    if (older.length === 0 || !query.trim()) {
      return { recent, related: [] };
    }

    const qTokens = tokenize(query);
    const hasVecs = older.some((e) => Array.isArray(e.vec) && e.vec.length > 0);
    const qVec = hasVecs ? await embedViaOllama(query, opts.ollamaUrl, opts.embedModel) : [];

    const scored = older
      .map((e) => {
        const hay = `${e.comment} ${(e.urls || []).join(' ')} ${e.replySummary || ''}`.toLowerCase();
        let kwHits = 0;
        for (const t of qTokens) {
          if (hay.includes(t)) kwHits += 1;
        }
        const kwScore = qTokens.length > 0 ? kwHits / qTokens.length : 0;
        const vecScore = qVec.length > 0 && e.vec && e.vec.length === qVec.length ? cosine(qVec, e.vec) : 0;
        const score = qVec.length > 0 && e.vec?.length ? vecScore * 0.65 + kwScore * 0.35 : kwScore;
        return { entry: e, score };
      })
      .filter((x) => x.score >= 0.22)
      .sort((a, b) => b.score - a.score)
      .slice(0, relatedLimit)
      .map((x) => x.entry);

    return { recent, related: scored };
  }

  async buildPromptBlock(query: string, opts: FredMemoryRecallOptions = {}): Promise<string> {
    const { recent, related } = await this.retrieve(query, opts);
    if (recent.length === 0 && related.length === 0) return '';

    const now = opts.now || new Date();
    const CHAR_BUDGET = 1150;
    const lines: string[] = [
      'FRED LONG-TERM STUDIO MEMORY (REAL PAST COMMENTS FROM VERIFIED FRED — REMEMBER & CALLBACK NATURALLY WHEN RELEVANT):',
    ];
    let used = lines[0]!.length;

    const pushEntry = (tag: string, e: FredMemoryEntry) => {
      const age = formatRelativeAge(e.at, now);
      const urlNote = e.urls.length > 0 ? ` [links: ${e.urls.join(', ')}]` : '';
      const replyNote = e.replySummary ? ` | Hosts replied: ${e.replySummary}` : '';
      const line = `- [${tag} · ${age}] Fred said: "${e.comment}"${urlNote}${replyNote}`;
      if (used + line.length + 1 > CHAR_BUDGET) return;
      lines.push(line);
      used += line.length + 1;
    };

    for (const e of recent) pushEntry('Recent', e);
    for (const e of related) pushEntry('Past Callback', e);

    return lines.length > 1 ? lines.join('\n') : '';
  }
}
