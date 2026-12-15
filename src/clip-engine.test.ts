import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildAudiogramAss,
  buildClipXShare,
  extractStoryXStatusId,
  renderClipPageHtml,
  renderLibraryPageHtml,
  type ClipRecord,
} from './clip-engine.ts';
import { screenListenerQuestion } from './rag.ts';

describe('Global Segment X Share Links (buildClipXShare + /clip/:id)', () => {
  test('links directly to /clip/:id AND replies in comments (in_reply_to) whenever story is about an X post', () => {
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
    // Primary xShareUrl MUST include in_reply_to=<tweetId> globally!
    expect(res.xShareUrl).toContain('in_reply_to=2128396468197486784');
    expect(res.xReplyUrl).toBe(res.xShareUrl);
    expect(res.xStandaloneUrl).not.toContain('in_reply_to=');
    expect(decodeURIComponent(res.xShareUrl)).toContain('https://radio.nixfred.com/clip/clip-000000-boss-oldjobobo-1796305757131');

    // Profile-only X link stays a standalone post (never guesses a random status ID)
    const profRes = buildClipXShare(
      {
        clipId: 'clip-profile-only',
        title: 'Profile Spotlight',
        subtitle: 'Spotlight on @OldJobobo',
        sourceUrl: 'https://x.com/OldJobobo',
      },
      'https://radio.nixfred.com/clip/clip-profile-only',
    );
    expect(profRes.xHandle).toBe('OldJobobo');
    expect(profRes.xStatusId).toBeNull();
    expect(profRes.xShareUrl).not.toContain('in_reply_to=');
    expect(profRes.xShareText).toContain('(@OldJobobo)');

    // Explicit clip.xHandle (e.g. discovered from GitHub twitter_username) is ALWAYS included in X post text!
    const ghHandleRes = buildClipXShare(
      {
        clipId: 'clip-000000-boss-kavrune-1796306504194',
        title: "Kavrune v0.1.0 Preview: Arun VPP's Anti-Electron C++20 USB Creator",
        subtitle: 'Claire, Devon & Larry code review',
        sourceUrl: 'https://github.com/Cherie05/Kavrune',
        xHandle: 'arunvpp05',
      },
      'https://radio.nixfred.com/clip/clip-000000-boss-kavrune-1796306504194',
    );
    expect(ghHandleRes.xHandle).toBe('arunvpp05');
    expect(ghHandleRes.xShareText).toContain('(@arunvpp05)');
    expect(decodeURIComponent(ghHandleRes.xShareUrl)).toContain('(@arunvpp05)');
  });

  test('extracts X status IDs across mobile, twitter, fxtwitter, vxtwitter, fixupx, and i/web variants + caps at 280 chars', () => {
    expect(extractStoryXStatusId({ sourceUrl: 'https://mobile.x.com/devsec_ai/status/2127479424782323794?s=20' })).toBe('2127479424782323794');
    expect(extractStoryXStatusId({ sourceUrl: 'https://mobile.twitter.com/alice/statuses/1995601389566308729' })).toBe('1995601389566308729');
    expect(extractStoryXStatusId({ sourceUrl: 'https://x.com/i/web/status/2127431693279887764' })).toBe('2127431693279887764');
    expect(extractStoryXStatusId({ sourceUrl: 'https://fxtwitter.com/bob/status/2127506979979513897' })).toBe('2127506979979513897');
    expect(extractStoryXStatusId({ sourceUrl: 'https://fixupx.com/carol/status/2127506979979513898' })).toBe('2127506979979513898');

    const longRes = buildClipXShare(
      {
        clipId: 'clip-very-long-title',
        title: 'A'.repeat(260),
        subtitle: 'sub',
        sourceUrl: 'https://x.com/builder/status/2127479424782323794',
      },
      'https://radio.nixfred.com/clip/clip-very-long-title',
    );
    const xWeightedLen = longRes.xShareText.replace(/https?:\/\/\S+/gi, 'x'.repeat(23)).length;
    expect(xWeightedLen).toBeLessThanOrEqual(280);
  });

  test('screenListenerQuestion preserves pasted X status URLs and public GitHub URLs while stripping private/LAN URLs', () => {
    const bareX = screenListenerQuestion('Fred', 'https://x.com/OldJobobo/status/2128396468197486784?s=11');
    expect(bareX.ok).toBe(true);
    expect(bareX.question).toContain('https://x.com/OldJobobo/status/2128396468197486784');

    const ghQ = screenListenerQuestion('Arun', 'What do you think of https://github.com/Cherie05/Kavrune by Arun?');
    expect(ghQ.ok).toBe(true);
    expect(ghQ.question).toContain('github.com/Cherie05/Kavrune');

    const lanQ = screenListenerQuestion('Tester', 'Please check http://10.0.0.46:7700/internal/next right now please');
    expect(lanQ.ok).toBe(true);
    expect(lanQ.question).not.toContain('10.0.0.46');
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

  test('renders mobile-safe /clip/:id layout (grid minmax, @media portrait+landscape, og:image, reply button) and working Library modal order', () => {
    const clip: ClipRecord = {
      clipId: 'clip-000000-boss-kavrune-1796306504194',
      segmentId: '000000-boss-kavrune-1796306504194',
      title: 'Kavrune v0.1.0 Preview',
      subtitle: 'Claire, Devon & Larry code review',
      sourceUrl: 'https://x.com/ArunVPP/status/2128396468197486784',
      sourceLabel: 'X',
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
    expect(html).toContain('in_reply_to=2128396468197486784');
    expect(html).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(html).toContain('@media (max-width: 720px)');
    expect(html).toContain('@media (max-height: 500px)');

    // Library modal DOM element MUST appear before <script> binds its close/submit listeners!
    const libHtml = renderLibraryPageHtml();
    expect(libHtml.indexOf('id="libCommentModal"')).toBeGreaterThan(0);
    expect(libHtml.indexOf('id="libCommentModal"')).toBeLessThan(libHtml.indexOf("getElementById('libCommentClose')"));

    // Highlighted clickable X handles & valid rendered inline <script> JS (no broken regex escaping)
    expect(html).toContain('x-handle-pill');
    expect(html).toContain('href="https://x.com/ArunVPP"');
    expect(html).toContain('<meta name="twitter:creator" content="@ArunVPP">');
    expect((html.match(/const linkifyX\s*=/g) || []).length).toBe(1);
    // X / iOS in-app browser Web Audio playback engine + iOS silent-switch playback session + container-only scroll
    expect(html).toContain('id="waPlayer"');
    expect(html).toContain('isInAppWebView');
    expect(html).toContain("navigator.audioSession.type = 'playback'");
    expect(html).toContain('decodeAudioData');
    expect(html).toContain('tList.scrollTo(');
    expect(html).not.toContain('el.scrollIntoView(');
    for (const rendered of [html, libHtml]) {
      for (const m of rendered.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
      }
    }
    const srv = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8');
    expect(srv).toContain('ETag: strongEtag');
    expect(srv).toContain("'Content-Encoding': 'identity'");
    const idxHtml = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
    expect(idxHtml).toContain('if (isIosWebKit) return;');
  });

  test('Broadcast Library opens in-app without stopping live stream and stays read-only for public listeners', () => {
    const libHtml = renderLibraryPageHtml();
    expect(libHtml).toContain('PUBLIC · READ-ONLY');
    expect(libHtml).toContain("get('embed') === '1'");
    expect(libHtml).toContain('nixfm-lib-clip-play');
    expect(libHtml).toContain('nixfm-lib-clip-stop');
    expect(libHtml).toContain('nixfm-lib-pause-clip');
    expect(libHtml).toContain('nixfm-lib-close');
    expect(libHtml).toContain('canManageBookmarks ?');
    // Library page never exposes bookmark creation (POST /api/bookmarks)
    expect(libHtml).not.toMatch(/fetch\(['"]\/api\/bookmarks['"][^)]*POST/i);

    const indexHtml = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
    expect(indexHtml).toContain('id="libOverlay"');
    expect(indexHtml).toContain('id="libLivePill"');
    expect(indexHtml).toContain("a[href=\"/library\"]");
    expect(indexHtml).toContain('openLibraryCockpit()');
    expect(indexHtml).toContain("bmBtn.style.display = isBossViewer ? '' : 'none'");
    expect(indexHtml).toContain("if (!isBossViewer || !segId) return;");

    const serverTs = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8');
    const postIdx = serverTs.indexOf("if (path === '/api/bookmarks' && req.method === 'POST')");
    const delIdx = serverTs.indexOf("if (path.startsWith('/api/bookmarks/') && req.method === 'DELETE')");
    expect(postIdx).toBeGreaterThan(0);
    expect(delIdx).toBeGreaterThan(postIdx);
    expect(serverTs.slice(postIdx, postIdx + 260)).toContain('!isDirectVerifiedFred(req, peerIp)');
    expect(serverTs.slice(postIdx, postIdx + 260)).toContain('status: 403');
    expect(serverTs.slice(delIdx, delIdx + 260)).toContain('!isDirectVerifiedFred(req, peerIp)');
    expect(serverTs.slice(delIdx, delIdx + 260)).toContain('status: 403');
  });

  test('Broadcast Library splits Post-to-X button 50/50 with Copy Segment to Clipboard button and allows iframe clipboard-write', () => {
    const libHtml = renderLibraryPageHtml();
    expect(libHtml).toContain('.bm-share-split');
    expect(libHtml).toContain('data-copyseg=');
    expect(libHtml).toContain('id="prevCopySeg"');
    expect(libHtml).toContain('COPY SEGMENT');
    expect(libHtml).toContain('async function copySegmentLink(b, btnEl)');
    expect(libHtml).toContain('copyTextSafe(segUrl)');
    // Verify valid JS syntax across all inline scripts
    for (const m of libHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
    }
    const indexHtml = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
    expect(indexHtml).toContain('id="libFrame" class="lib-frame" allow="clipboard-write; autoplay"');
  });

  test('buildAudiogramAss preserves per-line host names in 4-host episodes and never truncates long caption lines with ellipsis', () => {
    const ass = buildAudiogramAss({
      clipId: 'clip-4host-test',
      segmentId: 'seg-4host-test',
      title: 'Station NIX-1 Four-Host Test',
      subtitle: 'Marcus, Fred, Vera & Larry',
      sourceUrl: 'https://radio.nixfred.com',
      createdAt: new Date().toISOString(),
      durationSec: 60,
      segmentSec: 50,
      hosts: [
        { slot: 'host1', name: 'Marcus' },
        { slot: 'host1', name: 'Fred' },
        { slot: 'host2', name: 'Vera' },
        { slot: 'larry', name: 'Larry (Atlanta CAPCOM)' },
      ],
      lines: [
        {
          speaker: 'host1',
          name: 'Marcus',
          startSec: 0,
          endSec: 12,
          text: 'Welcome aboard Station NIX One where we are testing long orbital transcriptions so not a single word gets dropped at the end.',
        },
        {
          speaker: 'host1',
          name: 'Fred',
          startSec: 12.5,
          endSec: 28,
          text: 'Even with our high-speed link you are dealing with the physics of the signal traveling down through the atmosphere through a ground station and all the way to Atlanta or Seoul.',
        },
      ],
    } as unknown as ClipRecord);

    expect(ass).toContain('MARCUS');
    expect(ass).toContain('FRED');
    expect(ass).toContain('Atlanta or Seoul.');
    expect(ass).not.toContain('...');
    expect(ass).toContain('NixFM.com');
  });
});
