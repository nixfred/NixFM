import { describe, expect, test } from 'bun:test';
import { prepareForTts } from './pronunciation.ts';

describe('Broadcast "live" homograph elimination across all voices including Larry (am_eric)', () => {
  test('never sends raw "live" or broken "lyve"/"livz" to Larry (am_eric) or other PocketTTS voices', () => {
    const cases: Array<[string, string]> = [
      ["We're live from Atlanta right now", "We're on the air from Atlanta right now."],
      ['We are live on air tonight', 'We are on the air tonight.'],
      ['plus a live community pulse', 'plus an active community pulse.'],
      ['before they turn into live radio', 'before they turn into on-air radio.'],
      ['they will answer live!', 'they will answer on the air!'],
      ['You can ask Larry live', 'You can ask Larry on the air.'],
      ['call in live right now', 'call in on the air right now.'],
      ['tuned in live from Austin', 'tuned in on the air from Austin.'],
      ["I'm correcting it live!", "I'm correcting it in real time!"],
      ["what's happening live.", "what's happening in real time."],
      ['NixNet runs live every day', 'Nix Net runs in real time every day.'],
      ['Fred is live', 'Fred is on the air.'],
      ['going live now', 'going on the air now.'],
      ['live data feed and live audio streams', 'real-time data feed and real-time audio streams.'],
      ['a live FM podcast', 'an on-air FM podcast.'],
      ['both live and working', 'both active and working.'],
    ];

    for (const voice of ['am_eric', 'alba', 'jean', 'stuart_bell']) {
      for (const [input, expected] of cases) {
        const out = prepareForTts(input, voice);
        expect(out).toBe(expected);
        expect(out).not.toMatch(/\b(?:live|lyve|livz)\b/i);
      }
    }
  });

  test('preserves genuine /lɪv/ verb uses like "live long and prosper" and "people who live inside"', () => {
    const verbs = [
      'to live long and prosper',
      'useful for people who live inside that environment',
      'they live in Atlanta',
      'we live in a wild world',
      'you can live without it',
    ];
    for (const voice of ['am_eric', 'jean']) {
      for (const line of verbs) {
        const out = prepareForTts(line, voice);
        expect(out).toMatch(/\blive\b/i);
        expect(out).not.toMatch(/\blyve\b/i);
      }
    }
  });

  test('pronounces repos and monorepos as "reepoes" (never "reepoz" / "repause")', () => {
    for (const voice of ['am_eric', 'anna', 'jean']) {
      expect(prepareForTts('Fred maintains 200 public repos and two monorepos on GitHub', voice)).toBe(
        'Fred maintains 200 public reepoes and two mono reepoes on GitHub.',
      );
    }
  });

  test('spells out API and APIs regardless of casing (never "Apeee")', () => {
    for (const voice of ['fantine', 'vera', 'am_eric']) {
      expect(prepareForTts('OpenAI-compatible api and REST APIs', voice)).toBe(
        'OpenAI-compatible A P I and Rest A P eyes.',
      );
    }
  });
});
