/**
 * Dedicated NIX/FM off-air maintenance LLM client routed to NixCore's shared
 * Google Colab GPU proxy on nnm (10.0.0.87:11437 over vmbr0 LAN).
 *
 * Strictly decoupled from live-air OLLAMA_URL (10.0.0.201:11439) so live show
 * generation on hex stays 100% uncontended and untouched.
 */

// Only the station's CPU reviews and offline MP4 renders use this guard.
// MemFree excludes reclaimable file cache, which grows as the archive runs.
export function stationHasHeadroom(host: string, meminfo: string, load: number, cores: number): boolean {
  const station = host.split('.')[0] === 'nixfm';
  const field = station ? /^MemAvailable:\s+(\d+) kB$/m : /^MemFree:\s+(\d+) kB$/m;
  const kib = Number(meminfo.match(field)?.[1]);
  return Number.isSafeInteger(kib) && kib >= (station ? 6 : 3) * 1024 ** 2 &&
    Number.isFinite(load) && load >= 0 && cores > 0 && load <= cores;
}

export interface MaintLlmConfig {
  baseUrl: string;
  colabRootUrl: string;
  model: string;
  caller: string;
}

// The shared proxy routes can reuse a warm GPU on any of these tiers.
export const SHARED_COLAB_TIERS = ['L4', 'A100', 'G4', 'H100'];

export interface MaintColabStatus {
  ok: boolean;
  state: 'cold' | 'warming' | 'warm' | 'offline';
  activeGpu?: string | null;
  resolvedModel?: string | null;
  inFlight: number;
  idleSeconds: number;
  coreLeaseActive: boolean;
  l4BackoffSec?: number;
  sharedBackoffSec?: number;
  estRateCuHr: number;
  lastColdBootMs: number;
  error?: string;
}

export interface MaintColabUsage {
  ok: boolean;
  balanceCu: number | null;
  rateCuHr: number;
  activeAssignments: number;
  error?: string;
}

export interface MaintColabStopResult {
  ok: boolean;
  stopped: boolean;
  reason: string;
  error?: string;
}

export interface MaintLlmResult {
  ok: boolean;
  content: string;
  requestedModel: string;
  resolvedModel: string;
  gpuTier: string;
  coldStart: boolean;
  warmMs: number;
  ttftMs: number;
  decodeMs: number;
  elapsedMs: number;
  rateCuHr: number;
  promptTokens?: number;
  completionTokens?: number;
  tokPerSec?: number;
  reasoningChars?: number;
  baseUrl: string;
  error?: string;
}

const DEFAULT_MAINT_LLM_URL = 'http://10.0.0.87:11437/v1';
const DEFAULT_MAINT_LLM_MODEL = 'colab-l4-qwen3-coder-30b';
const DEFAULT_CALLER = 'nixfm-maint';

export function getMaintLlmConfig(
  env: Record<string, string | undefined> = process.env,
): MaintLlmConfig {
  // Never fall back to live-air OLLAMA_URL so maintenance sweeps cannot contend with hex.
  const rawUrl = String(env.NIXFM_MAINT_LLM_URL || DEFAULT_MAINT_LLM_URL)
    .trim()
    .replace(/\/+$/, '');
  const baseUrl = rawUrl.endsWith('/v1') ? rawUrl : `${rawUrl}/v1`;
  const colabRootUrl = baseUrl.replace(/\/v1$/i, '');
  const model =
    String(env.NIXFM_MAINT_LLM_MODEL || DEFAULT_MAINT_LLM_MODEL).trim() || DEFAULT_MAINT_LLM_MODEL;
  const caller = String(env.NIXFM_MAINT_CALLER || DEFAULT_CALLER).trim() || DEFAULT_CALLER;
  return { baseUrl, colabRootUrl, model, caller };
}

