// The canonical site is a deployment setting. Host and forwarding headers
// belong to the incoming request and must never determine a public link.
const DEFAULT_ORIGIN = 'https://nixfm.com';
const legacyHosts = new Set(['www.nixfm.com', 'nixfm.nixfred.com', 'radio.nixfred.com']);

export function stationOrigin(configured?: string): string {
  if (!configured?.trim()) return DEFAULT_ORIGIN;
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' || url.username || url.password || legacyHosts.has(url.hostname)) {
      return DEFAULT_ORIGIN;
    }
    return url.origin;
  } catch {
    return DEFAULT_ORIGIN;
  }
}

export const publicOrigin = stationOrigin(process.env.NIXFM_PUBLIC_URL);

export function stationPage(ch2: boolean, track?: number | null, bside?: number | null, origin = publicOrigin): string {
  const base = origin === publicOrigin ? publicOrigin : stationOrigin(origin);
  if (!ch2) return base + '/';
  if (bside) return base + '/omarchy/bside/' + bside;
  if (track) return base + '/omarchy/' + track;
  return base + '/omarchy';
}

// Saved bookmarks can predate the domain change. Keep the episode, query
// and fragment intact, and leave third-party source links alone.
export function stationLink(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    if (legacyHosts.has(url.hostname) || url.hostname === 'nixfm.com') {
      return publicOrigin + url.pathname + url.search + url.hash;
    }
  } catch { /* Preserve opaque program data. */ }
  return value;
}
