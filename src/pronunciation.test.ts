import { describe, expect, test } from 'bun:test';
import { cleanDisplay, prepareForTts, stripStageDirections } from './pronunciation.ts';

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

  test('strips acting stage directions like (giggles), (excitedly), *chuckles* and turns leading laughs into natural Haha/Heh', () => {
    const giggleLine = '(giggles) Dev bait? That’s like calling a fish sandwich "fishy" - but way more honest.';
    expect(cleanDisplay(giggleLine)).toBe('Haha, Dev bait? That’s like calling a fish sandwich "fishy" - but way more honest.');
    expect(prepareForTts(giggleLine, 'am_eric')).not.toMatch(/giggle/i);
    expect(prepareForTts(giggleLine, 'am_eric')).toMatch(/^Haha, Dev bait\?/);

    const excitedLine = "(excitedly) It's shameless mutual benefit! You paste your GitHub link, hit submit - and boom. We do the rest.";
    expect(cleanDisplay(excitedLine)).toBe("It's shameless mutual benefit! You paste your GitHub link, hit submit - and boom. We do the rest.");
    expect(prepareForTts(excitedLine, 'am_eric')).not.toMatch(/excitedly/i);

    // Excited cue on a flat sentence promotes opening sentence to exclamation for lively PocketTTS delivery
    expect(stripStageDirections('(excitedly) We just shipped the new radio engine. Check it out.')).toBe(
      'We just shipped the new radio engine! Check it out.',
    );

    // Asterisk and bracket stage directions + arbitrary -ly adverb directions are stripped
    expect(cleanDisplay('*chuckles* (sarcastically) Sure, [leans in] that will totally compile on the first try.')).toBe(
      'Heh, Sure, that will totally compile on the first try.',
    );

    // Legitimate non-stage parentheticals stay intact
    expect(cleanDisplay('Check out NixFM (nixfred.cloud) for Omarchy Radio (Part 1 of 12).')).toBe(
      'Check out NixFM (nixfred.cloud) for Omarchy Radio (Part 1 of 12).',
    );
  });

  test('pronounces host name Devon as "Devin" (quick dev-in, never "Dee-von") while display stays Devon', () => {
    expect(cleanDisplay("Devon and Devon's Proxmox rack")).toBe("Devon and Devon's Proxmox rack");
    for (const voice of ['am_eric', 'vera', 'paul']) {
      expect(prepareForTts("Devon and Devon's Proxmox rack", voice)).toBe("Devin and Devin's Proxmox rack.");
    }
  });

  test('pronounces RAM as the word "ram" (like battering ram, never letter-by-letter R-A-M) along with VRAM and zram', () => {
    expect(cleanDisplay('48 GB of RAM, 80 GB VRAM, and 16 GB zram')).toBe('48 GB of RAM, 80 GB VRAM, and 16 GB zram');
    for (const voice of ['am_eric', 'devon', 'vera', 'stuart_bell']) {
      const out = prepareForTts('48 GB of RAM, 80 GB VRAM, and 16 GB zram on GRUB RAID', voice);
      expect(out).toBe('48 gigabytes of ram, 80 gigabytes V ram, and 16 gigabytes Z ram on grub raid.');
      expect(out).not.toMatch(/\bRAM\b/);
    }
  });

  test('pronounces sweat/sweating/sweaty with short /ɛ/ ("swetting", never "sweeting") while display stays sweating', () => {
    expect(cleanDisplay('No sweat, Stuart is sweating over Omarchy v4.6.0-rc3')).toBe(
      'No sweat, Stuart is sweating over Omarchy v4.6.0-rc3',
    );
    const spoken = prepareForTts('No sweat, Stuart is sweating bullets and getting sweaty on Omarchy v4.6.0-rc3', 'am_eric');
    expect(spoken).toContain('No swet');
    expect(spoken).toContain('swetting');
    expect(spoken).toContain('swetty');
    expect(spoken).toContain('4 point 6 R C 3');
    expect(spoken).not.toMatch(/\bsweat/i);
  });

  test('pronounces "nah" / "nahh" as open "naah" (rhyming with "blah", never all-caps N-A-A) while display stays "nah" and names stay untouched', () => {
    expect(cleanDisplay('Nah, skip that. Wait, NAH! Ask Hannah, Jonah, and Savannah.')).toBe(
      'Nah, skip that. Wait, NAH! Ask Hannah, Jonah, and Savannah.',
    );
    for (const voice of ['am_eric', 'paul', 'anna', 'cosette', 'stuart_bell']) {
      const spoken = prepareForTts('Nah, skip that. Wait, NAH! And nahh, ask Hannah, Jonah, and Savannah.', voice);
      expect(spoken).toBe('naah, skip that. Wait, naah! And naah, ask Hannah, Jonah, and Savannah.');
      expect(spoken).not.toMatch(/\bnah\b/i);
      expect(spoken).not.toMatch(/\bNAA\b/);
    }
  });
});
