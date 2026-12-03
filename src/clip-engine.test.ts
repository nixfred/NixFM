import { describe, expect, test } from 'bun:test';
import { buildClipXShare, renderClipPageHtml, type ClipRecord } from './clip-engine.ts';

describe('Global Segment X Share Links (buildClipXShare + /clip/:id)', () => {
  test('links directly to the exact shared /clip/:id URL (never bare homepage)', () => {
    const res = buildClipXShare(
      {
        clipId: 'clip-000000-boss-oldjobobo-1796305757131',
        title: 'OldJobobo: The Minister of Taste, 78 Omarchy Themes & Advent of Themes',
        subtitle: 'Maya, Nora & Larry boost @OldJobobo',
        sourceUrl: 'https://x.com/OldJobobo/status/2128396468197486784',
      },
      'https://radio.nixfred.com/clip/clip-000000-boss-oldjobobo-1796305757131',
    );
    expect(res.xHandle).toBe('OldJobobo');
    expect(res.xStatusId).toBe('2128396468197486784');
    expect(res.xShareText).toContain('https://radio.nixfred.com/clip/clip-000000-boss-oldjobobo-1796305757131');
    expect(res.xShareText).not.toContain('at https://radio.nixfred.com!');
    expect(decodeURIComponent(res.xShareUrl)).toContain('https://radio.nixfred.com/clip/clip-000000-boss-oldjobobo-1796305757131');
    expect(decodeURIComponent(res.xReplyUrl || '')).toContain('https://radio.nixfred.com/clip/clip-000000-boss-oldjobobo-1796305757131');
  });

  test('rewrites private LAN / localhost origins to https://radio.nixfred.com/clip/:id and falls back to clipId', () => {
    const lanRes = buildClipXShare(
      {
        clipId: 'clip-000000-boss-kavrune-1796306504194',
        title: 'Kavrune v0.1.0 Preview',
        subtitle: 'Code review',
        sourceUrl: 'https://github.com/Cherie05/Kavrune',
      },
      'http://10.0.0.46:7700/clip/clip-000000-boss-kavrune-1796306504194',
    );
    expect(lanRes.xShareText).toContain('https://radio.nixfred.com/clip/clip-000000-boss-kavrune-1796306504194');
    expect(lanRes.xShareText).not.toContain('10.0.0.46');

    const derivedRes = buildClipXShare({
      clipId: 'clip-000000-boss-kavrune-1796306504194',
      title: 'Kavrune v0.1.0 Preview',
      subtitle: 'Code review',
      sourceUrl: 'https://github.com/Cherie05/Kavrune',
    });
    expect(derivedRes.xShareText).toContain('https://radio.nixfred.com/clip/clip-000000-boss-kavrune-1796306504194');
  });

  test('renders og:image, twitter:image, and direct clip share URL on /clip/:id page', () => {
    const clip: ClipRecord = {
      clipId: 'clip-000000-boss-kavrune-1796306504194',
      segmentId: '000000-boss-kavrune-1796306504194',
      title: 'Kavrune v0.1.0 Preview',
      subtitle: 'Claire, Devon & Larry code review',
      sourceUrl: 'https://github.com/Cherie05/Kavrune',
      sourceLabel: 'GitHub',
      introBumperTitle: '',
      outroBumperTitle: 'Omarchy Track',
      introSec: 0,
      segmentSec: 600,
      outroSec: 8,
      durationSec: 608,
      createdAt: '2026-12-03T14:00:00Z',
      artUrl: '/art/000000-boss-kavrune-1796306504194.jpg',
      hosts: [],
      lines: [],
      mp3Path: '/tmp/test.mp3',
    };
    const html = renderClipPageHtml(clip, 'https://radio.nixfred.com');
    expect(html).toContain('<meta property="og:image" content="https://radio.nixfred.com/art/000000-boss-kavrune-1796306504194.jpg">');
    expect(html).toContain('<meta name="twitter:image" content="https://radio.nixfred.com/art/000000-boss-kavrune-1796306504194.jpg">');
    expect(html).toContain(encodeURIComponent('https://radio.nixfred.com/clip/clip-000000-boss-kavrune-1796306504194'));
  });
});
