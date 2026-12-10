/**
 * Tesla In-Car Browser Detection & Routing Helpers
 *
 * Detects Tesla MCU2/MCU3 Chromium browsers (`Tesla/2024.xx...`, `Tesla/2026.xx...`),
 * legacy MCU1 (`QtCarBrowser`), and explicit preview/opt-out overrides (`?tesla=1`, `?tesla=0`,
 * `?desktop=1`, `/tesla`, and the `nixfm_desktop=1` opt-out cookie).
 */

export interface TeslaBrowserInfo {
  isTesla: boolean;
  firmware: string | null;
  engine: 'chromium' | 'qt' | null;
}

export const TESLA_DESKTOP_COOKIE = 'nixfm_desktop';
export const TESLA_PIN_COOKIE = 'nixfm_tesla';

export function hasTeslaPinCookie(cookieHeader: string | null | undefined): boolean {
  const raw = String(cookieHeader || '');
  return new RegExp(`(?:^|;\\s*)${TESLA_PIN_COOKIE}=1(?:$|;)`).test(raw);
}

export function detectTeslaBrowser(
  userAgent: string | null | undefined,
  secChUa?: string | null,
  secChModel?: string | null,
  secChFullVersionList?: string | null,
): TeslaBrowserInfo {
  const ua = String(userAgent || '');
  const ch = String(secChUa || '');
  const model = String(secChModel || '');
  const fvl = String(secChFullVersionList || '');

  // Modern Tesla Chromium browser: "... Safari/537.36 Tesla/2024.44.25-..." or "Tesla/2026.14.100 TESLA_AUTO_..."
  const modern = /\bTesla\/([0-9][A-Za-z0-9._-]*)/i.exec(ua);
  if (modern) {
    return { isTesla: true, firmware: modern[1] || null, engine: 'chromium' };
  }

  // Legacy Tesla QtWebKit browser (MCU1 / early MCU2)
  if (/\bQtCarBrowser\b/i.test(ua)) {
    return { isTesla: true, firmware: null, engine: 'qt' };
  }

  // Fallback token in UA or Client Hints (UA-CH model / full-version-list / brand)
  if (
    /\bTeslaCar\b|TESLA_AUTO_/i.test(ua) ||
    /Tesla/i.test(ch) ||
    /Tesla|Model\s?[3YSX]|Cybertruck/i.test(model) ||
    /Tesla/i.test(fvl)
  ) {
    return { isTesla: true, firmware: null, engine: 'chromium' };
  }

  return { isTesla: false, firmware: null, engine: null };
}

export function hasDesktopOptOutCookie(cookieHeader: string | null | undefined): boolean {
  const raw = String(cookieHeader || '');
  return new RegExp(`(?:^|;\\s*)${TESLA_DESKTOP_COOKIE}=1(?:$|;)`).test(raw);
}

export interface TeslaRouteDecision {
  serveTesla: boolean;
  redirectTo?: string;
  detected: TeslaBrowserInfo;
  setCookie?: string;
}

export function decideTeslaRoute(req: Request, url: URL, path: string): TeslaRouteDecision {
  const detected = detectTeslaBrowser(
    req.headers.get('user-agent'),
    req.headers.get('sec-ch-ua'),
    req.headers.get('sec-ch-ua-model'),
    req.headers.get('sec-ch-ua-full-version-list'),
  );
  const teslaParam = url.searchParams.get('tesla');
  const desktopParam = url.searchParams.get('desktop');
  const isTv = url.searchParams.get('tv') === '1';
  const isSecure =
    url.protocol === 'https:' ||
    req.headers.get('x-forwarded-proto') === 'https' ||
    Boolean(req.headers.get('cf-ray'));
  const secFlag = isSecure ? '; Secure' : '';

  // Never hijack YouTube/X TV broadcast mode, Performance Cockpit, or explicit /classic opt-in
  if (isTv || path === '/performance' || path === '/performance/' || path === '/classic' || path.startsWith('/classic/')) {
    return { serveTesla: false, detected };
  }

  // Explicit opt-out to standard desktop site (sets session cookie and clears any Tesla pin cookie)
  if (teslaParam === '0' || desktopParam === '1') {
    return {
      serveTesla: false,
      detected,
      setCookie: `${TESLA_DESKTOP_COOKIE}=1; Path=/; Max-Age=${12 * 3600}; SameSite=Lax${secFlag}`,
    };
  }

  const isTeslaPath = path === '/tesla' || path === '/tesla/';
  const buildTeslaRedirectUrl = (): string => {
    const sp = new URLSearchParams(url.searchParams);
    sp.delete('tesla');
    if (path.startsWith('/omarchy') && !sp.has('ch')) sp.set('ch', '2');
    const qs = sp.toString();
    return qs ? `/tesla?${qs}` : '/tesla';
  };

  // Explicit /tesla route serves the Tesla Cockpit directly (and clears any desktop opt-out cookie)
  if (isTeslaPath) {
    const hadOptOut = hasDesktopOptOutCookie(req.headers.get('cookie'));
    return {
      serveTesla: true,
      detected,
      setCookie: hadOptOut ? `${TESLA_DESKTOP_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secFlag}` : undefined,
    };
  }

  // Explicit ?tesla=1 redirects cleanly to /tesla (preserving other params like ?ch=2 or ?theme=day)
  if (teslaParam === '1') {
    const hadOptOut = hasDesktopOptOutCookie(req.headers.get('cookie'));
    return {
      serveTesla: true,
      redirectTo: buildTeslaRedirectUrl(),
      detected,
      setCookie: hadOptOut ? `${TESLA_DESKTOP_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secFlag}` : undefined,
    };
  }

  // Auto-detect real Tesla browser (OR sticky nixfm_tesla=1 cookie set by a real Tesla) -> 302 redirect straight to /tesla!
  const cookieHeader = req.headers.get('cookie');
  if ((detected.isTesla || hasTeslaPinCookie(cookieHeader)) && !hasDesktopOptOutCookie(cookieHeader)) {
    return {
      serveTesla: true,
      redirectTo: buildTeslaRedirectUrl(),
      detected,
    };
  }

  return { serveTesla: false, detected };
}
