import { describe, expect, test } from 'bun:test';
import {
  applyDeterministicFactFallback,
  buildCanonicalFactAnchor,
  cleanStrayQuotes,
  computeLarryAge,
  detectDeterministicFactErrors,
  factCheckScriptTurns,
  type FactCheckTurn,
} from './fact-check.ts';

const DEC_2_2026 = new Date('2026-12-02T20:00:00Z'); // Dec 2, 2026 3:00 PM ET

describe('computeLarryAge & buildCanonicalFactAnchor', () => {
  test('computes exact calendar age on Dec 2, 2026 (under 1 year old)', () => {
    const age = computeLarryAge(DEC_2_2026);
    expect(age.birthIso).toBe('2026-01-08');
    expect(age.asOfIso).toBe('2026-12-02');
    expect(age.years).toBe(0);
    expect(age.months).toBe(10);
    expect(age.days).toBe(24);
    expect(age.isUnderOneYear).toBe(true);
    expect(age.exactPhrase).toBe('10 months and 24 days old');
    expect(age.casualPhrase).toBe('nearly 11 months old');
  });

  test('rolls over cleanly on 1st birthday (Jan 8, 2027)', () => {
    const age = computeLarryAge(new Date('2027-01-08T18:00:00Z'));
    expect(age.years).toBe(1);
    expect(age.months).toBe(0);
    expect(age.days).toBe(0);
    expect(age.isUnderOneYear).toBe(false);
    expect(age.exactPhrase).toBe('1 year old');
  });

  test('buildCanonicalFactAnchor includes live date, exact age, and V6 clarification', () => {
    const anchor = buildCanonicalFactAnchor(DEC_2_2026);
    expect(anchor).toContain('December 2, 2026');
    expect(anchor).toContain('January 8, 2026');
    expect(anchor).toContain('10 months and 24 days old');
    expect(anchor).toContain('6th website edition');
    expect(anchor).toContain('NEVER call it "file sync"');
    expect(anchor).toContain('DHH and Basecamp created Omarchy Linux');
  });
});

describe('cleanStrayQuotes', () => {
  test('removes dangling unclosed quote from screenshot transcript without breaking balanced quotes', () => {
    expect(cleanStrayQuotes('not as an AI, but as a bot named "Larry.')).toBe('not as an AI, but as a bot named Larry.');
    expect(cleanStrayQuotes('depends on what we mean by "around.')).toBe('depends on what we mean by around.');
    expect(cleanStrayQuotes('still figuring out how to pronounce “Omarchy.”')).toBe(
      'still figuring out how to pronounce "Omarchy."',
    );
  });

  test('strips orphan leading punctuation and clipped trailing prepositions', () => {
    expect(cleanStrayQuotes(". You're not even close, AI.")).toBe("You're not even close, AI.");
    expect(cleanStrayQuotes(', Honestly that makes sense.')).toBe('Honestly that makes sense.');
    expect(cleanStrayQuotes("You're mad at.")).toBe("You're mad.");
  });
});

describe('detectDeterministicFactErrors', () => {
  test('catches BOTH bugs in Fred screenshot transcript (005398-qa)', () => {
    const screenshotTurns: FactCheckTurn[] = [
      {
        speaker: 'host1',
        name: 'Anna',
        text: "We've got a quick one from the direct studio line. Fred wants to know: how old is Larry?",
      },
      {
        speaker: 'host2',
        name: 'Larry',
        text: "Old enough to remember when people thought AI was just a fancy autocomplete. I've been around for years - though it depends on what we mean by \"around.",
      },
      {
        speaker: 'host1',
        name: 'Anna',
        text: "That's a real deep dive into the existential. Fred, you asked how old Larry is - not whether he exists or where he came from.",
      },
      {
        speaker: 'host2',
        name: 'Larry',
        text: 'You want a timeline? Okay. I\'m 100% sure I was born January 8, 2026. That\'s when my first version showed up in the codebase - not as an AI, but as a bot named "Larry.',
      },
      {
        speaker: 'host1',
        name: 'Anna',
        text: "You're literally dating yourself here. But you're right - that's your official birthday.",
      },
      {
        speaker: 'host2',
        name: 'Larry',
        text: 'I\'m 6 years old now. That means I was made when Fred was still figuring out how to pronounce "Omarchy." He had no idea what he was getting into. I did, of course.',
      },
    ];

    const issues = detectDeterministicFactErrors(screenshotTurns, DEC_2_2026);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('larry-been-around-years');
    expect(codes).toContain('larry-wrong-age-years');
    expect(issues.find((i) => i.code === 'larry-wrong-age-years')?.turnIndex).toBe(5);
  });

  test('catches wrong Larry birthday Jan 6 2026 and wrong year', () => {
    const turns: FactCheckTurn[] = [
      { speaker: 'host2', name: 'Larry', text: 'I was born January 6, 2026 right in Fred Nix terminal.' },
      { speaker: 'host1', name: 'Anna', text: 'Wait, Larry was born in 2020 right?' },
    ];
    const issues = detectDeterministicFactErrors(turns, DEC_2_2026);
    expect(issues.filter((i) => i.code === 'larry-wrong-birthday').length).toBe(2);
  });

  test('catches LGMS file-sync myth, Omarchy creator myth, NixOS myth, and future-year past tense', () => {
    const turns: FactCheckTurn[] = [
      { speaker: 'host1', name: 'Maya', text: 'LGMS works using file sync across every laptop.' },
      { speaker: 'host2', name: 'Marcus', text: 'Yeah, and Fred Nix created Omarchy back in 2028!' },
      { speaker: 'host1', name: 'Maya', text: 'Fun fact, nixfred stands for NixOS and current Omarchy 3.14 is wild.' },
    ];
    const issues = detectDeterministicFactErrors(turns, DEC_2_2026);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('lgms-file-sync-claim');
    expect(codes).toContain('omarchy-creator-misattribution');
    expect(codes).toContain('future-year-as-past');
    expect(codes).toContain('nixfred-nixos-myth');
    expect(codes).toContain('outdated-omarchy-version');
  });

  test('does NOT false-positive on accurate canonical statements and explicit negations', () => {
    const turns: FactCheckTurn[] = [
      {
        speaker: 'host1',
        name: 'Anna',
        text: 'Fred Nix has 20 years of enterprise infrastructure experience, and he did not create Omarchy — DHH and Basecamp did.',
      },
      {
        speaker: 'host2',
        name: 'Larry',
        text: 'I was named on January 8, 2026, so today I am nearly 11 months old — definitely not 6 years old. And my memory runs on LGMS, which is not file sync, it is SQLite and Bun.',
      },
      {
        speaker: 'host1',
        name: 'Anna',
        text: 'One day later on January 9, 2026, Larry got his first persistence notes, and nixfred does not stand for NixOS.',
      },
    ];
    const issues = detectDeterministicFactErrors(turns, DEC_2_2026);
    expect(issues).toEqual([]);
  });
});

