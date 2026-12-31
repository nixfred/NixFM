/**
 * Dedicated NIX/FM off-air maintenance LLM client.
 *
 * Default backend: yield-gated local `hex` (already-resident `gemma4:26b-a4b-it-qat`
 * on http://10.0.0.201:11439/v1, $0, zero VRAM swaps, zero num_ctx override).
 * Every review pass yields to live air whenever queued audio < 180s, a listener
 * question is pending, or nixfm-producer is actively scripting.
 *
 * Google Colab (nnm 10.0.0.87:11437) is strictly opt-in via NIXFM_MAINT_BACKEND=colab
 * so Colab quota/sessions remain 100% dedicated to Colab Factory.
 */

import { readFile } from 'node:fs/promises';
import { HEALTHY_AUDIO_SEC, queuedAudioSec, type QueueSnapshot } from './studio-format.ts';

// Only the station's CPU reviews and offline MP4 renders use this guard.
// MemFree excludes reclaimable file cache, which grows as the archive runs.
export function stationHasHeadroom(host: string, meminfo: string, load: number, cores: number): boolean {
  const station = host.split('.')[0] === 'nixfm';
  const field = station ? /^MemAvailable:\s+(\d+) kB$/m : /^MemFree:\s+(\d+) kB$/m;
  const kib = Number(meminfo.match(field)?.[1]);
  return Number.isSafeInteger(kib) && kib >= (station ? 6 : 3) * 1024 ** 2 &&
    Number.isFinite(load) && load >= 0 && cores > 0 && load <= cores;
}

export type MaintBackend = 'hex' | 'cpu' | 'colab';

export interface MaintLlmConfig {
  backend: MaintBackend;
  baseUrl: string;
  rootUrl: string;
  colabRootUrl: string;
  model: string;
  caller: string;
}

