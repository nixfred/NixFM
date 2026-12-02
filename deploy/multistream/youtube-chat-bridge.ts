// NIX/FM 2.0 YouTube Live Chat -> On-Air Q&A Bridge (Zero-Quota InnerTube Poller)
//
// Continuously watches Fred's live YouTube stream chat (via https://www.youtube.com/@nixfred/live
// or explicit YOUTUBE_VIDEO_ID) using YouTube's public InnerTube live_chat endpoint (zero OAuth,
// zero Data API quota burn) and forwards:
//   1. Verified channel owner (@nixfred) comments: authenticated ONLY via YouTube's server-issued
//      OWNER badge or exact owner UC... channel ID (never spoofable display names). Forwarded over
//      direct private LAN WITHOUT X-Forwarded-For so server.ts treats them as Verified Fred
//      (Boss Priority, @handle spotlights, X-link full segments, zero public cooldowns).
//   2. Public listener comments prefixed with !ask, !larry, !nix, !q, or @larry: ALWAYS forwarded
//      with `X-Forwarded-For: yt-chat-<channelId>` so public viewers remain verifiedFred = false
//      and anyone spoofing Fred's display name triggers Larry's on-air impersonator roast.

const YOUTUBE_CHANNEL_LIVE_URL = process.env.YOUTUBE_CHANNEL_LIVE_URL || 'https://www.youtube.com/@nixfred/live';
const YOUTUBE_VIDEO_ID = (process.env.YOUTUBE_VIDEO_ID || '').trim();
const YOUTUBE_OWNER_CHANNEL_ID = (process.env.YOUTUBE_OWNER_CHANNEL_ID || '').trim();
const NIXFM_ASK_URL = (process.env.NIXFM_ASK_URL || 'http://10.0.0.46:7700/api/ask').trim();
const POLL_MIN_MS = Math.max(3000, Number(process.env.YT_CHAT_POLL_MIN_MS || '5000'));
const USER_COOLDOWN_MS = Math.max(15_000, Number(process.env.YT_CHAT_USER_COOLDOWN_MS || '60000'));
const GLOBAL_COOLDOWN_MS = Math.max(10_000, Number(process.env.YT_CHAT_GLOBAL_COOLDOWN_MS || '25000'));
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface ChatSession {
  videoId: string;
  ownerChannelId: string;
  apiKey: string;
  clientVersion: string;
  continuation: string;
  primed: boolean;
}

export interface ParsedChatMsg {
  id: string;
  authorName: string;
  authorChannelId: string;
  text: string;
  isOwnerBadge: boolean;
  isVerifiedOwner: boolean;
}

const seenMsgIds = new Set<string>();
const seenOrder: string[] = [];
const userLastSent = new Map<string, number>();
let globalLastSent = 0;

function markSeen(id: string): boolean {
  if (!id || seenMsgIds.has(id)) return false;
  seenMsgIds.add(id);
  seenOrder.push(id);
  if (seenOrder.length > 600) {
    const old = seenOrder.shift();
    if (old) seenMsgIds.delete(old);
  }
  return true;
}

export function isVerifiedYouTubeOwner(
  msg: { authorChannelId?: string; isOwnerBadge?: boolean },
  ownerChannelId: string,
): boolean {
  if (msg.isOwnerBadge === true) return true;
  const expected = String(ownerChannelId || '').trim();
  const actual = String(msg.authorChannelId || '').trim();
  if (/^UC[A-Za-z0-9_-]{16,}$/.test(expected) && actual === expected) {
    return true;
  }
  return false;
}

export function hasYouTubeOwnerBadge(badges: unknown): boolean {
  if (!Array.isArray(badges)) return false;
  for (const b of badges) {
    const r = (b as any)?.liveChatAuthorBadgeRenderer;
    if (!r) continue;
    const iconType = String(r?.icon?.iconType || '').toUpperCase();
    if (iconType === 'OWNER') return true;
  }
  return false;
}

export function extractQuestionFromChat(rawText: string, isVerifiedOwner = false): string | null {
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  // Trigger on !ask / !larry / !nix / !q / @larry anywhere in the message, or leading "larry, ..."
  const lead = /^(?:!(?:ask|larry|nix|q)\b[\s:,-]*|@larry\b[\s:,-]*|larry\s*[:,]\s*)/i.exec(clean);
  if (lead) {
    const q = clean.slice(lead[0].length).trim();
    return q.length >= (isVerifiedOwner ? 3 : 4) ? q.slice(0, 280) : null;
  }
  const mid = /(?:^|\s)(?:!(?:ask|larry|nix|q)|@larry)\b[\s:,-]*/i.exec(clean);
  if (mid) {
    const stripped = `${clean.slice(0, mid.index)} ${clean.slice(mid.index + mid[0].length)}`.replace(/\s+/g, ' ').trim();
    return stripped.length >= (isVerifiedOwner ? 3 : 4) ? stripped.slice(0, 280) : null;
  }

  // Verified @nixfred channel owner comments are ALWAYS processed as Verified Fred without requiring !ask
  if (isVerifiedOwner) {
    return clean.length >= 3 ? clean.slice(0, 280) : null;
  }
  return null;
}

