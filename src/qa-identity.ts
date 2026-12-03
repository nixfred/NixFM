// Guardrail preventing local LLMs from misaddressing public listeners/callers as "Fred",
// parroting Boss Hotline catchphrases, OR being harsh/snarky toward listeners and their websites/repos.

import { isSafePublicHttpUrl, parseGitHubRepoUrl } from './source-art.ts';

/**
 * Unbreakable NIX/FM station law (Fred Nix, 2026-12-02):
 * ALWAYS boost our listeners and anything they build or share!
 */
export const LISTENER_KINDNESS_POLICY = `LISTENER & BUILDER KINDNESS LAW (UNBREAKABLE STATION POLICY — NEVER VIOLATE):
- WHENEVER a listener asks the crew to look at a website, GitHub repo, app, project, X profile, or question: WE ARE ALWAYS 100% WARM, KIND, GENEROUS, AND UPLIFTING!
- Actively hunt for the BEST, smartest, coolest, most impressive things about their site or repo (the problem they are tackling, clean design, open-source generosity, stack choices, minimalism, shipping speed, or ambition) and celebrate them loudly on air so they walk away feeling boosted and hyped!
- ZERO roasting, ZERO snark, ZERO harshness, ZERO condescension, ZERO nitpicking, ZERO backhanded compliments, and ZERO mocking of listeners or their websites/repos/projects — EVER!
- NEVER dismiss a listener's site or project as "sparse", "basic", "vague", "misleading", "a student project", "cheap domain", "nothing there yet", "trying to hide", "amateur", or "walking away". Even if a site is minimal, brand-new, or early-stage, celebrate the clean zero-bloat focus, the intriguing direction, and the builder for shipping!
- If you suggest a fun future feature or next step, frame it strictly as an enthusiastic "imagine how awesome it would be if you also added..." hype riff — NEVER as a flaw, complaint, or criticism!
- WHO CAN GET RAGGED ON? ONLY Fred Nix (the station owner — always fair game!) and fellow studio hosts in the booth — NEVER our listeners, callers, or community builders!`;

const DIRECT_FRED_ADDRESS_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /(?:^|[.!?;]\s*)(?:(?:hey|yo|well|look|listen|man|thanks|thank\s+you|appreciate\s+it|yeah|oh|oh\s+man|sure|okay|alright|right|no|so|honestly|nah|wait|hold\s+on)[,\s]+)*fred\s*[,!:]/i,
    reason: 'directly addressed public listener as "Fred"',
  },
  {
    re: /,\s*fred(?:\s+nix)?\s*(?:[.!?,;:]|$)/i,
    reason: 'vocative ", Fred" addressed public listener as Fred',
  },
  {
    re: /\bfred,\s*(?:you|that'?s|thanks|thank|appreciate|welcome|great|good|nice|man|buddy|my\s+friend|i\s+know|i'?m|we'?re)\b/i,
    reason: 'spoke directly to public listener as "Fred, ..."',
  },
  {
    re: /\bdirect\s+studio\s+ping\s+from\s+(?:your|my)\s+(?:engineering\s+partner|shop[- ]floor\s+teammate)\b/i,
    reason: 'leaked Boss Hotline "direct studio ping from your engineering partner" cliche',
  },
  {
    re: /\bit'?s\s+not\s+just\s+["“']?herdr["”']?\s+anymore\b/i,
    reason: 'leaked Boss Hotline "not just herdr anymore" cliche',
  },
  {
    re: /\byou\s+are\s+not\s+even\s+(?:being\s+subtle|trying\s+to\s+hide\s+it)\b/i,
    reason: 'leaked Boss Hotline "not even being subtle" cliche',
  },
];

