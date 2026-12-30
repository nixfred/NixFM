import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  enforceFredFirstPerson,
  FRED_CLOSE_MIC_MASTER_AF,
  FRED_CREW_HOST_INFO,
  FRED_CREW_PERSONA_BLOCK,
  FRED_VOICE_KEY,
  FredCrewScheduler,
  isFredVoice,
  isFredVoiceEnabled,
  isQuestionAddressedToFred,
  prepareTextForFredElevenLabs,
  sanitizeFredSpokenLine,
  scrubFredProfanity,
} from './fred-voice.ts';
import { buildLiveCruiseUndertonePrompt, isOmarchyCruiseAll200Mode } from './omarchy-cruise.ts';
import { prepareForTts } from './pronunciation.ts';

describe('Fred Nix Permanent Every-3-Segments ElevenLabs v4 Voice & All-200 Ship-Only Cruise Mode', () => {
  test('the Fred fallback uses the same surname and station pronunciation as the local voice', () => {
    expect(prepareTextForFredElevenLabs("I'm Fred Nix. You're listening to NIX/FM. Visit NixFM.com.")).toBe(
      "I'm Fred Nicks. You're listening to Nicks F M. Visit Nicks F M dot com.",
    );
  });

  test('identifies fred_elevenlabs voice, preserves natural Live from, and detects direct questions to Fred', () => {
    expect(isFredVoice(FRED_VOICE_KEY)).toBe(true);
    expect(isFredVoice('am_eric')).toBe(false);
    expect(FRED_CREW_HOST_INFO.voice).toBe('fred_elevenlabs');
    expect(FRED_CLOSE_MIC_MASTER_AF).toContain('equalizer=f=520:t=q:w=1.3:g=-3.8');
    expect(FRED_CLOSE_MIC_MASTER_AF).toContain('treble=g=3.2:f=6200');
    expect(FRED_CLOSE_MIC_MASTER_AF).not.toContain('acompressor');
    expect(FRED_CLOSE_MIC_MASTER_AF).toContain('loudnorm=I=-18.5:TP=-2.5:LRA=7');
    expect(FRED_CLOSE_MIC_MASTER_AF).toContain('start_threshold=-52dB');
    expect(FRED_CLOSE_MIC_MASTER_AF).toContain('apad=pad_dur=0.14');
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: 'sk_test_123' })).toBe(true);
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: '', HEX_TTS_ENABLED: '1' })).toBe(true);
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: '', HEX_TTS_ENABLED: '0' })).toBe(false);
    expect(isFredVoiceEnabled({ ELEVENLABS_API_KEY: 'sk_test_123', FRED_CREW_ENABLED: '0' })).toBe(false);

    expect(isQuestionAddressedToFred('Hey Fred, what GPU runs on hex?')).toBe(true);
    expect(isQuestionAddressedToFred('Question for @nixfred about Omarchy')).toBe(true);
    expect(isQuestionAddressedToFred('What Linux kernel is shipping?')).toBe(false);

    expect(isOmarchyCruiseAll200Mode({})).toBe(true);
    expect(isOmarchyCruiseAll200Mode({ OMARCHY_CRUISE_ALL_200: '0' })).toBe(false);

    const fredSpoken = prepareTextForFredElevenLabs('Live from the Omarchy Cruise aboard the SS Omarchy!');
    expect(fredSpoken).toContain('Live from the Oh-ma-che Cruise');
    expect(fredSpoken).toContain('S S Oh-ma-che');

    // PocketTTS voices still rewrite "Live from" -> "on the air from" to avoid /lɪv/ drift!
    const pocketSpoken = prepareForTts('Live from the Omarchy Cruise aboard the SS Omarchy!', 'jean');
    expect(pocketSpoken.toLowerCase()).toContain('on the air from');
    expect(pocketSpoken).toContain('S S omartchi');
  });

  test('FredCrewScheduler defaults to every-segment (every 1) cadence on local GPU and supports explicit multi-segment cadences', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-fred-crew-'));
    const previous = process.env.FRED_CREW_EVERY_N_SEGMENTS;
    try {
      delete process.env.FRED_CREW_EVERY_N_SEGMENTS;
      const env = { ELEVENLABS_API_KEY: 'sk_test_key' };
      // Default ($0 local hex GPU): Fred is in EVERY segment and EVERY public Q&A!
      const sched = new FredCrewScheduler(dir);
      expect(sched.everyNSegments).toBe(1);
      await sched.load();
      expect(sched.isCrewDropDue(env)).toBe(true);
      await sched.recordAppearance('station', 'NX-011 (With Fred Nix)');
      expect(sched.isCrewDropDue(env)).toBe(true);

      const t0 = 1_800_000_000_000;
      await sched.recordAppearance('qa', 'General question', t0);
      expect(sched.shouldJoinPublicQa('Random question about Wayland', t0 + 10_000, env)).toBe(true);
      expect(sched.shouldJoinPublicQa('Hey Fred, how do you like orbit?', t0 + 10_000, env)).toBe(true);

      // Fresh instance reloads disk state cleanly
      const reloaded = new FredCrewScheduler(dir);
      await reloaded.load();
      expect(reloaded.getState().totalAppearances).toBe(2);
      expect(reloaded.getState().totalQaAnswers).toBe(1);

      // Explicit every-2 cadence + 5-min QA cooldown still works when configured
      const dir2 = await mkdtemp(join(tmpdir(), 'nixfm-fred-crew2-'));
      try {
        const alt = new FredCrewScheduler(dir2, 2, 5);
        await alt.load();
        expect(alt.isCrewDropDue(env)).toBe(true);
        await alt.recordAppearance('cruise', 'OC-001');
        expect(alt.isCrewDropDue(env)).toBe(false);
        await alt.recordOtherSegment();
        expect(alt.isCrewDropDue(env)).toBe(true);
        await alt.recordAppearance('qa', 'General question', t0);
        expect(alt.shouldJoinPublicQa('Random question about Wayland', t0 + 60_000, env)).toBe(false);
        expect(alt.shouldJoinPublicQa('Hey Fred, how do you like orbit?', t0 + 60_000, env)).toBe(true);
      } finally {
        await rm(dir2, { recursive: true, force: true });
      }
    } finally {
      if (previous === undefined) delete process.env.FRED_CREW_EVERY_N_SEGMENTS;
      else process.env.FRED_CREW_EVERY_N_SEGMENTS = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('buildLiveCruiseUndertonePrompt keeps hosts & Fred strictly on the ship with zero Atlanta studio framing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-cruise-under-'));
    const previous = process.env.OMARCHY_CRUISE_ENABLED;
    try {
      process.env.OMARCHY_CRUISE_ENABLED = "1";
      const regular = await buildLiveCruiseUndertonePrompt(dir, { segmentKind: 'news' });
      expect(regular).toContain('Live from the Omarchy Cruise');
      expect(regular).toContain('SS Omarchy');
      expect(regular).toContain('NEVER SAY "FROM ATLANTA"');

      const withFred = await buildLiveCruiseUndertonePrompt(dir, { isFredInBooth: true, segmentKind: 'talk' });
      expect(withFred).toContain('RIGHT ON BOARD THE SS OMARCHY');

      const stationId = await buildLiveCruiseUndertonePrompt(dir, { segmentKind: 'station-id' });
      expect(stationId).toContain('NO ATLANTA STUDIO');
    } finally {
      if (previous === undefined) delete process.env.OMARCHY_CRUISE_ENABLED;
      else process.env.OMARCHY_CRUISE_ENABLED = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('permanently enforces ZERO profanity for Fred Nix in persona prompt, scrubFredProfanity(), and ElevenLabs prep without touching clean words', () => {
    expect(FRED_CREW_PERSONA_BLOCK).toContain('ZERO PROFANITY');
    expect(FRED_CREW_PERSONA_BLOCK).toContain('Fred NEVER curses');

    expect(
      scrubFredProfanity('What the hell is this bullshit? Holy shit, that damn build is badass and I am pissed off!'),
    ).toBe('What on earth is this nonsense? No way, that darn build is awesome and I am ticked off!');

    expect(
      scrubFredProfanity('Stop talking shit about the fucking server, crap happens, hell yeah!'),
    ).toBe('Stop talking trash about the seriously server, junk happens, heck yeah!');

    // Must NEVER corrupt clean words containing curse substrings (Nassau, shell, hello, class, bass, assistant, scrap, damage)
    const cleanLine = 'Hello from Nassau! Check the shell class, bass line, assistant, scrap logs, and shift damage.';
    expect(scrubFredProfanity(cleanLine)).toBe(cleanLine);

    // prepareTextForFredElevenLabs automatically enforces zero profanity before ElevenLabs v4
    const fredPrepared = prepareTextForFredElevenLabs('Damn right, no bullshit on the SS Omarchy in Nassau!');
    expect(fredPrepared).not.toMatch(/\b(?:damn|bullshit|shit|hell|fuck|crap|ass|pissed)\b/i);
    expect(fredPrepared).toContain('Darn right');
    expect(fredPrepared).toContain('nonsense');
    expect(fredPrepared).toContain('Nah-saw');
  });

  test('enforces first-person speech for Fred Nix without breaking genuine self-intros or nixfred.com', () => {
    expect(FRED_CREW_PERSONA_BLOCK).toContain('FIRST-PERSON SPEECH HARD RULE');

    // Real OC-087 & OC-070 transcripts that slipped into third person
    expect(
      enforceFredFirstPerson('We all know Fred invented it, while Larry is back in Atlanta enforcing it.'),
    ).toBe('We all know I invented it, while Larry is back in Atlanta enforcing it.');

    expect(
      enforceFredFirstPerson('A waiter just dropped a receipt addressed to Fred Nix and NixNet Cruise R&D!'),
    ).toBe('A waiter just dropped a receipt addressed to me and NixNet Cruise R&D!');

    expect(
      enforceFredFirstPerson("Fred's hex box runs great and Fred loves Omarchy, so tell Fred if anything breaks."),
    ).toBe('My hex box runs great and I love Omarchy, so tell me if anything breaks.');

    expect(
      enforceFredFirstPerson("Fred's been working on Fred's 200 repos while Fred and the crew sail."),
    ).toBe("I've been working on my 200 repos while the crew and I sail.");

    // Genuine self-introductions and nixfred.com MUST stay intact!
    expect(
      enforceFredFirstPerson("Hey everybody, I'm Fred Nix live from the SS Omarchy! Check out nixfred.com."),
    ).toBe("Hey everybody, I'm Fred Nix live from the SS Omarchy! Check out nixfred.com.");

    // Combined guard enforces BOTH first person AND zero profanity
    expect(
      sanitizeFredSpokenLine("Wait, what the hell? Fred built that damn box for Fred Nix!"),
    ).toBe('Wait, what on earth? I built that darn box for me!');
  });
});
