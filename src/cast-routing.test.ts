import { describe, expect, test } from 'bun:test';
import { detectMentionedCast, resolveStudioCast } from './cast-routing.ts';

const FALLBACK_ANCHOR = { slot: 'host1' as const, name: 'Stuart', role: 'Broadcast Engineer & Lead Anchor', voice: 'stuart_bell' };
const SAMPLE_BEEFS = [
  { id: 'devon-vs-vera', hostA: 'Devon', hostB: 'Vera', heatLevel: 'rated-r' as const },
  { id: 'devon-vs-maya', hostA: 'Devon', hostB: 'Maya', heatLevel: 'pg13' as const },
  { id: 'stuart-vs-larry', hostA: 'Stuart', hostB: 'Larry', heatLevel: 'pg13' as const },
];

describe('Direct Studio & Q&A Host-Targeted Cast Routing', () => {
  test('casts exact 2 named human hosts (Devon and Vera) without forcing Larry in', () => {
    const res = resolveStudioCast({
      question: 'Devon and Vera, battle it out on air right now — Rated R, gloves off!',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Devon');
    expect(res.host1.voice).toBe('paul');
    expect(res.host2.name).toBe('Vera');
    expect(res.host2.voice).toBe('vera');
    expect(res.isLarryInBooth).toBe(false);
    expect(res.isExplicitCast).toBe(true);
    expect(res.directives.isHeatedBeef).toBe(true);
    expect(res.directives.allowRatedR).toBe(true);
    expect(res.directives.wantLonger).toBe(true);
  });

  test('preserves mention order when Vera is named before Devon', () => {
    const res = resolveStudioCast({
      question: 'Hey Vera, tell Devon to stop messing with the music compressor',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Vera');
    expect(res.host2.name).toBe('Devon');
    expect(res.isLarryInBooth).toBe(false);
  });

  test('puts human host in host1 and Larry in host2 when Larry and a human host are both named', () => {
    const res = resolveStudioCast({
      question: 'Larry and Claire, walk through the zero-trust Tailscale setup',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Claire');
    expect(res.host2.name).toBe('Larry');
    expect(res.isLarryInBooth).toBe(true);
    expect(res.isExplicitCast).toBe(true);
  });

  test('auto-pairs a single named host with their rated-r rival when message asks for beef/fight', () => {
    const res = resolveStudioCast({
      question: 'Devon, start a fight about that studio beef right now!',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Devon');
    expect(res.host2.name).toBe('Vera');
    expect(res.directives.allowRatedR).toBe(true);
  });

  test('pairs a single named human host with Larry for normal non-beef questions', () => {
    const res = resolveStudioCast({
      question: 'Hey Maya, what do you think of this new dashboard layout?',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Maya');
    expect(res.host2.name).toBe('Larry');
    expect(res.isLarryInBooth).toBe(true);
    expect(res.isExplicitCast).toBe(true);
  });

  test('falls back cleanly to active anchor + Larry when no hosts are named', () => {
    const res = resolveStudioCast({
      question: 'How does colibri run on hex?',
      isBoss: true,
      isSpotlight: false,
      fallbackAnchor: FALLBACK_ANCHOR,
      larryVoice: 'am_eric',
      beefs: SAMPLE_BEEFS,
    });
    expect(res.host1.name).toBe('Stuart');
    expect(res.host2.name).toBe('Larry');
    expect(res.isExplicitCast).toBe(false);
    expect(detectMentionedCast('Devon, why is Devon mad at Maya?').map((p) => p.name)).toEqual(['Devon', 'Maya']);
  });
});
