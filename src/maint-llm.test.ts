import { describe, expect, test } from 'bun:test';
import {
  chatMaintLlm,
  checkHexMaintSlot,
  checkMaintColabStatus,
  getMaintColabUsage,
  getMaintLlmConfig,
  isHexSlotSafeForMaint,
  stopMaintColabIfUnowned,
} from './maint-llm.ts';

describe('NIX/FM off-air maintenance LLM client (local hex default, Colab opt-in)', () => {
  test('defaults to local resident hex and never touches nnm Colab proxy unless opted in', () => {
    const cfg = getMaintLlmConfig({
      OLLAMA_URL: 'http://10.0.0.201:11439',
      OLLAMA_MODEL: 'gemma4:26b-a4b-it-qat',
      NIXFM_MAINT_LLM_URL: 'http://10.0.0.87:11437/v1',
      NIXFM_MAINT_LLM_MODEL: 'colab-radio-maint',
    });
    expect(cfg.backend).toBe('hex');
    expect(cfg.baseUrl).toBe('http://10.0.0.201:11439/v1');
    expect(cfg.rootUrl).toBe('http://10.0.0.201:11439');
    expect(cfg.model).toBe('gemma4:26b-a4b-it-qat');
    expect(cfg.caller).toBe('nixfm-maint');

    const optInColab = getMaintLlmConfig({
      NIXFM_MAINT_BACKEND: 'colab',
      NIXFM_MAINT_LLM_URL: 'http://10.0.0.87:11437',
      NIXFM_MAINT_LLM_MODEL: 'colab-radio-maint',
      NIXFM_MAINT_CALLER: 'nixfm-audit',
    });
    expect(optInColab.backend).toBe('colab');
    expect(optInColab.baseUrl).toBe('http://10.0.0.87:11437/v1');
    expect(optInColab.colabRootUrl).toBe('http://10.0.0.87:11437');
    expect(optInColab.model).toBe('colab-radio-maint');
    expect(optInColab.caller).toBe('nixfm-audit');

    const cpuOnly = getMaintLlmConfig({ NIXFM_MAINT_BACKEND: 'cpu' });
    expect(cpuOnly.backend).toBe('cpu');
  });

  test('isHexSlotSafeForMaint and checkHexMaintSlot guard resident VRAM, live queue floor, Q&A, and scripting stage', async () => {
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: true, queuedAudioSec: 220, pendingQuestions: 0, producerScripting: false,
      }).safe,
    ).toBe(true);
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: false, queuedAudioSec: 260, pendingQuestions: 0, producerScripting: false,
      }).safe,
    ).toBe(false);
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: true, queuedAudioSec: 175, pendingQuestions: 0, producerScripting: false,
      }).safe,
    ).toBe(false);
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: true, queuedAudioSec: 260, pendingQuestions: 1, producerScripting: false,
      }).safe,
    ).toBe(false);
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: true, queuedAudioSec: 260, pendingQuestions: 0, producerScripting: true,
      }).safe,
    ).toBe(false);
    expect(
      isHexSlotSafeForMaint({
        ok: true, resident: true, queuedAudioSec: null, pendingQuestions: null, producerScripting: false,
      }).safe,
    ).toBe(false);

    const mockFetch = (async (url: string) => {
      if (url.endsWith('/api/ps')) {
        return Response.json({
          models: [{ name: 'gemma4:26b-a4b-it-qat', context_length: 32768 }],
        });
      }
      if (url.endsWith('/api/now-playing')) {
        return Response.json({
          queuedLeadSec: 256,
          priorityLeadSec: 6,
          pendingQuestions: 0,
        });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const slot = await checkHexMaintSlot({
      model: 'gemma4:26b-a4b-it-qat',
      stationUrl: 'http://127.0.0.1:7700',
      fetchImpl: mockFetch,
    });
    expect(slot.ok).toBe(true);
    expect(slot.resident).toBe(true);
    expect(slot.contextLength).toBe(32768);
    expect(slot.queuedAudioSec).toBe(250);
    expect(slot.pendingQuestions).toBe(0);
    expect(slot.safe).toBe(true);
  });

  test('chatMaintLlm on default hex backend disables hidden reasoning, omits num_ctx, and marks hex-local 0 CU', async () => {
    const seen: { url: string; body: any }[] = [];
    const sse = [
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}],"usage":{"prompt_tokens":400,"completion_tokens":12}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const mockFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body || '{}')) });
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;

    const res = await chatMaintLlm({
      system: 'Return JSON only.',
      prompt: 'Audit transcripts.',
      env: {},
      fetchImpl: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.gpuTier).toBe('hex-local');
    expect(res.rateCuHr).toBe(0);
    expect(res.coldStart).toBe(false);
    expect(seen[0]?.url).toBe('http://10.0.0.201:11439/v1/chat/completions');
    expect(seen[0]?.body.stream).toBe(true);
    expect(seen[0]?.body.reasoning_effort).toBe('none');
    expect(seen[0]?.body.options?.num_ctx).toBeUndefined();
  });

  test('chatMaintLlm forces stream:true without num_ctx, parses : colab-meta and SSE chunks in opt-in colab mode', async () => {
    const seen: { url: string; headers: Record<string, string>; body: any }[] = [];
    const sse = [
      ': colab-warming\n\n',
      ': colab-meta {"gpu":"L4","model":"qwen3-coder:30b","cold":true,"warmMs":214000,"rateCuHr":2.73}\n\n',
      ': colab-loading\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"true}"}}],"usage":{"prompt_tokens":120,"completion_tokens":42}}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const mockFetch = (async (url: string, init: RequestInit) => {
      seen.push({
        url,
        headers: (init.headers || {}) as Record<string, string>,
        body: JSON.parse(String(init.body || '{}')),
      });
      return new Response(sse, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'x-colab-gpu-tier': 'L4',
        },
      });
    }) as unknown as typeof fetch;

    const res = await chatMaintLlm({
      system: 'Return JSON only.',
      prompt: 'Audit recent transcripts.',
      env: { NIXFM_MAINT_BACKEND: 'colab' },
      fetchImpl: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.content).toBe('{"ok":true}');
    expect(res.gpuTier).toBe('L4');
    expect(res.resolvedModel).toBe('qwen3-coder:30b');
    expect(res.coldStart).toBe(true);
    expect(res.warmMs).toBe(214000);
    expect(res.rateCuHr).toBe(2.73);
    expect(res.completionTokens).toBe(42);
    expect(seen[0]?.url).toBe('http://10.0.0.87:11437/v1/chat/completions');
    expect(seen[0]?.headers['x-nixnet-caller']).toBe('nixfm-maint');
    expect(seen[0]?.body.stream).toBe(true);
    expect(seen[0]?.body.options?.num_ctx).toBeUndefined();
  });

  test('a token-limit finish or late stream error invalidates a partial report', async () => {
    for (const final of [{choices:[{finish_reason:'length'}]}, {error:{message:'connection lost'}}]) {
      const events = [
        {choices:[{delta:{content:'{"factAndLoreFlags":['}}]},
        final,
        {choices:[],usage:{completion_tokens:2400}},
      ];
      const fetchImpl = (async () => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''))) as typeof fetch;
      const result = await chatMaintLlm({prompt:'audit', env: { NIXFM_MAINT_BACKEND: 'colab' }, fetchImpl});
      expect(result.ok).toBe(false);
      expect(result.completionTokens).toBe(2400);
      expect(result.error).toMatch(/truncated|connection lost/);
      expect(result.content).toBe('');
    }
  });

  test('checkMaintColabStatus, getMaintColabUsage, and stopMaintColabIfUnowned honor Core proxy contract', async () => {
    const calls: Array<{ url: string; method: string; caller: string }> = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: String(init?.method || 'GET'),
        caller: String((init?.headers as Record<string, string>)?.['x-nixnet-caller'] || ''),
      });
      if (url.includes('/colab/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            state: 'cold',
            active_gpu: null,
            in_flight: 0,
            idle_seconds: 0,
            core_lease_active: false,
            gpu_backoff_seconds: { L4: 116, A100: 1700 },
            est_rate_cu_hr: 0,
            last_cold_boot_ms: 264200,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/colab/usage')) {
        return new Response(
          JSON.stringify({ balance_cu: 2768.07, rate_cu_hr: 0, active_assignments: 0 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, stopped: false, reason: 'core_warm_lease' }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const st = await checkMaintColabStatus({ fetchImpl: mockFetch });
    expect(st.ok).toBe(true);
    expect(st.state).toBe('cold');
    expect(st.lastColdBootMs).toBe(264200);
    expect(st.l4BackoffSec).toBe(116);
    expect(st.sharedBackoffSec).toBe(0); // Other tiers are eligible.

    const usage = await getMaintColabUsage({ refresh: true, fetchImpl: mockFetch });
    expect(usage.ok).toBe(true);
    expect(usage.balanceCu).toBe(2768.07);

    const stop = await stopMaintColabIfUnowned({ fetchImpl: mockFetch });
    expect(stop.ok).toBe(true);
    expect(stop.stopped).toBe(false);
    expect(stop.reason).toBe('core_warm_lease');
    expect(calls[2]?.url).toContain('only_if_unowned=1');
    expect(calls[2]?.url).not.toContain('force=1');
    expect(calls.every((c) => c.caller === 'nixfm-maint')).toBe(true);
  });

  test('the shared route waits only until the first eligible GPU cooldown expires', async () => {
    const st = await checkMaintColabStatus({
      fetchImpl: (async () => Response.json({
        state: 'cold',
        gpu_backoff_seconds: { L4: 114, A100: 1150, G4: 80, H100: 1230, T4: 5 },
      })) as typeof fetch,
    });
    expect(st.l4BackoffSec).toBe(114);
    expect(st.sharedBackoffSec).toBe(80);
  });

  test('chatMaintLlm retries once on transient HTTP 503 and tracks reasoning_content in colab mode', async () => {
    let attempts = 0;
    const mockFetch = (async () => {
      attempts++;
      if (attempts === 1) {
        return new Response('all tiers busy', { status: 503, headers: { 'retry-after': '1' } });
      }
      const sse = [
        ': colab-meta {"gpu":"G4","model":"gpt-oss:120b","cold":false,"warmMs":0,"rateCuHr":4.5}\n\n',
        'data: {"choices":[{"delta":{"reasoning":"checking transcripts..."}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;

    const res = await chatMaintLlm({ prompt: 'test', env: { NIXFM_MAINT_BACKEND: 'colab' }, fetchImpl: mockFetch });
    expect(attempts).toBe(2);
    expect(res.ok).toBe(true);
    expect(res.content).toBe('{"ok":true}');
    expect(res.reasoningChars).toBe(23);
    expect(res.gpuTier).toBe('G4');
  });

  test('a configured CPU fallback never reopens allocation on a short 503', async () => {
    let attempts = 0;
    const result = await chatMaintLlm({
      prompt: 'test',
      env: { NIXFM_MAINT_BACKEND: 'colab', NIXFM_MAINT_CPU_DIR: '/test' },
      fetchImpl: (async () => {
        attempts++;
        return new Response('busy', {status:503, headers:{'retry-after':'1'}});
      }) as unknown as typeof fetch,
    });
    expect(attempts).toBe(1);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('HTTP 503');
  });

  test('chatMaintLlm fails fast without retrying when proxy sends capacity cooldown Retry-After > 15s', async () => {
    let attempts = 0;
    const mockFetch = (async () => {
      attempts++;
      return new Response('Colab GPU capacity cooldown active', {
        status: 503,
        headers: { 'retry-after': '120' },
      });
    }) as unknown as typeof fetch;

    const t0 = Date.now();
    const res = await chatMaintLlm({ prompt: 'test', env: { NIXFM_MAINT_BACKEND: 'colab' }, fetchImpl: mockFetch });
    expect(attempts).toBe(1);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('HTTP 503');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
