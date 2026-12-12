// NIX/FM 2.0 Live Listener Chat Store
// Atomic disk-backed rolling chat room for radio.nixfred.com listeners with:
// - Emoji tapback reactions (toggle per viewer, zero IP leakage via opaque hashes)
// - Threaded replies with persisted parent quote snapshots
// - Own-message editing (5-min window) & unsending + Verified Fred HOST pin/delete/clear
// - Live typing indicator (in-memory 5s TTL) + revision counter for real-time sync
// - Anti-spam rate limiting, moderation filter, and impersonation protection

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type ChatSource = 'web' | 'yt' | 'x' | 'studio';

export const CHAT_QUICK_REACTIONS = ['🔥', '😂', '❤️', '👍', '🤯', '⚡', '👏', '💀', '🦎'] as const;

export const CHAT_ALLOWED_REACTIONS = [
  ...CHAT_QUICK_REACTIONS,
  '🎸', '📻', '🚀', '👀', '💯', '🙌', '🎉', '🤔', '😮', '☕', '🐧', '👎', '🤝', '🫡', '🫶', '✨',
] as const;

const ALLOWED_REACTION_SET = new Set<string>(CHAT_ALLOWED_REACTIONS);

export interface ChatReplyQuote {
  id: number;
  author: string;
  text: string;
}

export interface ChatReactionView {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface ChatOnAirReceipt {
  at: string;
  segmentId: string;
  title: string;
  clipUrl: string | null;
}

interface StoredListenerChatMessage {
  id: number;
  ts: string;
  author: string;
  city: string;
  text: string;
  source: ChatSource;
  verifiedFred: boolean;
  replyTo?: ChatReplyQuote | null;
  reactions?: Record<string, string[]>;
  editedAt?: string | null;
  pinned?: boolean;
  onAir?: ChatOnAirReceipt | null;
  ownerKey?: string;
}

export interface ListenerChatMessage {
  id: number;
  ts: string;
  author: string;
  city: string;
  text: string;
  source: ChatSource;
  verifiedFred: boolean;
  replyTo: ChatReplyQuote | null;
  reactions: ChatReactionView[];
  editedAt: string | null;
  pinned: boolean;
  onAir: ChatOnAirReceipt | null;
  isMine: boolean;
}

export interface ListenerChatSummary {
  latestId: number;
  count: number;
  lastAt: string | null;
  lastAuthor: string | null;
}

interface PersistedChatState {
  nextId: number;
  messages: StoredListenerChatMessage[];
}

interface ClientRateEntry {
  lastAtMs: number;
  recentMs: number[];
  lastText: string;
  lastTextAtMs: number;
}

interface ReactionRateEntry {
  recentMs: number[];
}

interface TypingEntry {
  author: string;
  expiresAtMs: number;
}

const MAX_MESSAGES = 120;
const MIN_POST_INTERVAL_MS = 3_000;
const MAX_POSTS_PER_MINUTE = 12;
const DUPLICATE_WINDOW_MS = 15_000;
const MAX_REACTIONS_PER_MINUTE = 30;
const MAX_REACTIONS_PER_USER_PER_MSG = 6;
const EDIT_WINDOW_MS = 5 * 60_000;
const TYPING_TTL_MS = 5_000;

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

export function cleanClientId(raw: unknown): string {
  const s = String(raw ?? '').trim();
  return /^[a-zA-Z0-9_-]{6,48}$/.test(s) ? s : '';
}

export function makeViewerHash(clientKey: string, clientId?: string): string {
  const cid = cleanClientId(clientId);
  const seed = cid ? `cid:${cid}` : `ip:${(clientKey || 'anon').slice(0, 96)}`;
  return 'u_' + createHash('sha256').update(`nixfm-chat-v2:${seed}`).digest('hex').slice(0, 12);
}

export function normalizeReactionEmoji(raw: unknown): string | null {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  // Normalize common heart without VS16 variation selector
  if (s === '❤') s = '❤️';
  return ALLOWED_REACTION_SET.has(s) ? s : null;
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

function serializeReactions(
  raw: Record<string, string[]> | undefined,
  viewerHash: string,
): ChatReactionView[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: ChatReactionView[] = [];
  for (const [emoji, users] of Object.entries(raw)) {
    if (!ALLOWED_REACTION_SET.has(emoji) || !Array.isArray(users) || users.length === 0) continue;
    out.push({
      emoji,
      count: users.length,
      mine: Boolean(viewerHash && users.includes(viewerHash)),
    });
  }
  out.sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji));
  return out;
}

