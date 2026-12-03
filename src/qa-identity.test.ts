import { describe, expect, test } from 'bun:test';
import {
  buildPublicListenerIdentityBlock,
  detectHarshListenerTone,
  detectMisaddressedAsFred,
  extractPublicMentionedSite,
} from './qa-identity.ts';
import { computeSfxCalibrationGainDb, SFX_TARGET_MEAN_DB } from './sfx-library.ts';

describe('Public Q&A Caller Identity Guardrail (never misaddress callers as Fred)', () => {
  test('catches every real misaddressing pattern observed in today transcripts', () => {
    expect(detectMisaddressedAsFred('That is surprisingly heavy, Fred.')).not.toBeNull();
    expect(detectMisaddressedAsFred('I know this much, Fred: blockchains take time.')).not.toBeNull();
    expect(detectMisaddressedAsFred("Fred, that's a direct studio ping from your engineering partner.")).not.toBeNull();
    expect(detectMisaddressedAsFred("You know what that means, Fred. He's building something real.")).not.toBeNull();
    expect(detectMisaddressedAsFred('Hey Fred, thanks for calling in from Goodyear Arizona!')).not.toBeNull();
    expect(detectMisaddressedAsFred("Oh man, Gregory, that's a direct studio ping from your engineering partner.")).not.toBeNull();
    expect(detectMisaddressedAsFred("It's not just herdr anymore - it's a collaborative brain dump.")).not.toBeNull();
    expect(detectMisaddressedAsFred('You are not even being subtle about it.')).not.toBeNull();
  });

  test('allows genuine third-person mentions of Fred while addressing the real caller', () => {
    expect(detectMisaddressedAsFred('Hey Gregory, appreciate you calling in from Goodyear Arizona! Fred built NIX/FM to run 100% locally.')).toBeNull();
    expect(detectMisaddressedAsFred('Great shoutout from SledgeHammer45 on X Live! Glad you love the call-in booth.')).toBeNull();
    expect(detectMisaddressedAsFred('InTheoryTV from Fort Collins asks if we tried Inkling 2 on our network yet.')).toBeNull();
    expect(detectMisaddressedAsFred("Honestly, Fred's lab box in Atlanta handles all of this locally without cloud bills.")).toBeNull();
  });

  test('builds clear public listener identity prompt block naming the real caller', () => {
    const blk = buildPublicListenerIdentityBlock('Gregory', 'Goodyear Arizona');
    expect(blk).toContain('Gregory (Goodyear Arizona) — NOT Fred!');
    expect(blk).toContain('Address them ONLY as "Gregory"');
    expect(blk).toContain('LISTENER & BUILDER KINDNESS LAW');
  });
});

describe('Listener Kindness Guardrail & Public Site Extraction (NEVER harsh on listeners)', () => {
  test('catches harsh/dismissive lines from the myoslabs.com incident and similar snark', () => {
    expect(detectHarshListenerTone("It's a very sparse website, friend. Nothing but a single heading.")).not.toBeNull();
    expect(detectHarshListenerTone('I am guessing it was bought for a song, maybe from a .tk.')).not.toBeNull();
    expect(detectHarshListenerTone('This feels like a student project testing the waters.')).not.toBeNull();
    expect(detectHarshListenerTone("It is free and basic, friend.")).not.toBeNull();
    expect(detectHarshListenerTone("That is vague enough to mislead people into thinking it's bigger.")).not.toBeNull();
    expect(detectHarshListenerTone('It is just another wrapper and a waste of time.')).not.toBeNull();
  });

  test('allows warm, enthusiastic listener spotlights and playful Fred ribbing', () => {
    expect(
      detectHarshListenerTone(
        "m'yos Labs is super clean! I love how i-am-logger organized myos, vogix, baud, pr4xis, and rust-template under one crisp umbrella — go click the link in your browser and star their work!",
      ),
    ).toBeNull();
    expect(
      detectHarshListenerTone(
        "Fred still forgets to reboot his own lab box, but our listener built a seriously clever Rust CLI here.",
      ),
    ).toBeNull();
  });

  test('extracts public listener websites and GitHub repos safely while blocking SSRF and filenames', () => {
    const bare = extractPublicMentionedSite('What do you think of myoslabs.com?');
    expect(bare?.raw).toBe('myoslabs.com');
    expect(bare?.url).toBe('https://myoslabs.com/');
    expect(bare?.githubRepo).toBeNull();

    const gh = extractPublicMentionedSite('Can you check out github.com/reverb256/miner-pbo-tuner please');
    expect(gh?.githubRepo).toEqual({ owner: 'reverb256', repo: 'miner-pbo-tuner' });

    // Never confuse filenames, version numbers, emails, X links, or private/SSRF targets with listener sites
    expect(extractPublicMentionedSite('Does tts.py use index.html on Omarchy 4.6rc1?')).toBeNull();
    expect(extractPublicMentionedSite('Email me at dev@myoslabs.com')).toBeNull();
    expect(extractPublicMentionedSite('Check https://x.com/nixfred/status/1234567890')).toBeNull();
    expect(extractPublicMentionedSite('Check http://127.0.0.1:8080/admin or http://10.0.0.46/status or https://hex.tail0940f.ts.net')).toBeNull();
  });

  test('SFX loudness calibration pulls loud SFX firmly under host level and caps whisper boosts', () => {
    // Hot SFX like ENCRYPTION_SCRAMBLE (-16.2 dB) must be attenuated straight down to SFX_TARGET_MEAN_DB (-28 dB)
    expect(computeSfxCalibrationGainDb(-16.2)).toBeCloseTo(SFX_TARGET_MEAN_DB - -16.2, 1);
    expect(computeSfxCalibrationGainDb(-16.2)).toBeLessThan(-10);
    // Quiet vinyl crackle (-39.7 dB) capped at +6 dB max so delicate textures stay subtle
    expect(computeSfxCalibrationGainDb(-39.7)).toBe(6);
  });
});
