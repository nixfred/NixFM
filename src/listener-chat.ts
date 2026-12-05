// NIX/FM 2.0 Live Listener Chat Store
// Lightweight, atomic disk-backed rolling chat room for radio.nixfred.com listeners (with Verified Fred HOST badge,
// anti-spam rate limiting, impersonation protection, and summary payload piggybacked on /api/now-playing so the
// CHAT tab flashes instantly on new messages with zero extra background polling).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type ChatSource = 'web' | 'yt' | 'x' | 'studio';

export interface ListenerChatMessage {
  id: number;
  ts: string;
  author: string;
  city: string;
  text: string;
  source: ChatSource;
  verifiedFred: boolean;
}

export interface ListenerChatSummary {
  latestId: number;
  count: number;
  lastAt: string | null;
  lastAuthor: string | null;
}

interface PersistedChatState {
  nextId: number;
  messages: ListenerChatMessage[];
}

interface ClientRateEntry {
  lastAtMs: number;
  recentMs: number[];
  lastText: string;
  lastTextAtMs: number;
}

const MAX_MESSAGES = 120;
const MIN_POST_INTERVAL_MS = 3_000;
const MAX_POSTS_PER_MINUTE = 12;
const DUPLICATE_WINDOW_MS = 15_000;

// Fast zero-latency moderation guard for obvious slurs / crypto scam spam links
const BLOCKED_CHAT_PATTERNS: RegExp[] = [
  /\b(?:n[i1!]gg(?:a|er|ers|as)|f[a4@]gg?[o0]t|k[i1!]ke|ch[i1!]nk|sp[i1!]c|r[e3]t[a4@]rd(?:ed)?)\b/i,
  /\b(?:kill\s+your\s*self|kys\b|go\s+die\b)/i,
  /(?:free\s+crypto|airdrop\s+claim|whatsapp\.com\/|t\.me\/joinchat|bit\.ly\/|tinyurl\.com\/)/i,
];

function cleanChatField(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function isBlockedChatContent(text: string): boolean {
  const s = cleanChatField(text, 300);
  if (!s) return false;
  return BLOCKED_CHAT_PATTERNS.some((re) => re.test(s));
}

export function normalizeChatSource(raw: unknown): ChatSource {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'yt' || s === 'youtube') return 'yt';
  if (s === 'x' || s === 'twitter') return 'x';
  if (s === 'studio' || s === 'host') return 'studio';
  return 'web';
}