export async function checkMaintColabStatus(
  opts: {
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MaintColabStatus> {
  const cfg = getMaintLlmConfig(opts.env);
  const f = opts.fetchImpl || fetch;
  try {
    const res = await f(`${cfg.colabRootUrl}/colab/status`, {
      method: 'GET',
      headers: { 'x-nixnet-caller': cfg.caller },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
    if (!res.ok) {
      return {
        ok: false,
        state: 'offline',
        inFlight: 0,
        idleSeconds: 0,
        coreLeaseActive: false,
        estRateCuHr: 0,
        lastColdBootMs: 0,
        error: `HTTP ${res.status}`,
      };
    }
    const d = (await res.json()) as Record<string, any>;
    const st = d.state === 'warm' || d.state === 'warming' || d.state === 'cold' ? d.state : 'cold';
    // The proxy only lists tiers with an active cooldown. A missing tier is eligible.
    const backoff = (tier: string) => Math.max(0, Number(d.gpu_backoff_seconds?.[tier]) || 0);
    return {
      ok: Boolean(d.ok ?? true),
      state: st,
      activeGpu: d.active_gpu ?? null,
      resolvedModel: d.resolved_model ?? null,
      inFlight: Number(d.in_flight || 0),
      idleSeconds: Number(d.idle_seconds || 0),
      coreLeaseActive: Boolean(d.core_lease_active),
      l4BackoffSec: backoff('L4'),
      sharedBackoffSec: Math.min(...SHARED_COLAB_TIERS.map(backoff)),
      estRateCuHr: Number(d.est_rate_cu_hr || 0),
      lastColdBootMs: Number(d.last_cold_boot_ms || 0),
    };
  } catch (err) {
    return {
      ok: false,
      state: 'offline',
      inFlight: 0,
      idleSeconds: 0,
      coreLeaseActive: false,
      estRateCuHr: 0,
      lastColdBootMs: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getMaintColabUsage(
  opts: {
    refresh?: boolean;
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MaintColabUsage> {
  const cfg = getMaintLlmConfig(opts.env);
  const f = opts.fetchImpl || fetch;
  try {
    const q = opts.refresh ? '?refresh=1' : '';
    const res = await f(`${cfg.colabRootUrl}/colab/usage${q}`, {
      method: 'GET',
      headers: { 'x-nixnet-caller': cfg.caller },
      signal: AbortSignal.timeout(opts.timeoutMs ?? (opts.refresh ? 15_000 : 5_000)),
    });
    if (!res.ok) {
      return { ok: false, balanceCu: null, rateCuHr: 0, activeAssignments: 0, error: `HTTP ${res.status}` };
    }
    const d = (await res.json()) as Record<string, any>;
    return {
      ok: d.balance_cu !== undefined && d.balance_cu !== null,
      balanceCu: typeof d.balance_cu === 'number' ? d.balance_cu : null,
      rateCuHr: Number(d.rate_cu_hr || 0),
      activeAssignments: Number(d.active_assignments || 0),
      ...(d.error ? { error: String(d.error) } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      balanceCu: null,
      rateCuHr: 0,
      activeAssignments: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Safely release an unowned Colab GPU VM immediately after a NIX/FM batch finishes.
 * Never passes force=1 so Core's active requests or 300s warm lease are always respected.
 */
export async function stopMaintColabIfUnowned(
  opts: {
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MaintColabStopResult> {
  const cfg = getMaintLlmConfig(opts.env);
  const f = opts.fetchImpl || fetch;
  try {
    const url = `${cfg.colabRootUrl}/colab/stop?caller=${encodeURIComponent(cfg.caller)}&only_if_unowned=1`;
    const res = await f(url, {
      method: 'POST',
      headers: { 'x-nixnet-caller': cfg.caller },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 35_000),
    });
    if (!res.ok) {
      return { ok: false, stopped: false, reason: `http_${res.status}`, error: `HTTP ${res.status}` };
    }
    const d = (await res.json()) as Record<string, any>;
    return {
      ok: Boolean(d.ok ?? true),
      stopped: Boolean(d.stopped),
      reason: String(d.reason || (d.stopped ? 'stopped' : 'skipped')),
    };
  } catch (err) {
    return {
      ok: false,
      stopped: false,
      reason: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Stream a completion from Core's shared Colab proxy using SSE keepalives (: colab-warming /
 * : colab-loading / : colab-meta) and full phase timing telemetry.
 */
export async function chatMaintLlm(opts: {
  prompt: string;
  system?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<MaintLlmResult> {
  const t0 = Date.now();
  const cfg = getMaintLlmConfig(opts.env);
  const requestedModel = (opts.model || cfg.model).trim() || cfg.model;
  const f = opts.fetchImpl || fetch;

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (opts.system?.trim()) messages.push({ role: 'system', content: opts.system.trim() });
  messages.push({ role: 'user', content: opts.prompt });

  const timeoutMs = Math.max(60_000, opts.timeoutMs ?? 540_000);
  const ac = new AbortController();
  let hardTimedOut = false;
  const hardTimer = setTimeout(() => {
    hardTimedOut = true;
    ac.abort();
  }, timeoutMs);

  let gpuTier = '';
  let resolvedModel = requestedModel;
  let coldStart = false;
  let warmMs = 0;
  let rateCuHr = 0;
  let firstTokenAt = 0;
  let content = '';
  let reasoningChars = 0;
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let streamError = '';

  const payload = JSON.stringify({
    model: requestedModel,
    messages,
    max_tokens: opts.maxTokens ?? 2600,
    temperature: opts.temperature ?? 0.2,
    stream: true,
    stream_options: { include_usage: true },
  });

  try {
    let res: Response | null = null;
    // Bounded retry (max 1) only for short transient 503s (Retry-After <= 15s).
    // When the proxy signals a capacity cooldown (Retry-After > 15s), fail fast immediately.
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await f(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nixnet-caller': cfg.caller,
        },
        // Always stream:true and omit options.num_ctx per Core's shared proxy contract.
        body: payload,
        signal: ac.signal,
      });
      // The scheduled batch can finish locally. Do not start a second allocation chain.
      if (res.status !== 503 || attempt === 1 || (opts.env ?? process.env).NIXFM_MAINT_CPU_DIR?.trim()) break;
      const rawRetry = Number(res.headers.get('retry-after'));
      if (Number.isFinite(rawRetry) && rawRetry > 15) break;
      const retrySec = Math.max(1, Math.min(15, Number.isFinite(rawRetry) && rawRetry > 0 ? rawRetry : 10));
      await res.text().catch(() => '');
      await new Promise((r) => setTimeout(r, retrySec * 1000));
    }

    if (!res) {
      throw new Error('No HTTP response from Colab proxy');
    }

    const headerGpu = res.headers.get('x-colab-gpu-tier');
    if (headerGpu) gpuTier = headerGpu;

    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      return {
        ok: false,
        content: '',
        requestedModel,
        resolvedModel,
        gpuTier,
        coldStart,
        warmMs,
        ttftMs: 0,
        decodeMs: 0,
        elapsedMs: Date.now() - t0,
        rateCuHr,
        baseUrl: cfg.baseUrl,
        error: `HTTP ${res.status}: ${raw.slice(0, 300)}`,
      };
    }

    if (!res.body) {
      return {
        ok: false,
        content: '',
        requestedModel,
        resolvedModel,
        gpuTier,
        coldStart,
        warmMs,
        ttftMs: 0,
        decodeMs: 0,
        elapsedMs: Date.now() - t0,
        rateCuHr,
        baseUrl: cfg.baseUrl,
        error: 'Empty SSE response body',
      };
    }

    const eatLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      if (line.startsWith(':')) {
        if (line.startsWith(': colab-meta ')) {
          try {
            const meta = JSON.parse(line.slice(': colab-meta '.length)) as Record<string, any>;
            if (typeof meta.gpu === 'string') gpuTier = meta.gpu;
            if (typeof meta.model === 'string') resolvedModel = meta.model;
            if (typeof meta.cold === 'boolean') coldStart = meta.cold;
            if (typeof meta.warmMs === 'number') warmMs = meta.warmMs;
            if (typeof meta.rateCuHr === 'number') rateCuHr = meta.rateCuHr;
          } catch {}
        }
        return;
      }
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const obj = JSON.parse(payload) as Record<string, any>;
        if (obj.error?.message) {
          streamError = String(obj.error.message);
          return;
        }
        if (obj.choices?.[0]?.finish_reason === 'length') {
          streamError = 'Review truncated at the completion token limit';
        }
        const reasoningDelta =
          obj.choices?.[0]?.delta?.reasoning ?? obj.choices?.[0]?.delta?.reasoning_content;
        if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
          if (!firstTokenAt) firstTokenAt = Date.now();
          reasoningChars += reasoningDelta.length;
        }
        const delta = obj.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          if (!firstTokenAt) firstTokenAt = Date.now();
          content += delta;
        }
        const msgFallback = obj.choices?.[0]?.message?.content;
        if (!content && typeof msgFallback === 'string' && msgFallback.length > 0) {
          if (!firstTokenAt) firstTokenAt = Date.now();
          content = msgFallback;
        }
        if (obj.usage) {
          if (typeof obj.usage.prompt_tokens === 'number') promptTokens = obj.usage.prompt_tokens;
          if (typeof obj.usage.completion_tokens === 'number') completionTokens = obj.usage.completion_tokens;
        }
      } catch {}
    };

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        eatLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf.trim()) eatLine(buf);

    const endMs = Date.now();
    const elapsedMs = endMs - t0;
    const trimmed = content.trim();
    const ttftMs = firstTokenAt ? firstTokenAt - t0 : 0;
    const decodeMs = firstTokenAt ? Math.max(1, endMs - firstTokenAt) : 0;
    const estTokens =
      completionTokens ??
      (trimmed.length + reasoningChars > 0
        ? Math.max(1, Math.round((trimmed.length + reasoningChars) / 4))
        : 0);
    const tokPerSec = decodeMs > 0 && estTokens > 0 ? Number(((estTokens * 1000) / decodeMs).toFixed(1)) : undefined;

    // Nonempty partial output must never turn a failed audit into success.
    if (streamError) {
      return {
        ok: false,
        content: '',
        requestedModel,
        resolvedModel,
        gpuTier,
        coldStart,
        warmMs,
        ttftMs,
        decodeMs,
        elapsedMs,
        rateCuHr,
        ...(reasoningChars > 0 ? { reasoningChars } : {}),
        baseUrl: cfg.baseUrl,
        promptTokens,
        completionTokens,
        error: streamError,
      };
    }

    return {
      ok: trimmed.length > 0,
      content: trimmed,
      requestedModel,
      resolvedModel,
      gpuTier,
      coldStart,
      warmMs,
      ttftMs,
      decodeMs,
      elapsedMs,
      rateCuHr,
      promptTokens,
      completionTokens,
      tokPerSec,
      ...(reasoningChars > 0 ? { reasoningChars } : {}),
      baseUrl: cfg.baseUrl,
      ...(trimmed ? {} : { error: reasoningChars > 0 ? 'Empty content (exhausted max_tokens during reasoning)' : 'Empty completion content' }),
    };
  } catch (err) {
    return {
      ok: false,
      content: '',
      requestedModel,
      resolvedModel,
      gpuTier,
      coldStart,
      warmMs,
      ttftMs: 0,
      decodeMs: 0,
      elapsedMs: Date.now() - t0,
      rateCuHr,
      baseUrl: cfg.baseUrl,
      error: hardTimedOut
        ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(hardTimer);
  }
}
