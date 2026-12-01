// Guardrail preventing local LLMs from misaddressing public listeners/callers as "Fred"
// or parroting Boss Hotline catchphrases onto public callers and X Live commenters.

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
- You may mention Fred ONLY in the third person if ${display}'s question is actually about Fred's projects (e.g. "Fred built that on local hardware") — NEVER talk TO ${display} as if they are Fred!\n`;
}