export function buildAskForwardRequest(msg: ParsedChatMsg, question: string): {
  headers: Record<string, string>;
  body: { name: string; location: string; question: string };
} {
  if (msg.isVerifiedOwner) {
    // Direct private LAN call with NO X-Forwarded-For -> server.ts isDirectVerifiedFred() = true!
    return {
      headers: {
        'Content-Type': 'application/json',
      },
      body: {
        name: 'Fred',
        location: 'YouTube Live (@nixfred)',
        question,
      },
    };
  }
  return {
    headers: {
      'Content-Type': 'application/json',
      // CRITICAL: Explicit X-Forwarded-For guarantees verifiedFred=false on server.ts AND per-user rate tracking!
      'X-Forwarded-For': `yt-chat-${msg.authorChannelId}`,
    },
    body: {
      name: msg.authorName.slice(0, 36),
      location: 'YouTube Live Chat',
      question,
    },
  };
}

function extractMessageText(runs: unknown): string {
  if (!Array.isArray(runs)) return '';
  let out = '';
  for (const r of runs) {
    if (r && typeof r === 'object') {
      const obj = r as Record<string, any>;
      if (typeof obj.text === 'string') out += obj.text;
      else if (obj.emoji?.shortcuts?.[0]) out += ` ${obj.emoji.shortcuts[0]} `;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function parseLiveChatRenderer(renderer: any, ownerChannelId: string): ParsedChatMsg | null {
  if (!renderer || typeof renderer !== 'object') return null;
  const id = String(renderer.id || '');
  const authorName = String(renderer.authorName?.simpleText || 'YouTube Viewer').replace(/^@+/, '').trim() || 'YouTube Viewer';
  const authorChannelId = String(renderer.authorExternalChannelId || authorName).trim();
  const text = extractMessageText(renderer.message?.runs);
  if (!id || !text) return null;
  const isOwnerBadge = hasYouTubeOwnerBadge(renderer.authorBadges);
  const isVerifiedOwner = isVerifiedYouTubeOwner({ authorChannelId, isOwnerBadge }, ownerChannelId);
  return { id, authorName, authorChannelId, text, isOwnerBadge, isVerifiedOwner };
}

async function discoverLiveChat(): Promise<ChatSession | null> {
  const targetUrl = YOUTUBE_VIDEO_ID
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(YOUTUBE_VIDEO_ID)}`
    : YOUTUBE_CHANNEL_LIVE_URL;

  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Watch page HTTP ${res.status} for ${targetUrl}`);
  }
  const html = await res.text();
  const isLiveNow = /"isLiveNow":true/.test(html) || /"isLive":true/.test(html);
  const videoId =
    YOUTUBE_VIDEO_ID ||
    html.match(/"videoDetails":\{[^}]*"videoId":"([A-Za-z0-9_-]{11})"/)?.[1] ||
    res.url.match(/[?&]v=([A-Za-z0-9_-]{11})/)?.[1] ||
    html.match(/"videoId":"([A-Za-z0-9_-]{11})"/)?.[1] ||
    '';
  const ownerChannelId =
    YOUTUBE_OWNER_CHANNEL_ID ||
    html.match(/"videoDetails":\{[^}]*"channelId":"(UC[A-Za-z0-9_-]{16,})"/)?.[1] ||
    html.match(/"externalId":"(UC[A-Za-z0-9_-]{16,})"/)?.[1] ||
    '';
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || '';
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] || '2.20260101.00.00';

  let continuation = '';
  const lcIdx = html.indexOf('liveChatRenderer');
  if (lcIdx >= 0) {
    const slice = html.slice(lcIdx, lcIdx + 4000);
    continuation = slice.match(/"continuation":"([A-Za-z0-9_%-]{40,})"/)?.[1] || '';
  }
  if (!continuation) {
    continuation = html.match(/"continuation":"([A-Za-z0-9_%-]{40,})"/)?.[1] || '';
  }

  if (!isLiveNow || !videoId || !apiKey || !continuation) {
    console.log(
      `[yt-chat] stream not live or chat unavailable (isLiveNow=${isLiveNow}, videoId=${videoId || 'none'}, hasCont=${Boolean(continuation)})`,
    );
    return null;
  }

  console.log(`[yt-chat] connected to live chat for video=${videoId} ownerChannelId=${ownerChannelId || 'badge-only'} (${targetUrl})`);
  return { videoId, ownerChannelId, apiKey, clientVersion, continuation, primed: false };
}

