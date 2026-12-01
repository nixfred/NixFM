// NIX/FM 2.0 Budget-Capped X Live Comment -> On-Air Larry Bridge (nixfm-x-chat.service)
//
// Watches replies on Fred's active X livestream post (`conversation_id:<tweetId>`) using
// X API v2 with strict spend management so a $25 balance lasts months:
//   - Always uses `since_id` + `-from:NixFred -is:retweet` (idle polls return 0 tweets = $0 read cost)
//   - Adaptive polling: 45s when chat is active -> 120s after 10m idle -> 300s after 60m idle
//   - Free ($0) broadcast liveness check via broadcasts/show.json: auto-pauses when broadcast ends
//   - Hard daily budget ledger ($0.35/day & 800 calls/day default) persisted in /var/lib/nixfm-multistream/x-chat-budget.json
//   - Forwards clean replies to NIX/FM /api/ask (and auto-triggers /api/dev-bait if a public GitHub repo URL is dropped!)
//   - Security invariant: ALWAYS forwards `X-Forwarded-For: x-chat-<authorId>` so X commenters
//     are strictly public listeners (verifiedFred = false), triggering Larry's impersonator roast if anyone spoofs Fred.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const STATE_DIR = process.env.X_CHAT_STATE_DIR || '/var/lib/nixfm-multistream';
const STATE_FILE = join(STATE_DIR, 'x-chat-state.json');
const BUDGET_FILE = join(STATE_DIR, 'x-chat-budget.json');

const NIXFM_ASK_URL = (process.env.NIXFM_ASK_URL || 'http://10.0.0.46:7700/api/ask').trim();
const NIXFM_DEV_BAIT_URL = (process.env.NIXFM_DEV_BAIT_URL || 'http://10.0.0.46:7700/api/dev-bait').trim();
const X_API_BEARER_TOKEN = (process.env.X_API_BEARER_TOKEN || '').trim();
const X_CHAT_TWEET_ID = (process.env.X_CHAT_TWEET_ID || '').trim();
const X_CHAT_BROADCAST_ID = (process.env.X_CHAT_BROADCAST_ID || '').trim();
const X_HOST_HANDLE = (process.env.X_HOST_HANDLE || 'NixFred').trim();

// Strict spend caps (defaults keep $25 lasting 70+ busy days / 6+ months normal!)
const DAILY_BUDGET_USD = Math.max(0.05, Number(process.env.X_CHAT_DAILY_BUDGET_USD || '0.35'));
const MAX_CALLS_PER_DAY = Math.max(20, Number(process.env.X_CHAT_MAX_CALLS_PER_DAY || '800'));
const COST_PER_TWEET_USD = 0.005; // $0.005 per tweet read returned
const COST_PER_USER_USD = 0.005; // conservative estimate for included user objects

const POLL_ACTIVE_MS = Math.max(20_000, Number(process.env.X_CHAT_POLL_ACTIVE_MS || '45000'));
const POLL_IDLE_MS = Math.max(60_000, Number(process.env.X_CHAT_POLL_IDLE_MS || '120000'));
const POLL_DEEP_IDLE_MS = Math.max(120_000, Number(process.env.X_CHAT_POLL_DEEP_IDLE_MS || '300000'));
const USER_COOLDOWN_MS = Math.max(30_000, Number(process.env.X_CHAT_USER_COOLDOWN_MS || '90000'));
const GLOBAL_COOLDOWN_MS = Math.max(15_000, Number(process.env.X_CHAT_GLOBAL_COOLDOWN_MS || '35000'));

const PUBLIC_WEB_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

export interface XChatBudget {
  dayKey: string;
  callsToday: number;
  tweetsReadToday: number;
  usersReadToday: number;
  forwardedToday: number;
  estSpendUsd: number;
  dailyCapUsd: number;
  maxCallsPerDay: number;
  capHit: boolean;
  updatedAt: string;
}

