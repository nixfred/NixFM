import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FRED_CREW_HOST_INFO,
  FRED_VOICE_KEY,
  FredCrewScheduler,
  isFredVoice,
  isFredVoiceEnabled,
  prepareTextForFredElevenLabs,
} from './fred-voice.ts';
import { buildLiveCruiseUndertonePrompt } from './omarchy-cruise.ts';
import { prepareForTts } from './pronunciation.ts';

describe('Fred Nix ElevenLabs v4 Crew Voice, 2x/hr Scheduler & Station-Wide Cruise Undertone', () => {
  test('identifies fred_elevenlabs voice and preserves natural Live from while applying tech lexicon', () => {
    expect(isFredVoice(FRED_VOICE_KEY)).toBe(true);
    expect(isFredVoice('am_eric')).toBe(false);
    expect(FRED_CREW_HOST_INFO.voice).toBe('fred_elevenlabs');
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: 'sk_test_123' })).toBe(true);
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: '' })).toBe(false);
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: 'sk_test_123', FRED_CREW_ENABLED: '0' })).toBe(false);

    const fredSpoken = prepareTextForFredElevenLabs('Live from the Omarchy Cruise aboard the SS Omarchy!');
    expect(fredSpoken).toContain('Live from the omartchi Cruise');
    expect(fredSpoken).toContain('S S omartchi');

    // PocketTTS voices still rewrite "Live from" -> "on the air from" to avoid /lɪv/ drift!
    const pocketSpoken = prepareForTts('Live from the Omarchy Cruise aboard the SS Omarchy!', 'jean');
    expect(pocketSpoken.toLowerCase()).toContain('on the air from');
    expect(pocketSpoken).toContain('S S omartchi');
  });

  test('FredCrewScheduler enforces 2x/hour (28-min) crew cadence and public Q&A cooldown with disk persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-fred-crew-'));
    try {
      const env = { ELEVENLABS_API_KEY: 'sk_test_key' };
      const sched = new FredCrewScheduler(dir, 28, 8);
      await sched.load();

      const t0 = 1_800_000_000_000;
      expect(sched.isCrewDropDue(t0, env)).toBe(true);
      expect(sched.shouldJoinPublicQa(t0, env)).toBe(true);

      await sched.recordAppearance('talk', 'With Fred Nix: Local AI Stack', t0);
      expect(sched.isCrewDropDue(t0 + 15 * 60_000, env)).toBe(false);
      expect(sched.isCrewDropDue(t0 + 28 * 60_000, env)).toBe(true);

      await sched.recordAppearance('qa', 'How does hex run local models?', t0 + 1 * 60_000);
      expect(sched.shouldJoinPublicQa(t0 + 5 * 60_000, env)).toBe(false);
      expect(sched.shouldJoinPublicQa(t0 + 10 * 60_000, env)).toBe(true);

      // Fresh instance reloads state cleanly from disk
      const reloaded = new FredCrewScheduler(dir, 28, 8);
      await reloaded.load();
      expect(reloaded.getState().totalAppearances).toBe(2);
      expect(reloaded.getState().totalQaAnswers).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('buildLiveCruiseUndertonePrompt injects Live from the Omarchy Cruise, live port, clock, weather, and Fred link mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-cruise-under-'));
    try {
      const regular = await buildLiveCruiseUndertonePrompt(dir, { segmentKind: 'news' });
      expect(regular).toContain('Live from the Omarchy Cruise');
      expect(regular).toContain('SS Omarchy');
      expect(regular).toContain('ACTIVE SEASON STORY ARC');

      const withFred = await buildLiveCruiseUndertonePrompt(dir, { isFredInBooth: true, segmentKind: 'talk' });
      expect(withFred).toContain('FRED NIX');
      expect(withFred).toContain('Live from the Omarchy Cruise');

      const stationId = await buildLiveCruiseUndertonePrompt(dir, { segmentKind: 'station-id' });
      expect(stationId).toContain('Live from the Omarchy Cruise');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