export class ListenerChatStore {
  private readonly statePath: string;
  private nextId = 1;
  private messages: ListenerChatMessage[] = [];
  private rates = new Map<string, ClientRateEntry>();
  private persistChain: Promise<void> = Promise.resolve();

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'listener-chat.json');
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedChatState>;
      if (parsed && typeof parsed === 'object') {
        const list = Array.isArray(parsed.messages) ? parsed.messages : [];
        const clean: ListenerChatMessage[] = [];
        let maxId = 0;
        for (const m of list) {
          if (!m || typeof m !== 'object') continue;
          const id = Number(m.id);
          const text = cleanChatField(m.text, 240);
          if (!Number.isFinite(id) || id < 1 || !text) continue;
          maxId = Math.max(maxId, Math.floor(id));
          clean.push({
            id: Math.floor(id),
            ts: typeof m.ts === 'string' && m.ts ? m.ts : new Date().toISOString(),
            author: cleanChatField(m.author, 28) || 'Listener',
            city: cleanChatField(m.city, 32),
            text,
            source: normalizeChatSource(m.source),
            verifiedFred: Boolean(m.verifiedFred),
          });
        }
        this.messages = clean.slice(-MAX_MESSAGES);
        const persistedNext = Number(parsed.nextId);
        this.nextId = Math.max(
          maxId + 1,
          Number.isFinite(persistedNext) && persistedNext >= 1 ? Math.floor(persistedNext) : 1,
        );
      }
    } catch {
      this.messages = [];
      this.nextId = 1;
    }
  }

  private queuePersist(): void {
    const snap: PersistedChatState = {
      nextId: this.nextId,
      messages: this.messages.slice(-MAX_MESSAGES),
    };
    const body = JSON.stringify(snap, null, 2) + '\n';
    const tmp = `${this.statePath}.tmp`;
    this.persistChain = this.persistChain
      .then(async () => {
        await mkdir(dirname(this.statePath), { recursive: true });
        await writeFile(tmp, body, 'utf8');
        await rename(tmp, this.statePath);
      })
      .catch((err) => {
        console.warn(`[listener-chat] persist failed: ${(err as Error).message}`);
      });
  }

  async flush(): Promise<void> {
    await this.persistChain;
  }

  getLatestId(): number {
    return this.messages.length > 0 ? this.messages[this.messages.length - 1]!.id : this.nextId - 1;
  }

  getSummary(): ListenerChatSummary {
    const last = this.messages.length > 0 ? this.messages[this.messages.length - 1]! : null;
    return {
      latestId: this.getLatestId(),
      count: this.messages.length,
      lastAt: last ? last.ts : null,
      lastAuthor: last ? last.author : null,
    };
  }

  list(opts: { since?: number; limit?: number } = {}): {
    latestId: number;
    count: number;
    messages: ListenerChatMessage[];
  } {
    const since = Math.max(0, Math.floor(Number(opts.since || 0) || 0));
    const limit = Math.max(1, Math.min(MAX_MESSAGES, Math.floor(Number(opts.limit || 80) || 80)));
    const filtered = since > 0 ? this.messages.filter((m) => m.id > since) : this.messages;
    return {
      latestId: this.getLatestId(),
      count: this.messages.length,
      messages: filtered.slice(-limit),
    };
  }

  post(opts: {
    author?: string;
    city?: string;
    text?: string;
    source?: ChatSource;
    verifiedFred: boolean;
    clientKey: string;
    nowMs?: number;
  }):
    | { ok: true; message: ListenerChatMessage; latestId: number }
    | { ok: false; status: number; error: string } {
    const nowMs = opts.nowMs ?? Date.now();
    const text = cleanChatField(opts.text, 240);
    if (!text) {
      return { ok: false, status: 400, error: 'Message cannot be empty.' };
    }
    const rawAuthor = cleanChatField(opts.author, 28);
    const author = opts.verifiedFred ? rawAuthor || 'Fred' : rawAuthor || 'Listener';
    const city = cleanChatField(opts.city, 32);

    if (!opts.verifiedFred && (isBlockedChatContent(text) || isBlockedChatContent(author))) {
      return { ok: false, status: 400, error: 'Message blocked by station chat filter.' };
    }

    if (!opts.verifiedFred) {
      const key = (opts.clientKey || 'anon').slice(0, 96);
      const entry = this.rates.get(key) || { lastAtMs: 0, recentMs: [], lastText: '', lastTextAtMs: 0 };
      entry.recentMs = entry.recentMs.filter((t) => nowMs - t < 60_000);
      if (entry.lastAtMs && nowMs - entry.lastAtMs < MIN_POST_INTERVAL_MS) {
        const waitSec = Math.ceil((MIN_POST_INTERVAL_MS - (nowMs - entry.lastAtMs)) / 1000);
        return { ok: false, status: 429, error: `Slow down — wait ${waitSec}s before sending another chat message.` };
      }
      if (entry.recentMs.length >= MAX_POSTS_PER_MINUTE) {
        return { ok: false, status: 429, error: 'Chat rate limit reached (max 12 messages/min).' };
      }
      const norm = text.toLowerCase();
      if (entry.lastText === norm && nowMs - entry.lastTextAtMs < DUPLICATE_WINDOW_MS) {
        return { ok: false, status: 429, error: 'Duplicate message — give it a few seconds.' };
      }
      entry.lastAtMs = nowMs;
      entry.recentMs.push(nowMs);
      entry.lastText = norm;
      entry.lastTextAtMs = nowMs;
      this.rates.set(key, entry);
      if (this.rates.size > 2_000) {
        for (const [k, v] of this.rates) {
          if (nowMs - v.lastAtMs > 120_000) this.rates.delete(k);
        }
      }
    }

    const msg: ListenerChatMessage = {
      id: this.nextId++,
      ts: new Date(nowMs).toISOString(),
      author,
      city,
      text,
      source: opts.verifiedFred && (!opts.source || opts.source === 'web') ? 'studio' : normalizeChatSource(opts.source),
      verifiedFred: Boolean(opts.verifiedFred),
    };
    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages = this.messages.slice(-MAX_MESSAGES);
    }
    this.queuePersist();
    return { ok: true, message: msg, latestId: msg.id };
  }

  deleteMessage(id: number): boolean {
    const target = Math.floor(Number(id));
    if (!Number.isFinite(target) || target < 1) return false;
    const before = this.messages.length;
    this.messages = this.messages.filter((m) => m.id !== target);
    if (this.messages.length === before) return false;
    this.queuePersist();
    return true;
  }

  clear(): number {
    const removed = this.messages.length;
    this.messages = [];
    this.queuePersist();
    return removed;
  }
}
