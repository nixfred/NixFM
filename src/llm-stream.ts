// Streaming chat client for the NIX/FM script writer, with PROGRESS-based timeouts.
//
// Why this exists (2026-12-03, "why did it take 2 songs to prep?"): hex's Ollama has ONE slot
// (OLLAMA_NUM_PARALLEL=1, MAX_LOADED_MODELS=1) shared with the whole fleet. The old call was a plain
// non-streaming fetch with a flat 75 s AbortSignal.timeout, chained across three models. When anything
// else held the slot:
//   1. the flat 75 s fired before a 27B dense model (~10 tok/s, ~2 min per script) could ever finish;
//   2. the radio meter proxy (radio_meter.py) does NOT cancel a non-streaming upstream request when the
//      client disconnects, so every abandoned request still ran to completion inside hex (a log line
//      showed `200 | 5m30s` for a call the producer gave up on after 75 s);
//   3. the fallback chain then queued two MORE models behind it, forcing model swaps.
// The radio spent 25+ minutes fed only by filler songs while hex finished its own abandoned work.
//
// With stream:true the meter's streaming path closes the upstream connection the moment this client
// aborts (stream_gen's `finally: await upstream.aclose()`), so an abort really frees the slot. And with
// progress-based limits a slow-but-alive model is allowed to finish, while a jammed or stalled one is
// reported as LlmBusyError so callers wait and retry instead of spraying more models into the jam.

export class LlmBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmBusyError';
  }
}

export interface StreamLimits {
  /** Max wait for the FIRST token: covers queueing behind other jobs, a model swap and prompt prefill. */
  firstTokenMs: number;
  /** Max silence between tokens once the answer is flowing. */
  idleMs: number;
  /** Absolute cap for the whole call, however healthy it looks. */
  hardCapMs: number;
}

export interface StreamResult {
  content: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/** Defaults tuned for hex: a script is ~1300 tokens, so 27B dense (~10 tok/s) needs ~130 s, MoE models ~25 s. */
export const SCRIPT_LIMITS: StreamLimits = { firstTokenMs: 180_000, idleMs: 45_000, hardCapMs: 360_000 };
/** Short strict-audit calls are optional (callers skip the audit on failure), so they give up sooner. */
export const AUDIT_LIMITS: StreamLimits = { firstTokenMs: 60_000, idleMs: 30_000, hardCapMs: 150_000 };

export async function streamChatCompletion(
  baseUrl: string,
  body: Record<string, unknown>,
  limits: StreamLimits,
): Promise<StreamResult> {
  const ac = new AbortController();
  const t0 = Date.now();
  let reason = '';
  let phase: 'first token' | 'next token' = 'first token';
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const abortWith = (why: string) => {
    if (!reason) reason = why;
    ac.abort();
  };
  const armIdle = (ms: number) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => abortWith(`no ${phase} for ${Math.round(ms / 1000)}s`), ms);
  };
  const hardTimer = setTimeout(
    () => abortWith(`hit the ${Math.round(limits.hardCapMs / 1000)}s hard cap`),
    limits.hardCapMs,
  );
  armIdle(limits.firstTokenMs);

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ollama' },
      body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    if (!res.body) throw new Error('empty response body');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';
    let usage: any;

    const eatLine = (raw: string) => {
      const line = raw.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let obj: any;
      try {
        obj = JSON.parse(payload);
      } catch {
        return;
      }
      const piece = obj?.choices?.[0]?.delta?.content;
      if (typeof piece === 'string' && piece.length > 0) {
        content += piece;
        phase = 'next token';
      }
      if (obj?.usage) usage = obj.usage;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // Any bytes at all (including role/reasoning-only chunks) prove the runner is alive.
      armIdle(phase === 'first token' ? limits.firstTokenMs : limits.idleMs);
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        eatLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf.trim()) eatLine(buf);

    return {
      content: content.trim(),
      promptTokens: usage?.prompt_tokens,
      completionTokens: usage?.completion_tokens,
      totalTokens: usage?.total_tokens,
    };
  } catch (err) {
    if (ac.signal.aborted) {
      throw new LlmBusyError(
        `hex Ollama busy: ${reason || 'aborted'} (waited ${Math.round((Date.now() - t0) / 1000)}s)`,
      );
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(hardTimer);
  }
}
