import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderLibraryPageHtml } from './clip-engine.ts';
import { decideTeslaRoute, detectTeslaBrowser, TESLA_DESKTOP_COOKIE, TESLA_PIN_COOKIE } from './tesla-detect.ts';

function mkReq(urlStr: string, headers: Record<string, string> = {}): { req: Request; url: URL; path: string } {
  const url = new URL(urlStr);
  return { req: new Request(urlStr, { headers }), url, path: url.pathname };
}

describe('Tesla In-Car Browser Detection & Routing', () => {
  test('detects modern Tesla Chromium firmware strings, legacy QtCarBrowser, and rejects normal browsers', () => {
    const m3 = detectTeslaBrowser(
      'Mozilla/5.0 (X11; GNU/Linux) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/120.0.6099.216 Chrome/120.0.6099.216 Safari/537.36 Tesla/2026.14.3-abcdef',
    );
    expect(m3.isTesla).toBe(true);
    expect(m3.firmware).toBe('2026.14.3-abcdef');
    expect(m3.engine).toBe('chromium');

    const legacy = detectTeslaBrowser(
      'Mozilla/5.0 (X11; Linux) AppleWebKit/534.34 (KHTML, like Gecko) QtCarBrowser Safari/534.34',
    );
    expect(legacy.isTesla).toBe(true);
    expect(legacy.engine).toBe('qt');

    const chHint = detectTeslaBrowser('Mozilla/5.0 (X11; Linux x86_64)', '"Chromium";v="124", "Tesla";v="2026"');
    expect(chHint.isTesla).toBe(true);

    const modelHint = detectTeslaBrowser('Mozilla/5.0 (X11; Linux x86_64) Chrome/148.0.0.0', undefined, '"Model Y"');
    expect(modelHint.isTesla).toBe(true);

    const autoTag = detectTeslaBrowser('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 TESLA_AUTO_2025_MODELY');
    expect(autoTag.isTesla).toBe(true);

    const desktop = detectTeslaBrowser(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    );
    expect(desktop.isTesla).toBe(false);
    expect(desktop.firmware).toBeNull();
  });

  test('auto-serves Tesla UI for Tesla UA, supports /tesla preview and ?tesla=0 desktop opt-out, never hijacks ?tv=1', () => {
    const teslaUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36 Tesla/2026.8.9';
    const desktopUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

    // Real Tesla hits / -> 302 redirects cleanly to /tesla
    const autoHit = mkReq('https://radio.nixfred.com/', { 'user-agent': teslaUa });
    const autoDec = decideTeslaRoute(autoHit.req, autoHit.url, autoHit.path);
    expect(autoDec.serveTesla).toBe(true);
    expect(autoDec.redirectTo).toBe('/tesla');

    // Real Tesla hits /omarchy -> 302 redirects cleanly to /tesla?ch=2
    const omHit = mkReq('https://radio.nixfred.com/omarchy', { 'user-agent': teslaUa });
    expect(decideTeslaRoute(omHit.req, omHit.url, omHit.path).redirectTo).toBe('/tesla?ch=2');

    // Desktop hits / -> standard desktop studio (no redirect)
    const deskHit = mkReq('https://radio.nixfred.com/', { 'user-agent': desktopUa });
    expect(decideTeslaRoute(deskHit.req, deskHit.url, deskHit.path).serveTesla).toBe(false);
    expect(decideTeslaRoute(deskHit.req, deskHit.url, deskHit.path).redirectTo).toBeUndefined();

    // Desktop previews /tesla directly (200) or /?tesla=1 (302 -> /tesla)
    const previewPath = mkReq('https://radio.nixfred.com/tesla', { 'user-agent': desktopUa });
    const prevDec = decideTeslaRoute(previewPath.req, previewPath.url, previewPath.path);
    expect(prevDec.serveTesla).toBe(true);
    expect(prevDec.redirectTo).toBeUndefined();
    const previewQuery = mkReq('https://radio.nixfred.com/?tesla=1', { 'user-agent': desktopUa });
    expect(decideTeslaRoute(previewQuery.req, previewQuery.url, previewQuery.path).redirectTo).toBe('/tesla');

    // Tesla taps DESKTOP (/?tesla=0) -> serves desktop + sets opt-out cookie
    const optOut = mkReq('https://radio.nixfred.com/?tesla=0', { 'user-agent': teslaUa });
    const optOutRes = decideTeslaRoute(optOut.req, optOut.url, optOut.path);
    expect(optOutRes.serveTesla).toBe(false);
    expect(optOutRes.setCookie).toContain(`${TESLA_DESKTOP_COOKIE}=1`);

    // Subsequent request with opt-out cookie stays desktop
    const opted = mkReq('https://radio.nixfred.com/', {
      'user-agent': teslaUa,
      cookie: `${TESLA_DESKTOP_COOKIE}=1`,
    });
    expect(decideTeslaRoute(opted.req, opted.url, opted.path).serveTesla).toBe(false);

    // Tapping /tesla clears opt-out cookie and returns to Tesla cockpit
    const backIn = mkReq('https://radio.nixfred.com/tesla', {
      'user-agent': teslaUa,
      cookie: `${TESLA_DESKTOP_COOKIE}=1`,
    });
    const backInRes = decideTeslaRoute(backIn.req, backIn.url, backIn.path);
    expect(backInRes.serveTesla).toBe(true);
    expect(backInRes.setCookie).toContain('Max-Age=0');

    // Reduced Chrome/148 UA with sticky nixfm_tesla=1 cookie redirects 302 straight to /tesla
    const stickyPin = mkReq('https://radio.nixfred.com/', {
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
      cookie: `${TESLA_PIN_COOKIE}=1`,
    });
    expect(decideTeslaRoute(stickyPin.req, stickyPin.url, stickyPin.path).redirectTo).toBe('/tesla');

    // Never hijack TV broadcast renderer or /performance
    const tvReq = mkReq('https://radio.nixfred.com/?tv=1', { 'user-agent': teslaUa });
    expect(decideTeslaRoute(tvReq.req, tvReq.url, tvReq.path).serveTesla).toBe(false);
    const perfReq = mkReq('https://radio.nixfred.com/performance', { 'user-agent': teslaUa });
    expect(decideTeslaRoute(perfReq.req, perfReq.url, perfReq.path).serveTesla).toBe(false);
  });

  test('public/v2/tesla.html parses cleanly and satisfies Tesla automotive audio + Law 17 zero-scroll invariants', () => {
    const html = readFileSync(join(import.meta.dir, '../public/v2/tesla.html'), 'utf8');
    // Inline script must parse with zero syntax errors
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const m of scripts) {
      if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
    }
    // Direct native HTML5 <audio> with zero AudioContext graph hijacking (survives Tesla MCU throttling)
    expect(html).toContain('id="teslaAudio"');
    expect(html).not.toContain('createMediaElementSource');
    // Steering wheel scroll-wheel controls (tilt right = voice call-in, tilt left = CH1/CH2) + Day/Night + Tesla Library + PIN keypad
    expect(html).toContain("setActionHandler('nexttrack'");
    expect(html).toContain("setActionHandler('previoustrack'");
    expect(html).toContain('startVoiceCallIn(true)');
    expect(html).toContain('id="tRecHud"');
    expect(html).toContain('MediaTrackNext');
    expect(html).toContain('day-mode');
    expect(html).toContain('id="tLibOverlay"');
    expect(html).toContain('/library?embed=1&tesla=1');
    expect(html).toContain('id="tPinModal"');
    expect(html).toContain('height: 100dvh; overflow: hidden');
    // Corner picture + 5-tab right column (ON AIR / CHAT / LISTENERS / CREW / UP NEXT)
    expect(html).toContain('class="t-art-corner"');
    expect(html).toContain('id="pOnAir"');
    expect(html).toContain('id="pChat"');
    expect(html).toContain('id="pListeners"');
    expect(html).toContain('id="pCrew"');
    expect(html).toContain('id="pNext"');
    expect(html).toContain('resolveSpeakerName');
    // Minimal car UI: zero download MP4 or X share intents on Tesla cockpit
    expect(html).not.toContain('x.com/intent/tweet');
    expect(html).not.toContain('/api/clip-video');
    expect(html).not.toContain('download.mp4');
    // Never auto-focus the Call-In or Chat text boxes (keeps Tesla OS keyboard from covering the app!)
    expect(html).not.toContain('askInp.focus()');
    expect(html).not.toContain('chatInp.focus()');
    expect(html).toContain('suppressAskKeyboard()');
    expect(html).toContain('suppressChatKeyboard()');
    expect(html).toContain('readonly inputmode="none"');
    // Explicit START VOICE RECORDING -> prominent STOP & SEND TO LARRY (no bogus roller-tilt promise)
    expect(html).toContain('START VOICE RECORDING');
    expect(html).toContain('STOP &amp; SEND TO LARRY');
    expect(html).not.toContain('TILT LEFT ROLLER RIGHT');
    // Top-docked typing mode (keeps input + SEND above Tesla's bottom-half OS keyboard) + cross-tab audio mutex
    expect(html).toContain('typing-active');
    expect(html).toContain('chat-typing');
    expect(html).toContain('nixfm-audio-owner');
    expect(html).toContain('hardResetAudio()');
    // Library supports clean Tesla car mode (artwork + audio + captions, no X/MP4 clutter)
    const libHtml = renderLibraryPageHtml();
    expect(libHtml).toContain('isTeslaLib');
    expect(libHtml).toContain('tesla-lib');
    expect(libHtml).toContain('prev-art');
  });
});
