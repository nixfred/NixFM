import { afterEach, describe, expect, test } from 'bun:test';
import { LlmBusyError, streamChatCompletion } from './llm-stream.ts';

type Step = { delayMs: number; data: string };

function sse(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}
function delta(text: string) {
  return sse({ choices: [{ delta: { content: text } }] });
}

let server: ReturnType<typeof Bun.serve> | null = null;
let closedEarly = false;

function serve(steps: Step[], opts?: { status?: number }) {
  closedEarly = false;
  server = Bun.serve({
    port: 0,
    fetch(req) {
      if (opts?.status) return new Response('boom', { status: opts.status });
      let cancelled = false;
      const stream = new ReadableStream({
        async start(controller) {
          for (const s of steps) {
            await Bun.sleep(s.delayMs);
            if (cancelled) return;
            controller.enqueue(new TextEncoder().encode(s.data));
          }
          controller.close();
        },
        cancel() {
          cancelled = true;
          closedEarly = true;
        },
      });
      void req;
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

afterEach(() => {
  server?.stop(true);
  server = null;
});

const BODY = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };

describe('streamChatCompletion', () => {
  test('assembles streamed deltas and reads usage from the final chunk', async () => {
    const url = serve([
      { delayMs: 5, data: delta('Hello ') },
      { delayMs: 5, data: delta('world') },
      { delayMs: 5, data: sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }) },
      { delayMs: 5, data: 'data: [DONE]\n\n' },
    ]);
    const r = await streamChatCompletion(url, BODY, { firstTokenMs: 1000, idleMs: 1000, hardCapMs: 5000 });
    expect(r.content).toBe('Hello world');
    expect(r.promptTokens).toBe(10);
    expect(r.completionTokens).toBe(2);
    expect(r.totalTokens).toBe(12);
  });

  test('handles an SSE line split across network chunks', async () => {
    const full = delta('split-line');
    const url = serve([
      { delayMs: 5, data: full.slice(0, 18) },
      { delayMs: 5, data: full.slice(18) },
    ]);
    const r = await streamChatCompletion(url, BODY, { firstTokenMs: 1000, idleMs: 1000, hardCapMs: 5000 });
    expect(r.content).toBe('split-line');
  });

  test('a slow but steady stream is allowed to finish past the idle limit overall', async () => {
    const url = serve(Array.from({ length: 6 }, (_, i) => ({ delayMs: 60, data: delta(`t${i} `) })));
    // total ~360 ms, idleMs 150 ms: only a flat total timeout would have killed it
    const r = await streamChatCompletion(url, BODY, { firstTokenMs: 500, idleMs: 150, hardCapMs: 5000 });
    expect(r.content).toBe('t0 t1 t2 t3 t4 t5');
  });

  test('no first token in time -> LlmBusyError, and the upstream connection is closed', async () => {
    const url = serve([{ delayMs: 2000, data: delta('late') }]);
    const t0 = Date.now();
    await expect(
      streamChatCompletion(url, BODY, { firstTokenMs: 150, idleMs: 1000, hardCapMs: 5000 }),
    ).rejects.toBeInstanceOf(LlmBusyError);
    expect(Date.now() - t0).toBeLessThan(1500);
    await Bun.sleep(100);
    expect(closedEarly).toBe(true); // proves the abort reaches the server, which is what frees hex's slot
  });

  test('stalling mid-stream -> LlmBusyError naming the next token', async () => {
    const url = serve([
      { delayMs: 5, data: delta('start ') },
      { delayMs: 2000, data: delta('never') },
    ]);
    const err = await streamChatCompletion(url, BODY, { firstTokenMs: 1000, idleMs: 150, hardCapMs: 5000 }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(LlmBusyError);
    expect(String(err.message)).toContain('next token');
  });

  test('hard cap stops a stream that keeps trickling', async () => {
    const url = serve(Array.from({ length: 50 }, () => ({ delayMs: 50, data: delta('x') })));
    const err = await streamChatCompletion(url, BODY, { firstTokenMs: 1000, idleMs: 1000, hardCapMs: 300 }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(LlmBusyError);
    expect(String(err.message)).toContain('hard cap');
  });

  test('an HTTP error is a plain Error, NOT LlmBusyError (so model fallback still applies)', async () => {
    const url = serve([], { status: 500 });
    const err = await streamChatCompletion(url, BODY, { firstTokenMs: 1000, idleMs: 1000, hardCapMs: 5000 }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(LlmBusyError);
    expect(String(err.message)).toContain('HTTP 500');
  });
});
