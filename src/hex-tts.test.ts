import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HEX_TTS_VOICE_SET,
  isHexTtsCircuitOpen,
  isHexTtsEnabled,
  isHexTtsVoice,
  prepareTextForHexTts,
  resetHexTtsCircuitBreaker,
  synthesizeHexTtsBatch,
  synthesizeHexTtsTurn,
} from './hex-tts.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe('hex-tts local GPU Qwen3-TTS routing & batching', () => {
  test('routes all 10 locked core cast voices to hex-tts while keeping cruise/atl guest voices on local CPU', () => {
    for (const v of [
      'fred_elevenlabs',
      'stuart_bell',
      'am_eric',
      'jean',
      'paul',
      'fantine',
      'cosette',
      'vera',
      'anna',
      'eponine',
    ]) {
      expect(isHexTtsVoice(v)).toBe(true);
    }
    expect(isHexTtsVoice('cruise_tokyo_f')).toBe(false);
    expect(isHexTtsVoice('cruise_dj_hype')).toBe(false);
    expect(isHexTtsVoice('atl_barista_f')).toBe(false);
    expect(isHexTtsEnabled({})).toBe(true);
    expect(isHexTtsEnabled({ HEX_TTS_ENABLED: '0' })).toBe(false);
  });

  test('only Nixfred gets Oh-ma-che across Hex voice aliases', () => {
    for (const voice of HEX_TTS_VOICE_SET) {
      const name = ['fred', 'fred_elevenlabs'].includes(voice) ? 'Oh-ma-che' : 'omartchi';
      expect(prepareTextForHexTts("OMARCHY, omarchy's SS Omarchy!", voice)).toBe(
        `${name}, ${name}'s S S ${name}!`,
      );
    }
  });

  test('prepares clean neural pronunciation and enforces Fred zero-profanity + first-person', () => {
    const fredLine = prepareTextForHexTts('Fred thinks this damn WiFi on the SS Omarchy is awesome on NIX/FM!', 'fred_elevenlabs');
    expect(fredLine.toLowerCase()).not.toContain('damn');
    expect(fredLine).toContain('I think');
    expect(fredLine).toContain('S S Oh-ma-che');
    expect(fredLine).toContain('Wi-Fi');
    expect(fredLine).toContain('Nicks F M');

    const stuartLine = prepareTextForHexTts('Welcome to NIX/FM on the SS Omarchy!', 'stuart_bell');
    expect(stuartLine.toLowerCase()).toContain('omartchi');
    expect(stuartLine).toContain('Nicks F M');

    // Qwen3-TTS drifts broadcast "Live on/from" to verb /lɪv/ ("live in a house"),
    // so prepareTextForHexTts MUST rewrite broadcast "live" across ALL voices (including Fred)!
    for (const voice of ['fred_elevenlabs', 'stuart_bell', 'am_eric', 'jean', 'fantine', 'cosette', 'vera']) {
      const onNix = prepareTextForHexTts('Live on NIX/FM at NixFM.com!', voice);
      expect(onNix).not.toMatch(/\blive\b/i);
      expect(onNix).toContain('On the air with Nicks F M at Nicks F M dot com');

      const fromOrbit = prepareTextForHexTts('Live from Orbit aboard Station NIX-1 on NIX FM!', voice);
      expect(fromOrbit).not.toMatch(/\blive\b/i);
      expect(fromOrbit).toContain('On the air from Orbit aboard Station Nicks One on Nicks F M');

      const verbKeep = prepareTextForHexTts('We live in Atlanta right now.', voice);
      expect(verbKeep).toMatch(/\blive in Atlanta\b/i);
    }
  });

  test('synthesizes single turn via /speak and batches multi-turn episodes via /speak-batch with clean fallback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-hex-tts-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const fakeWav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2048, 7)]);
    let batchRequests = 0;
    const spoken: string[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/speak') {
          spoken.push((await req.json() as { text: string }).text);
          return new Response(fakeWav, { headers: { 'Content-Type': 'audio/wav' } });
        }
        if (u.pathname === '/speak-batch') {
          batchRequests += 1;
          const body = (await req.json()) as { items: Array<{ voice: string; text: string }> };
          spoken.push(...body.items.map(item => item.text));
          return Response.json({
            ok: true,
            results: body.items.map((_, i) => ({
              index: i,
              wavBase64: fakeWav.toString('base64'),
              durationSec: 4.5 + i,
            })),
          });
        }
        return new Response('not found', { status: 404 });
      },
    });
    cleanups.push(() => srv.stop(true));
    const url = `http://127.0.0.1:${srv.port}`;

    // 1. Single /speak
    const singleOut = join(dir, 'single.wav');
    const singleDur = await synthesizeHexTtsTurn('Hello Omarchy on NIX/FM!', 'fred', singleOut, {
      url,
      probeDuration: async () => 3.25,
    });
    expect(singleDur).toBe(3.25);
    expect((await readFile(singleOut)).byteLength).toBe(fakeWav.byteLength);

    // 2. Batched /speak-batch skips non-hex voices cleanly and writes eligible turns in order
    const out0 = join(dir, 't0.wav');
    const out1 = join(dir, 't1.wav');
    const out2 = join(dir, 't2.wav');
    const map = await synthesizeHexTtsBatch(
      [
        { text: 'Welcome aboard the SS Omarchy!', voice: 'stuart_bell', outWav: out0 },
        { text: 'Local guest line!', voice: 'cruise_tokyo_f', outWav: out1 },
        { text: "I'm Fred Nix, live on NIX/FM with Omarchy!", voice: 'fred_elevenlabs', outWav: out2 },
      ],
      { url },
    );
    expect(batchRequests).toBe(1);
    expect(spoken).toEqual([
      'Hello Oh-ma-che on Nicks F M!',
      'Welcome aboard the S S omartchi!',
      "I'm Fred Nicks, on the air with Nicks F M with Oh-ma-che!",
    ]);
    expect(map.get(0)).toBe(4.5);
    expect(map.has(1)).toBe(false);
    expect(map.get(2)).toBe(5.5);
    expect((await readFile(out0)).byteLength).toBe(fakeWav.byteLength);
    expect((await readFile(out2)).byteLength).toBe(fakeWav.byteLength);

    // 3. Unreachable server returns empty map cleanly without throwing
    const failMap = await synthesizeHexTtsBatch(
      [
        { text: 'Turn 1', voice: 'am_eric', outWav: join(dir, 'f0.wav') },
        { text: 'Turn 2', voice: 'cosette', outWav: join(dir, 'f1.wav') },
      ],
      { url: 'http://127.0.0.1:1', timeoutMs: 500 },
    );
    expect(failMap.size).toBe(0);

    // 4. Circuit breaker trips immediately on default-env failure so a single timeout never stalls 10 turns!
    resetHexTtsCircuitBreaker();
    expect(isHexTtsCircuitOpen()).toBe(false);
    await synthesizeHexTtsBatch(
      [
        { text: 'Turn 1', voice: 'am_eric', outWav: join(dir, 'cb0.wav') },
        { text: 'Turn 2', voice: 'cosette', outWav: join(dir, 'cb1.wav') },
      ],
      { env: { HEX_TTS_URL: 'http://127.0.0.1:1' }, timeoutMs: 400 },
    );
    expect(isHexTtsCircuitOpen()).toBe(true);
    resetHexTtsCircuitBreaker();
  });
});
