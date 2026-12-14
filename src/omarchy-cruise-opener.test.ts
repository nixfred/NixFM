import { describe, expect, test } from 'bun:test';
import {
  CRUISE_OPENER_CAST,
  CRUISE_OPENER_META,
  CRUISE_OPENER_SCRIPT,
  getCruiseOpenerWordCount,
} from './omarchy-cruise-opener.ts';
import { prepareForTts } from './pronunciation.ts';
import { VALID_SFX_KINDS } from './sfx-library.ts';

describe('SS Omarchy 8-Minute Grand Embarkation Opener (All 9 Hosts)', () => {
  test('features all 9 NIX/FM studio voices, valid SFX, a Deck 12 music drop, and ~8-minute word budget', () => {
    const turns = CRUISE_OPENER_SCRIPT.filter((x) => x.kind === 'turn');
    const hostsPresent = new Set(turns.map((t) => t.host));
    expect(hostsPresent.size).toBe(9);
    for (const key of Object.keys(CRUISE_OPENER_CAST)) {
      expect(hostsPresent.has(key as any)).toBe(true);
    }

    const musicDrops = CRUISE_OPENER_SCRIPT.filter((x) => x.kind === 'musicDrop');
    expect(musicDrops.length).toBe(1);

    const sfxItems = CRUISE_OPENER_SCRIPT.filter((x) => x.kind === 'sfx');
    expect(sfxItems.length).toBeGreaterThanOrEqual(8);
    for (const s of sfxItems) {
      expect(VALID_SFX_KINDS.has(s.sfx)).toBe(true);
    }

    const words = getCruiseOpenerWordCount();
    // Calibrated against live PocketTTS (2.78 wps) + 12s music drop + SFX -> ~8 minutes!
    expect(words).toBeGreaterThanOrEqual(1200);
    expect(words).toBeLessThanOrEqual(1550);
  });

  test('sets up all 14 global ports, all 12 parody tech celebs, all 5 season arcs, and passes clean TTS hygiene', () => {
    const allText = CRUISE_OPENER_SCRIPT.filter((x) => x.kind === 'turn')
      .map((x) => x.text)
      .join('\n');

    for (const port of [
      'Miami', 'Nassau', 'Cozumel', 'Cartagena', 'Rio de Janeiro', 'Cape Town',
      'Lisbon', 'Barcelona', 'Amalfi Coast', 'Santorini', 'Reykjavik',
      'Singapore', 'Tokyo', 'Sydney', 'Bora Bora',
    ]) {
      expect(allText).toContain(port);
    }

    for (const celeb of [
      'David Heinemeier-Fastlane', 'Benson Wang', 'Stan Allman', 'Marco Amodei',
      'Lars Torvald', 'The Subprimeagen', 'Elton Tusk', 'Zack Muckerberg',
      'Dan Miesler', 'Simeon Willis', 'Viktor Karpath', 'Leo T-Three',
    ]) {
      expect(allText).toContain(celeb);
    }

    for (const arcPhrase of [
      'Atlanta Mutiny',
      'Captive-Portal Saboteur',
      'Pastel Theme Addiction',
      'Titanium Keyboard Heist',
      'Penthouse Suite 1400',
    ]) {
      expect(allText).toContain(arcPhrase);
    }

    expect(CRUISE_OPENER_META.title).toContain('SS Omarchy');

    for (const item of CRUISE_OPENER_SCRIPT) {
      if (item.kind !== 'turn') continue;
      const tts = prepareForTts(item.text, CRUISE_OPENER_CAST[item.host].voice);
      expect(tts).not.toMatch(/\bSs\b/);
      expect(tts).not.toMatch(/\bVip\b/);
      expect(tts).not.toContain('real-time real-time');
      expect(tts).not.toMatch(/[()[\]]/);
    }
  });
});