export interface XChatState {
  tweetId: string;
  broadcastId: string;
  sinceId: string;
  lastReplyAtMs: number;
  broadcastState: string;
  phase: 'streaming' | 'paused_ended' | 'budget_capped' | 'unconfigured' | 'backoff';
  note: string;
  updatedAt: string;
}

function getEasternDayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, content);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function cleanXCommentText(rawText: string): string {
  return String(rawText || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // Strip leading @mentions (e.g. "@NixFred @Sledge_Hammer45 ") so the spoken comment is crisp
    .replace(/^(?:@[A-Za-z0-9_]+\s+)+/, '')
    // Strip trailing t.co short links
    .replace(/\bhttps?:\/\/t\.co\/[A-Za-z0-9]+\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
}

export function extractGitHubRepoFromComment(rawText: string): string | null {
  const m = rawText.match(/https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)/i);
  if (!m?.[1]) return null;
  return `https://github.com/${m[1].replace(/\.git$/i, '').replace(/[.,!?;:]+$/, '')}`;
}

export function computeNextPollDelayMs(lastReplyAtMs: number, nowMs = Date.now()): number {
  const idleMs = Math.max(0, nowMs - lastReplyAtMs);
  if (idleMs < 10 * 60_000) return POLL_ACTIVE_MS; // Active chat: 45s
  if (idleMs < 60 * 60_000) return POLL_IDLE_MS; // Quiet: 2m
  return POLL_DEEP_IDLE_MS; // Deep quiet: 5m
}

export function estimateCallCostUsd(tweetsRead: number, usersRead: number): number {
  return Number((tweetsRead * COST_PER_TWEET_USD + usersRead * COST_PER_USER_USD).toFixed(4));
}

async function loadBudget(): Promise<XChatBudget> {
  const today = getEasternDayKey();
  try {
    const raw = JSON.parse(await readFile(BUDGET_FILE, 'utf8')) as Partial<XChatBudget>;
    if (raw?.dayKey === today) {
      return {
        dayKey: today,
        callsToday: Number(raw.callsToday) || 0,
        tweetsReadToday: Number(raw.tweetsReadToday) || 0,
        usersReadToday: Number(raw.usersReadToday) || 0,
        forwardedToday: Number(raw.forwardedToday) || 0,
        estSpendUsd: Number(raw.estSpendUsd) || 0,
        dailyCapUsd: DAILY_BUDGET_USD,
        maxCallsPerDay: MAX_CALLS_PER_DAY,
        capHit: Boolean(raw.capHit),
        updatedAt: raw.updatedAt || new Date().toISOString(),
      };
    }
  } catch {}
  return {
    dayKey: today,
    callsToday: 0,
    tweetsReadToday: 0,
    usersReadToday: 0,
    forwardedToday: 0,
    estSpendUsd: 0,
    dailyCapUsd: DAILY_BUDGET_USD,
    maxCallsPerDay: MAX_CALLS_PER_DAY,
    capHit: false,
    updatedAt: new Date().toISOString(),
  };
}

async function saveBudget(b: XChatBudget): Promise<void> {
  b.dailyCapUsd = DAILY_BUDGET_USD;
  b.maxCallsPerDay = MAX_CALLS_PER_DAY;
  b.capHit = b.estSpendUsd >= DAILY_BUDGET_USD || b.callsToday >= MAX_CALLS_PER_DAY;
  b.updatedAt = new Date().toISOString();
  await writeAtomic(BUDGET_FILE, JSON.stringify(b, null, 2));
}

async function loadState(): Promise<XChatState> {
  try {
    const raw = JSON.parse(await readFile(STATE_FILE, 'utf8')) as Partial<XChatState>;
    if (raw?.tweetId === X_CHAT_TWEET_ID) {
      return {
        tweetId: X_CHAT_TWEET_ID,
        broadcastId: X_CHAT_BROADCAST_ID || String(raw.broadcastId || ''),
        sinceId: String(raw.sinceId || ''),
        lastReplyAtMs: Number(raw.lastReplyAtMs) || Date.now(),
        broadcastState: String(raw.broadcastState || 'UNKNOWN'),
        phase: raw.phase || 'streaming',
        note: String(raw.note || ''),
        updatedAt: new Date().toISOString(),
      };
    }
  } catch {}
  return {
    tweetId: X_CHAT_TWEET_ID,
    broadcastId: X_CHAT_BROADCAST_ID,
    sinceId: '',
    lastReplyAtMs: Date.now(),
    broadcastState: 'UNKNOWN',
    phase: 'streaming',
    note: 'Initializing X Live comment bridge',
    updatedAt: new Date().toISOString(),
  };
}

async function saveState(s: XChatState): Promise<void> {
  s.updatedAt = new Date().toISOString();
  await writeAtomic(STATE_FILE, JSON.stringify(s, null, 2));
}

// $0.00 public check to see if the X broadcast is still RUNNING (so we stop spending X API v2 when stream ends!)
async function checkBroadcastStateFree(broadcastId: string): Promise<string> {
  if (!broadcastId) return 'RUNNING'; // If no broadcastId provided, keep polling subject to daily budget
  try {
    const gRes = await fetch('https://api.x.com/1.1/guest/activate.json', {
      method: 'POST',
      headers: { Authorization: PUBLIC_WEB_BEARER, 'User-Agent': UA },
      signal: AbortSignal.timeout(6000),
    });
    if (!gRes.ok) return 'UNKNOWN';
    const gt = ((await gRes.json()) as { guest_token?: string })?.guest_token;
    if (!gt) return 'UNKNOWN';
    const bRes = await fetch(`https://x.com/i/api/1.1/broadcasts/show.json?ids=${encodeURIComponent(broadcastId)}`, {
      headers: { Authorization: PUBLIC_WEB_BEARER, 'x-guest-token': gt, 'User-Agent': UA },
      signal: AbortSignal.timeout(6000),
    });
    if (!bRes.ok) return 'UNKNOWN';
    const bJson = (await bRes.json()) as { broadcasts?: Record<string, { state?: string }> };
    return String(bJson?.broadcasts?.[broadcastId]?.state || 'UNKNOWN');
  } catch {
    return 'UNKNOWN';
  }
}

async function forwardReplyToNixfm(
  authorId: string,
  username: string,
  rawText: string,
  cleanText: string,
): Promise<boolean> {
  const ghRepo = extractGitHubRepoFromComment(rawText);
  if (ghRepo) {
    try {
      const r = await fetch(NIXFM_DEV_BAIT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `x-chat-${authorId}`,
        },
        body: JSON.stringify({ repoUrl: ghRepo }),
        signal: AbortSignal.timeout(12_000),
      });
      const body = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (r.ok && body.ok) {
        console.log(`[x-chat] DEV BAIT queued from @${username}: ${ghRepo}`);
        return true;
      }
      console.log(`[x-chat] DEV BAIT skipped for @${username} (${r.status}): ${body.error || 'n/a'}`);
    } catch (err) {
      console.warn(`[x-chat] DEV BAIT post failed: ${(err as Error).message}`);
    }
  }

  // Filter ultra-short/emoji-only noise (< 6 alphanumeric chars)
  const alphaCount = (cleanText.match(/[a-zA-Z0-9]/g) || []).length;
  if (alphaCount < 6) return false;

  const isQuestion = /\?/.test(cleanText) || /\b(?:larry|why|how|what|when|where|can you|do you|tell us|review)\b/i.test(cleanText);
  const formatted = isQuestion ? cleanText : `Live X viewer comment: "${cleanText}"`;

  try {
    const res = await fetch(NIXFM_ASK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Strict public-listener security invariant (verifiedFred = false)
        'X-Forwarded-For': `x-chat-${authorId}`,
      },
      body: JSON.stringify({
        name: `@${username}`.slice(0, 24),
        location: 'X Live',
        question: formatted.slice(0, 280),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const d = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (res.ok && d.ok) {
      console.log(`[x-chat] FORWARDED to Larry -> @${username}: "${formatted.slice(0, 110)}"`);
      return true;
    }
    console.log(`[x-chat] rejected by /api/ask for @${username} (${res.status}): ${d.error || 'n/a'}`);
    return false;
  } catch (err) {
    console.warn(`[x-chat] forward failed: ${(err as Error).message}`);
    return false;
  }
}

async function runBridge() {
  await mkdir(STATE_DIR, { recursive: true });
  const state = await loadState();

  if (!X_API_BEARER_TOKEN || !X_CHAT_TWEET_ID) {
    state.phase = 'unconfigured';
    state.note = 'Set X_CHAT_TWEET_ID via "nixfm-xlive chat <x-post-url>" to watch live X comments.';
    await saveState(state);
    console.log(`[x-chat] ${state.note}`);
    return;
  }

  console.log(
    `[x-chat] Armed for X post ${X_CHAT_TWEET_ID} (broadcast=${state.broadcastId || 'auto'}, dailyCap=$${DAILY_BUDGET_USD.toFixed(2)}, maxCalls=${MAX_CALLS_PER_DAY})`,
  );

  const userLastSent = new Map<string, number>();
  let globalLastSent = 0;
  let lastBroadcastCheckMs = 0;

  while (true) {
    const budget = await loadBudget();

    // 1. Check daily spend & call caps BEFORE spending a single fraction of a cent
    if (budget.estSpendUsd >= DAILY_BUDGET_USD || budget.callsToday >= MAX_CALLS_PER_DAY) {
      state.phase = 'budget_capped';
      state.note = `Daily budget cap reached ($${budget.estSpendUsd.toFixed(3)} / $${DAILY_BUDGET_USD.toFixed(2)}, ${budget.callsToday} calls). Auto-resumes midnight ET.`;
      await saveState(state);
      await saveBudget(budget);
      await Bun.sleep(5 * 60_000);
      continue;
    }

    // 2. Every 5 minutes, do a FREE ($0.00) broadcast state check so we stop polling if stream ended!
    const nowMs = Date.now();
    if (state.broadcastId && nowMs - lastBroadcastCheckMs >= 5 * 60_000) {
      lastBroadcastCheckMs = nowMs;
      const bState = await checkBroadcastStateFree(state.broadcastId);
      state.broadcastState = bState;
      if (bState === 'ENDED' || bState === 'TIMED_OUT') {
        state.phase = 'paused_ended';
        state.note = `Broadcast ${state.broadcastId} ended (${bState}) — X API polling paused ($0 spend). Run "nixfm-xlive chat <new-url>" on next stream.`;
        await saveState(state);
        console.log(`[x-chat] ${state.note}`);
        await Bun.sleep(5 * 60_000);
        continue;
      }
    }

    // 3. Single tight X API v2 poll using since_id + -from:NixFred -is:retweet
    try {
      const q = `conversation_id:${X_CHAT_TWEET_ID} -from:${X_HOST_HANDLE} -is:retweet`;
      const url = new URL('https://api.x.com/2/tweets/search/recent');
      url.searchParams.set('query', q);
      url.searchParams.set('max_results', '10');
      url.searchParams.set('tweet.fields', 'author_id,created_at');
      url.searchParams.set('expansions', 'author_id');
      url.searchParams.set('user.fields', 'username');
      if (state.sinceId) url.searchParams.set('since_id', state.sinceId);

      const res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${X_API_BEARER_TOKEN}`,
          'User-Agent': 'NIX-FM-XChat/1.0',
        },
        signal: AbortSignal.timeout(10_000),
      });

      budget.callsToday += 1;

      if (res.status === 402 || res.status === 429) {
        state.phase = 'backoff';
        state.note = `X API returned HTTP ${res.status} — backing off 10 minutes.`;
        await saveBudget(budget);
        await saveState(state);
        console.warn(`[x-chat] ${state.note}`);
        await Bun.sleep(10 * 60_000);
        continue;
      }

      if (!res.ok) {
        state.phase = 'backoff';
        state.note = `X API returned HTTP ${res.status} — retrying in 2m.`;
        await saveBudget(budget);
        await saveState(state);
        await Bun.sleep(120_000);
        continue;
      }

      const data = (await res.json()) as {
        data?: Array<{ id: string; text: string; author_id?: string; created_at?: string }>;
        includes?: { users?: Array<{ id: string; username: string }> };
        meta?: { newest_id?: string; result_count?: number };
      };

      const tweets = Array.isArray(data?.data) ? data.data : [];
      const users = Array.isArray(data?.includes?.users) ? data.includes.users : [];
      budget.tweetsReadToday += tweets.length;
      budget.usersReadToday += users.length;
      budget.estSpendUsd = Number((budget.estSpendUsd + estimateCallCostUsd(tweets.length, users.length)).toFixed(4));

      const isInitialPrime = !state.sinceId;
      if (data?.meta?.newest_id) {
        state.sinceId = data.meta.newest_id;
      } else if (tweets.length > 0) {
        state.sinceId = tweets[0]!.id;
      }

      if (isInitialPrime) {
        // First run primes sinceId cleanly so old replies before turning the bridge on aren't spammed onto air.
        // If no replies existed yet, set sinceId to the root tweet ID so every future reply is caught!
        if (!state.sinceId) state.sinceId = X_CHAT_TWEET_ID;
        state.phase = 'streaming';
        state.note = `Primed at tweet ${state.sinceId}; watching live replies every ${Math.round(POLL_ACTIVE_MS / 1000)}s.`;
        await saveBudget(budget);
        await saveState(state);
        console.log(`[x-chat] ${state.note}`);
      } else if (tweets.length > 0) {
        state.lastReplyAtMs = Date.now();
        const userMap = new Map(users.map((u) => [u.id, u.username]));
        // Process oldest -> newest
        for (const t of [...tweets].reverse()) {
          const aid = String(t.author_id || 'anon');
          const uname = userMap.get(aid) || 'x_listener';
          if (uname.toLowerCase() === X_HOST_HANDLE.toLowerCase()) continue;

          const now = Date.now();
          if (now - (userLastSent.get(aid) || 0) < USER_COOLDOWN_MS) continue;
          if (now - globalLastSent < GLOBAL_COOLDOWN_MS) continue;

          const clean = cleanXCommentText(t.text);
          const ok = await forwardReplyToNixfm(aid, uname, t.text, clean);
          if (ok) {
            userLastSent.set(aid, now);
            globalLastSent = now;
            budget.forwardedToday += 1;
          }
        }
        state.phase = 'streaming';
        state.note = `Active! Watching replies (est spend today: $${budget.estSpendUsd.toFixed(3)} / $${DAILY_BUDGET_USD.toFixed(2)}).`;
        await saveBudget(budget);
        await saveState(state);
      } else {
        state.phase = 'streaming';
        const nextMs = computeNextPollDelayMs(state.lastReplyAtMs);
        state.note = `Watching live replies (next poll ${Math.round(nextMs / 1000)}s, spend today: $${budget.estSpendUsd.toFixed(3)} / $${DAILY_BUDGET_USD.toFixed(2)}).`;
        await saveBudget(budget);
        await saveState(state);
      }
    } catch (err) {
      state.phase = 'backoff';
      state.note = `Poll error: ${(err as Error).message.slice(0, 100)}`;
      await saveState(state);
      await Bun.sleep(60_000);
      continue;
    }

    const delayMs = computeNextPollDelayMs(state.lastReplyAtMs);
    await Bun.sleep(delayMs);
  }
}

if (import.meta.main) {
  runBridge().catch((err) => {
    console.error('[x-chat] fatal:', err);
    process.exit(1);
  });
}