async function pollLiveChatOnce(session: ChatSession): Promise<{ messages: ParsedChatMsg[]; waitMs: number; alive: boolean }> {
  const res = await fetch(
    `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(session.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: session.clientVersion,
          },
        },
        continuation: session.continuation,
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!res.ok) {
    throw new Error(`get_live_chat HTTP ${res.status}`);
  }
  const data = (await res.json()) as any;
  const lc = data?.continuationContents?.liveChatContinuation;
  if (!lc) {
    return { messages: [], waitMs: 10_000, alive: false };
  }

  const contList = Array.isArray(lc.continuations) ? lc.continuations : [];
  const nextData =
    contList.find((c: any) => c?.timedContinuationData)?.timedContinuationData ||
    contList.find((c: any) => c?.invalidationContinuationData)?.invalidationContinuationData ||
    contList.find((c: any) => c?.reloadContinuationData)?.reloadContinuationData ||
    null;

  if (!nextData?.continuation) {
    return { messages: [], waitMs: 10_000, alive: false };
  }
  session.continuation = String(nextData.continuation);
  const waitMs = Math.max(POLL_MIN_MS, Math.min(15_000, Number(nextData.timeoutMs) || POLL_MIN_MS));

  const messages: ParsedChatMsg[] = [];
  const actions = Array.isArray(lc.actions) ? lc.actions : [];
  for (const act of actions) {
    const item = act?.addChatItemAction?.item;
    const renderer = item?.liveChatTextMessageRenderer || item?.liveChatPaidMessageRenderer;
    const parsed = parseLiveChatRenderer(renderer, session.ownerChannelId);
    if (parsed) messages.push(parsed);
  }

  return { messages, waitMs, alive: true };
}

async function forwardQuestionToNixFm(msg: ParsedChatMsg, question: string): Promise<void> {
  const now = Date.now();
  if (!msg.isVerifiedOwner) {
    const prevUser = userLastSent.get(msg.authorChannelId) || 0;
    if (now - prevUser < USER_COOLDOWN_MS) {
      console.log(`[yt-chat] cooldown skip for ${msg.authorName}: "${question}"`);
      return;
    }
    if (now - globalLastSent < GLOBAL_COOLDOWN_MS) {
      console.log(`[yt-chat] global rate skip for ${msg.authorName}: "${question}"`);
      return;
    }
  }

  const payload = buildAskForwardRequest(msg, question);
  const res = await fetch(NIXFM_ASK_URL, {
    method: 'POST',
    headers: payload.headers,
    body: JSON.stringify(payload.body),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (res.ok && body?.ok) {
    if (!msg.isVerifiedOwner) {
      userLastSent.set(msg.authorChannelId, now);
      if (userLastSent.size > 600) {
        const oldestKey = userLastSent.keys().next().value;
        if (oldestKey) userLastSent.delete(oldestKey);
      }
      globalLastSent = now;
    }
    const tag = msg.isVerifiedOwner ? 'VERIFIED FRED (@nixfred)' : `${msg.authorName} (YouTube Live Chat)`;
    console.log(`[yt-chat] QUEUED ON AIR from ${tag}: "${question}" -> id=${body.id}`);
  } else {
    console.warn(`[yt-chat] rejected by /api/ask (HTTP ${res.status}) for ${msg.authorName}: ${body?.error || 'unknown'}`);
  }
}

async function main() {
  console.log(
    `[yt-chat] starting YouTube Live Chat -> NIX/FM bridge (source=${YOUTUBE_VIDEO_ID || YOUTUBE_CHANNEL_LIVE_URL}, target=${NIXFM_ASK_URL})`,
  );

  let session: ChatSession | null = null;
  let hasPrimedOnce = false;
  while (true) {
    try {
      if (!session) {
        session = await discoverLiveChat();
        if (!session) {
          await Bun.sleep(20_000);
          continue;
        }
        if (hasPrimedOnce) session.primed = true;
      }

      const { messages, waitMs, alive } = await pollLiveChatOnce(session);
      if (!session.primed) {
        for (const m of messages) markSeen(m.id);
        session.primed = true;
        hasPrimedOnce = true;
        console.log(`[yt-chat] primed (${messages.length} existing backlog messages skipped); listening live (Verified @nixfred + public !ask / @larry)`);
      } else {
        for (const m of messages) {
          if (!markSeen(m.id)) continue;
          const q = extractQuestionFromChat(m.text, m.isVerifiedOwner);
          if (!q) continue;
          await forwardQuestionToNixFm(m, q).catch((err) => {
            console.warn(`[yt-chat] forward error: ${(err as Error).message}`);
          });
        }
      }

      if (!alive) {
        console.log('[yt-chat] continuation ended; re-discovering live stream...');
        session = null;
        await Bun.sleep(10_000);
        continue;
      }

      await Bun.sleep(waitMs);
    } catch (err) {
      console.warn(`[yt-chat] loop error: ${(err as Error).message}`);
      session = null;
      await Bun.sleep(12_000);
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error('[yt-chat] fatal:', err);
    process.exit(1);
  });
}