function serializeMessage(m: StoredListenerChatMessage, viewerHash = ''): ListenerChatMessage {
  return {
    id: m.id,
    ts: m.ts,
    author: m.author,
    city: m.city,
    text: m.text,
    source: m.source,
    verifiedFred: m.verifiedFred,
    replyTo: m.replyTo ? { id: m.replyTo.id, author: m.replyTo.author, text: m.replyTo.text } : null,
    reactions: serializeReactions(m.reactions, viewerHash),
    editedAt: m.editedAt || null,
    pinned: Boolean(m.pinned),
    onAir: m.onAir ? { at: m.onAir.at, segmentId: m.onAir.segmentId, title: m.onAir.title, clipUrl: m.onAir.clipUrl || null } : null,
    isMine: Boolean(viewerHash && m.ownerKey && m.ownerKey === viewerHash),
  };
}

export class ListenerChatStore {
  private readonly statePath: string;
  private nextId = 1;
  private rev = 0;
  private messages: StoredListenerChatMessage[] = [];
  private rates = new Map<string, ClientRateEntry>();
  private reactionRates = new Map<string, ReactionRateEntry>();
  private typing = new Map<string, TypingEntry>();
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
        const clean: StoredListenerChatMessage[] = [];
        let maxId = 0;
        for (const m of list) {
          if (!m || typeof m !== 'object') continue;
          const id = Number(m.id);
          const text = cleanChatField(m.text, 240);
          if (!Number.isFinite(id) || id < 1 || !text) continue;
          maxId = Math.max(maxId, Math.floor(id));

          let replyTo: ChatReplyQuote | null = null;
          if (m.replyTo && typeof m.replyTo === 'object') {
            const rid = Math.floor(Number((m.replyTo as any).id));
            const rAuthor = cleanChatField((m.replyTo as any).author, 28);
            const rText = cleanChatField((m.replyTo as any).text, 120);
            if (Number.isFinite(rid) && rid >= 1 && rAuthor && rText) {
              replyTo = { id: rid, author: rAuthor, text: rText };
            }
          }

          const reactions: Record<string, string[]> = {};
          if (m.reactions && typeof m.reactions === 'object' && !Array.isArray(m.reactions)) {
            for (const [k, v] of Object.entries(m.reactions)) {
              const norm = normalizeReactionEmoji(k);
              if (!norm || !Array.isArray(v)) continue;
              const uniq = Array.from(
                new Set(v.filter((u): u is string => typeof u === 'string' && /^u_[a-f0-9]{8,16}$/.test(u))),
              ).slice(0, 200);
              if (uniq.length > 0) reactions[norm] = uniq;
            }
          }

          clean.push({
            id: Math.floor(id),
            ts: typeof m.ts === 'string' && m.ts ? m.ts : new Date().toISOString(),
            author: cleanChatField(m.author, 28) || 'Listener',
            city: cleanChatField(m.city, 32),
            text,
            source: normalizeChatSource(m.source),
            verifiedFred: Boolean(m.verifiedFred),
            ...(replyTo ? { replyTo } : {}),
            ...(m.onAir && typeof m.onAir === 'object' && typeof (m.onAir as any).segmentId === 'string'
              ? {
                  onAir: {
                    at: typeof (m.onAir as any).at === 'string' ? (m.onAir as any).at : new Date().toISOString(),
                    segmentId: cleanChatField((m.onAir as any).segmentId, 96),
                    title: cleanChatField((m.onAir as any).title, 140),
                    clipUrl: typeof (m.onAir as any).clipUrl === 'string' ? cleanChatField((m.onAir as any).clipUrl, 200) : null,
                  },
                }
              : {}),
            ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
            ...(typeof m.editedAt === 'string' && m.editedAt ? { editedAt: m.editedAt } : {}),
            ...(m.pinned ? { pinned: true } : {}),
            ...(typeof m.ownerKey === 'string' && /^u_[a-f0-9]{8,16}$/.test(m.ownerKey) ? { ownerKey: m.ownerKey } : {}),
          });
        }
        this.messages = clean.slice(-MAX_MESSAGES);
        const persistedNext = Number(parsed.nextId);
        this.nextId = Math.max(
          maxId + 1,
          Number.isFinite(persistedNext) && persistedNext >= 1 ? Math.floor(persistedNext) : 1,
        );
        this.rev = Math.max(1, maxId);
      }
    } catch {
      this.messages = [];
      this.nextId = 1;
      this.rev = 0;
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

  getRevision(): number {
    return this.rev;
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

  getPinned(viewerHash = ''): ListenerChatMessage | null {
    const pinned = this.messages.find((m) => m.pinned);
    return pinned ? serializeMessage(pinned, viewerHash) : null;
  }

  recordTyping(opts: { author?: string; clientKey: string; clientId?: string; nowMs?: number }): void {
    const nowMs = opts.nowMs ?? Date.now();
    const author = cleanChatField(opts.author, 28);
    if (!author || isBlockedChatContent(author)) return;
    const viewerHash = makeViewerHash(opts.clientKey, opts.clientId);
    this.typing.set(viewerHash, { author, expiresAtMs: nowMs + TYPING_TTL_MS });
    if (this.typing.size > 60) {
      for (const [k, v] of this.typing) {
        if (v.expiresAtMs <= nowMs) this.typing.delete(k);
      }
    }
  }

  getActiveTypers(excludeViewerHash = '', nowMs = Date.now()): string[] {
    const names: string[] = [];
    for (const [k, v] of this.typing) {
      if (v.expiresAtMs <= nowMs) {
        this.typing.delete(k);
        continue;
      }
      if (excludeViewerHash && k === excludeViewerHash) continue;
      if (!names.includes(v.author)) names.push(v.author);
    }
    return names.slice(0, 4);
  }

  list(opts: { since?: number; limit?: number; viewerHash?: string; nowMs?: number } = {}): {
    latestId: number;
    rev: number;
    count: number;
    pinned: ListenerChatMessage | null;
    typing: string[];
    messages: ListenerChatMessage[];
  } {
    const since = Math.max(0, Math.floor(Number(opts.since || 0) || 0));
    const limit = Math.max(1, Math.min(MAX_MESSAGES, Math.floor(Number(opts.limit || 80) || 80)));
    const viewerHash = opts.viewerHash || '';
    const filtered = since > 0 ? this.messages.filter((m) => m.id > since) : this.messages;
    return {
      latestId: this.getLatestId(),
      rev: this.rev,
      count: this.messages.length,
      pinned: this.getPinned(viewerHash),
      typing: this.getActiveTypers(viewerHash, opts.nowMs),
      messages: filtered.slice(-limit).map((m) => serializeMessage(m, viewerHash)),
    };
  }

  post(opts: {
    author?: string;
    city?: string;
    text?: string;
    source?: ChatSource;
    verifiedFred: boolean;
    clientKey: string;
    clientId?: string;
    replyToId?: number;
    nowMs?: number;
  }):
    | { ok: true; message: ListenerChatMessage; latestId: number; rev: number }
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

    let replyTo: ChatReplyQuote | null = null;
    const targetReplyId = Math.floor(Number(opts.replyToId || 0) || 0);
    if (targetReplyId >= 1) {
      const parent = this.messages.find((m) => m.id === targetReplyId);
      if (parent) {
        replyTo = {
          id: parent.id,
          author: parent.author,
          text: parent.text.slice(0, 120),
        };
      }
    }

    const viewerHash = makeViewerHash(opts.clientKey, opts.clientId);
    this.typing.delete(viewerHash);

    const msg: StoredListenerChatMessage = {
      id: this.nextId++,
      ts: new Date(nowMs).toISOString(),
      author,
      city,
      text,
      source: opts.verifiedFred && (!opts.source || opts.source === 'web') ? 'studio' : normalizeChatSource(opts.source),
      verifiedFred: Boolean(opts.verifiedFred),
      ...(replyTo ? { replyTo } : {}),
      ownerKey: viewerHash,
    };
    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages = this.messages.slice(-MAX_MESSAGES);
    }
    this.rev += 1;
    this.queuePersist();
    return { ok: true, message: serializeMessage(msg, viewerHash), latestId: msg.id, rev: this.rev };
  }

  toggleReaction(opts: {
    id: number;
    emoji: string;
    clientKey: string;
    clientId?: string;
    verifiedFred: boolean;
    nowMs?: number;
  }):
    | { ok: true; added: boolean; message: ListenerChatMessage; rev: number }
    | { ok: false; status: number; error: string } {
    const nowMs = opts.nowMs ?? Date.now();
    const emoji = normalizeReactionEmoji(opts.emoji);
    if (!emoji) {
      return { ok: false, status: 400, error: 'Unsupported tapback emoji.' };
    }
    const targetId = Math.floor(Number(opts.id || 0) || 0);
    const msg = this.messages.find((m) => m.id === targetId);
    if (!msg) {
      return { ok: false, status: 404, error: 'Message not found.' };
    }

    const viewerHash = makeViewerHash(opts.clientKey, opts.clientId);
    if (!opts.verifiedFred) {
      const rKey = (opts.clientKey || viewerHash).slice(0, 96);
      const entry = this.reactionRates.get(rKey) || { recentMs: [] };
      entry.recentMs = entry.recentMs.filter((t) => nowMs - t < 60_000);
      if (entry.recentMs.length >= MAX_REACTIONS_PER_MINUTE) {
        return { ok: false, status: 429, error: 'Easy on the tapbacks — give it a few seconds.' };
      }
      entry.recentMs.push(nowMs);
      this.reactionRates.set(rKey, entry);
      if (this.reactionRates.size > 2_000) {
        for (const [k, v] of this.reactionRates) {
          if (v.recentMs.length === 0 || nowMs - v.recentMs[v.recentMs.length - 1]! > 120_000) {
            this.reactionRates.delete(k);
          }
        }
      }
    }

    if (!msg.reactions) msg.reactions = {};
    const list = msg.reactions[emoji] || [];
    const idx = list.indexOf(viewerHash);
    let added = false;
    if (idx >= 0) {
      list.splice(idx, 1);
      if (list.length === 0) {
        delete msg.reactions[emoji];
      } else {
        msg.reactions[emoji] = list;
      }
    } else {
      let userDistinct = 0;
      for (const users of Object.values(msg.reactions)) {
        if (users.includes(viewerHash)) userDistinct += 1;
      }
      if (!opts.verifiedFred && userDistinct >= MAX_REACTIONS_PER_USER_PER_MSG) {
        return { ok: false, status: 400, error: `Max ${MAX_REACTIONS_PER_USER_PER_MSG} tapback emojis per message.` };
      }
      list.push(viewerHash);
      msg.reactions[emoji] = list;
      added = true;
    }

    this.rev += 1;
    this.queuePersist();
    return { ok: true, added, message: serializeMessage(msg, viewerHash), rev: this.rev };
  }

  editMessage(opts: {
    id: number;
    text: string;
    clientKey: string;
    clientId?: string;
    verifiedFred: boolean;
    nowMs?: number;
  }):
    | { ok: true; message: ListenerChatMessage; rev: number }
    | { ok: false; status: number; error: string } {
    const nowMs = opts.nowMs ?? Date.now();
    const targetId = Math.floor(Number(opts.id || 0) || 0);
    const msg = this.messages.find((m) => m.id === targetId);
    if (!msg) {
      return { ok: false, status: 404, error: 'Message not found.' };
    }
    const viewerHash = makeViewerHash(opts.clientKey, opts.clientId);
    const isOwner = Boolean(msg.ownerKey && msg.ownerKey === viewerHash);
    if (!opts.verifiedFred && !isOwner) {
      return { ok: false, status: 403, error: 'You can only edit your own messages.' };
    }
    const createdMs = Date.parse(msg.ts) || nowMs;
    if (!opts.verifiedFred && nowMs - createdMs > EDIT_WINDOW_MS) {
      return { ok: false, status: 400, error: 'Edit window closed (5 minutes).' };
    }
    const text = cleanChatField(opts.text, 240);
    if (!text) {
      return { ok: false, status: 400, error: 'Message cannot be empty.' };
    }
    if (!opts.verifiedFred && isBlockedChatContent(text)) {
      return { ok: false, status: 400, error: 'Edited message blocked by station chat filter.' };
    }

    msg.text = text;
    msg.editedAt = new Date(nowMs).toISOString();
    // Keep reply-quote snapshots fresh when a parent message is edited
    for (const child of this.messages) {
      if (child.replyTo && child.replyTo.id === msg.id) {
        child.replyTo = { ...child.replyTo, text: text.slice(0, 120) };
      }
    }
    this.rev += 1;
    this.queuePersist();
    return { ok: true, message: serializeMessage(msg, viewerHash), rev: this.rev };
  }

  unsendOwnMessage(opts: {
    id: number;
    clientKey: string;
    clientId?: string;
    verifiedFred: boolean;
  }):
    | { ok: true; deleted: boolean; rev: number }
    | { ok: false; status: number; error: string } {
    const targetId = Math.floor(Number(opts.id || 0) || 0);
    const msg = this.messages.find((m) => m.id === targetId);
    if (!msg) {
      return { ok: false, status: 404, error: 'Message not found.' };
    }
    const viewerHash = makeViewerHash(opts.clientKey, opts.clientId);
    const isOwner = Boolean(msg.ownerKey && msg.ownerKey === viewerHash);
    if (!opts.verifiedFred && !isOwner) {
      return { ok: false, status: 403, error: 'You can only unsend your own messages.' };
    }
    this.messages = this.messages.filter((m) => m.id !== targetId);
    this.rev += 1;
    this.queuePersist();
    return { ok: true, deleted: true, rev: this.rev };
  }

  togglePin(id: number, viewerHash = ''): { ok: true; pinned: ListenerChatMessage | null; rev: number } | { ok: false; status: number; error: string } {
    const targetId = Math.floor(Number(id || 0) || 0);
    if (targetId <= 0) {
      for (const m of this.messages) m.pinned = false;
      this.rev += 1;
      this.queuePersist();
      return { ok: true, pinned: null, rev: this.rev };
    }
    const msg = this.messages.find((m) => m.id === targetId);
    if (!msg) {
      return { ok: false, status: 404, error: 'Message not found.' };
    }
    const nextPinned = !msg.pinned;
    for (const m of this.messages) {
      m.pinned = m.id === targetId ? nextPinned : false;
    }
    this.rev += 1;
    this.queuePersist();
    return { ok: true, pinned: nextPinned ? serializeMessage(msg, viewerHash) : null, rev: this.rev };
  }

  markOnAir(
    ids: number[],
    receipt: { segmentId: string; title: string; clipUrl?: string | null; at?: string },
  ): { updated: number; rev: number } {
    const idSet = new Set(ids.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n >= 1));
    if (idSet.size === 0 || !receipt.segmentId) return { updated: 0, rev: this.rev };
    const cleanReceipt: ChatOnAirReceipt = {
      at: receipt.at || new Date().toISOString(),
      segmentId: cleanChatField(receipt.segmentId, 96),
      title: cleanChatField(receipt.title, 140),
      clipUrl: receipt.clipUrl ? cleanChatField(receipt.clipUrl, 200) : null,
    };
    let updated = 0;
    for (const m of this.messages) {
      if (idSet.has(m.id)) {
        m.onAir = cleanReceipt;
        updated += 1;
      }
    }
    if (updated > 0) {
      this.rev += 1;
      this.queuePersist();
    }
    return { updated, rev: this.rev };
  }

  deleteMessage(id: number): boolean {
    const target = Math.floor(Number(id));
    if (!Number.isFinite(target) || target < 1) return false;
    const before = this.messages.length;
    this.messages = this.messages.filter((m) => m.id !== target);
    if (this.messages.length === before) return false;
    this.rev += 1;
    this.queuePersist();
    return true;
  }

  clear(): number {
    const removed = this.messages.length;
    this.messages = [];
    this.rev += 1;
    this.queuePersist();
    return removed;
  }
}