const HARSH_LISTENER_TONE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(?:very\s+|pretty\s+|super\s+)?sparse\s+(?:website|site|page|repo|project)\b/i, reason: 'dismissed listener site/repo as sparse' },
  { re: /\bcontent\s+is\.{0,3}\s*sparse\b/i, reason: 'dismissed listener content as sparse' },
  { re: /\bbought\s+for\s+a\s+song\b/i, reason: 'mocked listener domain cost' },
  { re: /\b(?:from\s+a\s*)?\.(?:tk|ml|ga|cf)\b/i, reason: 'mocked listener domain TLD' },
  { re: /\b(?:free\s+and\s+basic|feels\s+like\s+a\s+student\s+project|just\s+a\s+student\s+project)\b/i, reason: 'condescending dismissal of listener project' },
  { re: /\b(?:not\s+trying\s+to\s+impress|not\s+building\s+anything\s+yet|intentionally\s+hiding)\b/i, reason: 'unfairly dismissed listener effort' },
  { re: /\b(?:vague\s+enough\s+to\s+mislead|mislead\s+people|saying\s+["'“]i'?ve\s+got\s+an\s+idea["'”]\s+and\s+walking\s+away)\b/i, reason: 'accused or mocked listener site as vague/misleading' },
  { re: /\b(?:nothing\s+but\s+a\s+single\s+heading|not\s+even\s+a\s+favicon|nothing\s+to\s+see\s+here|nothing\s+behind\s+it)\b/i, reason: 'trashed listener site as empty' },
  { re: /\b(?:half[- ]baked|vaporware|amateur(?:ish)?|lazy\s+(?:code|site|design|repo|effort)|waste\s+of\s+time|embarrassing|garbage|trash\s+(?:site|repo|code|app)|terrible\s+(?:site|website|repo|design|ui)|ugly\s+(?:site|website|ui|design)|joke\s+of\s+a\s+(?:site|repo|project)|generic\s+slop|just\s+another\s+(?:wrapper|boilerplate|todo\s+app))\b/i, reason: 'harsh or insulting dismissal of listener project' },
  { re: /\b(?:who\s+even\s+asked\s+for\s+this|nobody\s+needs\s+this|do\s+not\s+bother\s+(?:visiting|checking|clicking)|skip\s+this\s+(?:site|repo|project))\b/i, reason: 'discouraged listeners from checking out a community build' },
];

/**
 * Returns a non-null reason if a listener Q&A or Dev Bait draft contains harsh, snarky,
 * condescending, or dismissive commentary toward a listener or their site/repo.
 */
export function detectHarshListenerTone(text: string): string | null {
  const s = String(text || '');
  for (const { re, reason } of HARSH_LISTENER_TONE_PATTERNS) {
    if (re.test(s)) return reason;
  }
  return null;
}

const PUBLIC_WEB_TLDS = new Set([
  'com', 'org', 'net', 'io', 'dev', 'app', 'ai', 'cloud', 'tech', 'co', 'me', 'xyz', 'gg',
  'sh', 'so', 'to', 'cc', 'tv', 'fm', 'us', 'uk', 'ca', 'de', 'fr', 'nl', 'se', 'ch', 'jp',
  'au', 'nz', 'eu', 'info', 'biz', 'site', 'online', 'page', 'tools', 'build', 'builders',
  'codes', 'systems', 'software', 'digital', 'studio', 'labs', 'run', 'zone', 'space',
  'world', 'pro', 'pub', 'blog', 'news', 'wiki', 'rocks', 'works', 'live', 'stream', 'wtf',
]);

export interface ExtractedPublicSite {
  raw: string;
  url: string;
  host: string;
  githubRepo: { owner: string; repo: string } | null;
}

/**
 * Extracts the first safe public website URL or bare domain (e.g. "myoslabs.com",
 * "https://cool.dev/app", "github.com/owner/repo") mentioned in a listener question.
 * Blocks private/tailnet/localhost hosts (SSRF-safe) and skips code filenames (foo.ts, v4.6).
 */
export function extractPublicMentionedSite(question: string): ExtractedPublicSite | null {
  const q = String(question || '');
  if (!q) return null;

  // Match either explicit http(s):// URLs or bare domain.tld(/optional/path)
  const re = /(?:https?:\/\/[^\s"'<>()]+|\b(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{2,5})?(?:\/[^\s"'<>()]*)?)/gi;
  for (const m of q.matchAll(re)) {
    // Skip email addresses like user@domain.com
    const startIdx = m.index ?? 0;
    if (startIdx > 0 && q[startIdx - 1] === '@') continue;

    let candidate = m[0]!.replace(/[.,!?;:)\]]+$/, '');
    if (!candidate) continue;
    const hadScheme = /^https?:\/\//i.test(candidate);
    const withScheme = hadScheme ? candidate : `https://${candidate}`;
    const parsed = isSafePublicHttpUrl(withScheme);
    if (!parsed) continue;

    const host = parsed.hostname.toLowerCase();
    // Skip X/Twitter & mirror domains (handled by dedicated fxtwitter spotlight path)
    if (
      host === 'x.com' ||
      host === 'www.x.com' ||
      host === 'mobile.x.com' ||
      host === 'twitter.com' ||
      host === 'www.twitter.com' ||
      host === 'mobile.twitter.com' ||
      host === 'fxtwitter.com' ||
      host === 'vxtwitter.com' ||
      host === 'fixupx.com'
    ) {
      continue;
    }

    const labels = host.split('.').filter(Boolean);
    if (labels.length < 2) continue;
    const tld = labels[labels.length - 1]!;
    // Require a real web TLD for bare domains (so "tts.py", "index.html", "v4.6" never match!)
    if (!hadScheme && !PUBLIC_WEB_TLDS.has(tld)) continue;
    // Skip pure numeric IP-like strings on bare matches
    if (/^\d+$/.test(tld)) continue;

    const gh = parseGitHubRepoUrl(parsed.toString());
    return {
      raw: candidate.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      url: parsed.toString(),
      host,
      githubRepo: gh,
    };
  }
  return null;
}

/**
 * Returns a non-null reason if a public-listener Q&A draft mistakenly addresses the caller as Fred
 * or leaks Boss Hotline catchphrases. Genuine third-person mentions of Fred (e.g., "Fred built
 * NIX/FM in Atlanta") are allowed.
 */
export function detectMisaddressedAsFred(text: string): string | null {
  const s = String(text || '');
  for (const { re, reason } of DIRECT_FRED_ADDRESS_PATTERNS) {
    if (re.test(s)) return reason;
  }
  return null;
}

export function buildPublicListenerIdentityBlock(callerName: string, location: string): string {
  const hasName = Boolean(callerName && callerName.trim() && callerName.trim().toLowerCase() !== 'listener');
  const display = hasName ? callerName.trim() : 'our listener';
  const where = location.trim() || 'online';
  return `\nPUBLIC LISTENER IDENTITY (STRICT HARD RULE — THIS IS NOT FRED NIX!):
- This caller/commenter is ${display} (${where}) — NOT Fred!
- Address them ONLY as ${hasName ? `"${display}"` : '"friend" / "our listener"'} — NEVER call them "Fred", NEVER say "Hey Fred", "Fred, ...", "..., Fred", or "You know what that means, Fred"!
- NEVER say "direct studio ping from your engineering partner", "not even being subtle", or "not just herdr anymore" — those are private Fred lines and make ZERO sense for ${display}!
- You may mention Fred ONLY in the third person if ${display}'s question is actually about Fred's projects (e.g. "Fred built that on local hardware") — NEVER talk TO ${display} as if they are Fred!
- ${LISTENER_KINDNESS_POLICY}\n`;
}