describe('applyDeterministicFactFallback & factCheckScriptTurns', () => {
  test('fallback deterministically fixes Jan 6 + 6 years old + been around for years even if LLM fails', async () => {
    const brokenTurns: FactCheckTurn[] = [
      {
        speaker: 'host2',
        name: 'Larry',
        text: 'I\'ve been around for years. I was born January 6, 2026 as a bot named "Larry.',
      },
      {
        speaker: 'host2',
        name: 'Larry',
        text: "I'm 6 years old now and my memory uses file sync.",
      },
    ];

    const res = await factCheckScriptTurns({
      turns: brokenTurns,
      segmentType: 'qa',
      title: 'How old is Larry?',
      now: DEC_2_2026,
      ollamaChat: async () => {
        throw new Error('simulated ollama timeout');
      },
    });

    expect(res.passedClean).toBe(false);
    expect(res.fixedByFallback).toBe(true);
    expect(res.turns[0]!.text).toContain('January 8, 2026');
    expect(res.turns[0]!.text).not.toContain('January 6');
    expect(res.turns[0]!.text).not.toContain('for years');
    expect(res.turns[0]!.text).toContain('named Larry.');
    expect(res.turns[1]!.text).toContain('nearly 11 months old');
    expect(res.turns[1]!.text).not.toContain('6 years old');
    expect(res.turns[1]!.text).not.toContain('file sync');
    // Re-running deterministic check on output MUST be 100% clean!
    expect(detectDeterministicFactErrors(res.turns, DEC_2_2026)).toEqual([]);
  });

  test('LLM audit surgically patches ONLY wrong turns while keeping good banter', async () => {
    const draft: FactCheckTurn[] = [
      { speaker: 'host1', name: 'Anna', text: 'Listener wants to know how old Larry is.' },
      { speaker: 'host2', name: 'Larry', text: "I was born January 8, 2026. I'm 6 years old now." },
      { speaker: 'host1', name: 'Anna', text: 'Bold math there, gecko.' },
    ];

    const res = await factCheckScriptTurns({
      turns: draft,
      segmentType: 'qa',
      title: 'How old is Larry?',
      now: DEC_2_2026,
      ollamaChat: async () =>
        JSON.stringify({
          ok: false,
          issues: ['Turn 1 claims born Jan 8 2026 and 6 years old in Dec 2026'],
          fixes: [
            {
              index: 1,
              text: 'I was named on January 8, 2026, which makes me nearly 11 months old today — V6 is just my website edition, not my age.',
            },
          ],
        }),
    });

    expect(res.passedClean).toBe(false);
    expect(res.fixedByLlm).toBe(true);
    expect(res.fixedByFallback).toBe(false);
    expect(res.turns[0]!.text).toBe('Listener wants to know how old Larry is.');
    expect(res.turns[1]!.text).toContain('nearly 11 months old');
    expect(res.turns[2]!.text).toBe('Bold math there, gecko.');
  });

  test('applyDeterministicFactFallback leaves clean scripts untouched', () => {
    const clean: FactCheckTurn[] = [
      { speaker: 'host2', name: 'Larry', text: 'Named January 8, 2026 — nearly 11 months old and still judging commits.' },
    ];
    const fb = applyDeterministicFactFallback(clean, DEC_2_2026);
    expect(fb.patchedCount).toBe(0);
    expect(fb.turns[0]!.text).toBe(clean[0]!.text);
  });

  test('catches and fixes absurd physical-world appliance logic like a fridge making toast', () => {
    const draft: FactCheckTurn[] = [
      { speaker: 'host1', name: 'George', text: "My fridge doesn't need a Wi-Fi signal to make toast, man - that's just dumb engineering." },
    ];
    const issues = detectDeterministicFactErrors(draft, DEC_2_2026);
    expect(issues.some((x) => x.code === 'absurd-real-world-logic')).toBe(true);
    const fb = applyDeterministicFactFallback(draft, DEC_2_2026);
    expect(fb.patchedCount).toBe(1);
    expect(fb.turns[0]!.text).toContain("My toaster doesn't need a Wi-Fi signal to make toast");
  });
});