export interface HexMaintSlotStatus {
  ok: boolean;
  resident: boolean;
  residentModel: string | null;
  contextLength: number | null;
  queuedAudioSec: number | null;
  pendingQuestions: number | null;
  producerScripting: boolean;
  producerStage: string | null;
  safe: boolean;
  reason: string;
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

const DEFAULT_HEX_URL = 'http://10.0.0.201:11439';
const DEFAULT_HEX_MODEL = 'gemma4:26b-a4b-it-qat';
const DEFAULT_COLAB_LLM_URL = 'http://10.0.0.87:11437/v1';
const DEFAULT_COLAB_LLM_MODEL = 'colab-l4-qwen3-coder-30b';
const DEFAULT_CALLER = 'nixfm-maint';

export function resolveMaintBackend(
  env: Record<string, string | undefined> = process.env,
): MaintBackend {
  const raw = String(env.NIXFM_MAINT_BACKEND || '').trim().toLowerCase();
  if (raw === 'colab') return 'colab';
  if (raw === 'cpu') return 'cpu';
  return 'hex';
}

export function getMaintLlmConfig(
  env: Record<string, string | undefined> = process.env,
): MaintLlmConfig {
  const backend = resolveMaintBackend(env);
  const caller = String(env.NIXFM_MAINT_CALLER || DEFAULT_CALLER).trim() || DEFAULT_CALLER;
  const rawColab = String(env.NIXFM_MAINT_LLM_URL || DEFAULT_COLAB_LLM_URL)
    .trim()
    .replace(/\/+$/, '');
  const colabBaseUrl = rawColab.endsWith('/v1') ? rawColab : `${rawColab}/v1`;
  const colabRootUrl = colabBaseUrl.replace(/\/v1$/i, '');

  if (backend === 'colab') {
    const model =
      String(env.NIXFM_MAINT_LLM_MODEL || DEFAULT_COLAB_LLM_MODEL).trim() || DEFAULT_COLAB_LLM_MODEL;
    return {
      backend,
      baseUrl: colabBaseUrl,
      rootUrl: colabRootUrl,
      colabRootUrl,
      model,
      caller,
    };
  }

  // Default ('hex') and 'cpu': never route to nnm Colab proxy.
  const rawHex = String(env.NIXFM_MAINT_HEX_URL || env.OLLAMA_URL || DEFAULT_HEX_URL)
    .trim()
    .replace(/\/+$/, '');
  const rootUrl = rawHex.replace(/\/v1$/i, '');
  const baseUrl = `${rootUrl}/v1`;
  const model =
    String(env.NIXFM_MAINT_HEX_MODEL || env.OLLAMA_MODEL || DEFAULT_HEX_MODEL).trim() ||
    DEFAULT_HEX_MODEL;
  return { backend, baseUrl, rootUrl, colabRootUrl, model, caller };
}

/**
 * Pure safety gate for running an off-air maintenance pass on resident `hex`:
 * - Target model must ALREADY be loaded in VRAM (never trigger a model swap).
 * - Producer must not currently be scripting on `hex`.
 * - Station must have >= minQueuedSec (default 180s) of buffered regular audio
 *   and zero pending listener Q&A questions.
 */
export function isHexSlotSafeForMaint(input: {
  ok: boolean;
  resident: boolean;
  queuedAudioSec: number | null;
  pendingQuestions: number | null;
  producerScripting: boolean;
  minQueuedSec?: number;
  requireStationTelemetry?: boolean;
}): { safe: boolean; reason: string } {
  const minQueued = input.minQueuedSec ?? HEALTHY_AUDIO_SEC;
  const requireStation = input.requireStationTelemetry ?? true;
  if (!input.ok) return { safe: false, reason: 'Local hex Ollama unreachable' };
  if (!input.resident) return { safe: false, reason: 'Target model not resident in hex VRAM (refusing VRAM swap)' };
  if (input.producerScripting) return { safe: false, reason: 'Producer actively scripting on hex' };
  if (input.queuedAudioSec === null) {
    if (requireStation) return { safe: false, reason: 'Station queue telemetry unavailable' };
    return { safe: true, reason: 'Resident hex ready (station telemetry bypassed)' };
  }
  if ((input.pendingQuestions ?? 0) > 0) {
    return { safe: false, reason: `Yielding for ${input.pendingQuestions} pending listener question(s)` };
  }
  if (input.queuedAudioSec < minQueued) {
    return { safe: false, reason: `Yielding to live air (queued=${input.queuedAudioSec}s < ${minQueued}s floor)` };
  }
  return { safe: true, reason: `Resident hex ready (queued=${input.queuedAudioSec}s >= ${minQueued}s)` };
}

/**
 * Probe local `hex` Ollama (/api/ps), live station queue (/api/now-playing), and
 * optional local studio-pipeline.json to verify it is safe to run one review pass
 * without delaying live air or triggering any VRAM swap.
 */
export async function checkHexMaintSlot(
  opts: {
    model?: string;
    stationUrl?: string;
    pipelinePath?: string;
    minQueuedSec?: number;
    requireStationTelemetry?: boolean;
    timeoutMs?: number;
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  } = {},
): Promise<HexMaintSlotStatus> {
  const env = opts.env ?? process.env;
  const cfg = getMaintLlmConfig({ ...env, NIXFM_MAINT_BACKEND: 'hex' });
  const targetModel = (opts.model || cfg.model).trim() || cfg.model;
  const f = opts.fetchImpl || fetch;
  const timeoutMs = opts.timeoutMs ?? 4_000;
  const nowMs = opts.nowMs ?? Date.now();

  let ok = false;
  let resident = false;
  let residentModel: string | null = null;
  let contextLength: number | null = null;
  try {
    const psRes = await f(`${cfg.rootUrl}/api/ps`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (psRes.ok) {
      ok = true;
      const d = (await psRes.json()) as {
        models?: Array<{ name?: string; model?: string; context_length?: number }>;
      };
      const models = Array.isArray(d.models) ? d.models : [];
      const hit = models.find((m) => {
        const n = String(m.name || m.model || '').trim();
        return n === targetModel || (n.endsWith(':latest') && n.slice(0, -7) === targetModel);
      });
      if (hit) {
        resident = true;
        residentModel = String(hit.name || hit.model || targetModel);
        if (typeof hit.context_length === 'number' && hit.context_length > 0) {
          contextLength = hit.context_length;
        }
      } else if (models[0]) {
        residentModel = String(models[0].name || models[0].model || '') || null;
      }
    }
  } catch {}

  let queuedSec: number | null = null;
  let pendingQuestions: number | null = null;
  const stationUrl = (opts.stationUrl || env.NIXFM_STATION_URL || 'http://127.0.0.1:7700')
    .trim()
    .replace(/\/+$/, '');
  if (stationUrl) {
    try {
      const npRes = await f(`${stationUrl}/api/now-playing`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (npRes.ok) {
        const snap = (await npRes.json()) as QueueSnapshot;
        const q = queuedAudioSec(snap);
        if (q !== undefined) queuedSec = q;
        if (typeof snap.pendingQuestions === 'number') pendingQuestions = snap.pendingQuestions;
      }
    } catch {}
  }

  let producerScripting = false;
  let producerStage: string | null = null;
  if (opts.pipelinePath) {
    try {
      const raw = JSON.parse(await readFile(opts.pipelinePath, 'utf8')) as {
        stage?: string;
        updatedAt?: string;
      };
      producerStage = typeof raw.stage === 'string' ? raw.stage : null;
      const updatedMs = raw.updatedAt ? Date.parse(raw.updatedAt) : NaN;
      const fresh = Number.isFinite(updatedMs) && nowMs - updatedMs >= -5_000 && nowMs - updatedMs < 90_000;
      if (producerStage === 'scripting' && fresh) {
        producerScripting = true;
      }
    } catch {}
  }

  const verdict = isHexSlotSafeForMaint({
    ok,
    resident,
    queuedAudioSec: queuedSec,
    pendingQuestions,
    producerScripting,
    minQueuedSec: opts.minQueuedSec,
    requireStationTelemetry: opts.requireStationTelemetry,
  });

  return {
    ok,
    resident,
    residentModel,
    contextLength,
    queuedAudioSec: queuedSec,
    pendingQuestions,
    producerScripting,
    producerStage,
    safe: verdict.safe,
    reason: verdict.reason,
  };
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

  const timeoutMs = Math.max(60_000, opts.timeoutMs ?? (cfg.backend === 'hex' ? 240_000 : 540_000));
  const ac = new AbortController();
  let hardTimedOut = false;
  const hardTimer = setTimeout(() => {
    hardTimedOut = true;
    ac.abort();
  }, timeoutMs);

  let gpuTier = cfg.backend === 'hex' ? 'hex-local' : '';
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

  const payloadObj: Record<string, unknown> = {
    model: requestedModel,
    messages,
    max_tokens: opts.maxTokens ?? 2600,
    temperature: opts.temperature ?? 0.2,
    stream: true,
    stream_options: { include_usage: true },
  };
  // Disable hidden reasoning traces on local resident gemma4 so JSON completes fast within budget.
  if (cfg.backend === 'hex') {
    payloadObj.reasoning_effort = 'none';
  }
  const payload = JSON.stringify(payloadObj);

  try {
    let res: Response | null = null;
    // Bounded retry (max 1) only for short transient Colab proxy 503s (Retry-After <= 15s).
    // Local hex never hammers on 503; it yields back to the caller's live-air safety gate.
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await f(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nixnet-caller': cfg.caller,
        },
        // Always stream:true and omit options.num_ctx so resident VRAM stays pinned with zero reloads.
        body: payload,
        signal: ac.signal,
      });
      if (
        cfg.backend !== 'colab' ||
        res.status !== 503 ||
        attempt === 1 ||
        (opts.env ?? process.env).NIXFM_MAINT_CPU_DIR?.trim()
      ) {
        break;
      }
      const rawRetry = Number(res.headers.get('retry-after'));
      if (Number.isFinite(rawRetry) && rawRetry > 15) break;
      const retrySec = Math.max(1, Math.min(15, Number.isFinite(rawRetry) && rawRetry > 0 ? rawRetry : 10));
      await res.text().catch(() => '');
      await new Promise((r) => setTimeout(r, retrySec * 1000));
    }

    if (!res) {
      throw new Error(`No HTTP response from ${cfg.backend} maintenance endpoint`);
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
