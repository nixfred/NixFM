// NIX/FM Smart Cast Routing & Producer Directives for Direct Studio Line & Audience Q&A
// When Fred (or a listener) mentions specific hosts by name ("Devon and Vera, battle it out!",
// "Stuart and Claire, break down zero-trust", "Maya, roast this layout"), those exact hosts
// step up to the mic instead of a random anchor + Larry. Also extracts editorial directives
// (heated beef / Rated-R heat, deep dive vs quick hit) so the producer matches the vibe.

import { CORE_CAST_PROFILES, type CastProfile } from './cast-lore.ts';

export interface StudioHostSlot {
  slot: 'host1' | 'host2';
  name: string;
  role: string;
  voice: string;
}

export interface StudioDirectives {
  mentionedHosts: CastProfile[];
  isHeatedBeef: boolean;
  allowRatedR: boolean;
  wantLonger: boolean;
  wantExtended: boolean;
  wantShorter: boolean;
}

export interface BeefPairHint {
  id?: string;
  hostA: string;
  hostB: string;
  heatLevel?: 'pg13' | 'rated-r';
}

export interface ResolvedStudioCast {
  host1: StudioHostSlot;
  host2: StudioHostSlot;
  isLarryInBooth: boolean;
  isExplicitCast: boolean;
  directives: StudioDirectives;
}

const HEATED_BEEF_RE =
  /\b(?:beef|battle(?:\s+it\s+out)?|fight(?:\s+it\s+out)?|argu(?:e|ment|ing)|angry|mad|pissed|throw\s+down|go\s+at\s+it|roast\s+each\s+other|up\s+the\s+heat|turn\s+up\s+the\s+heat|heat|gloves?\s+off|no\s+holding\s+back|rated[\s-]*r|curse|cursing|swear|cuss(?:ing)?|blow\s*up|feud|throw\s+hands|square\s+up|go\s+off\s+on|tear\s+into|nuclear|uncensored)\b/i;

const RATED_R_RE =
  /\b(?:rated[\s-]*r|curse|cursing|swear|cuss(?:ing)?|uncensored|no\s+filter|gloves?\s+off|get\s+angry|go\s+nuclear|raw\s+heat|don'?t\s+hold\s+back|no\s+holding\s+back|f[\s-]?bomb)\b/i;

const EXTENDED_RE =
  /\b(?:extended|in[\s-]?depth|full\s+deep\s+dive|5[\s-]?min(?:ute)?|long(?:er)?\s+segment|go\s+deep\s+on)\b/i;

const LONGER_RE =
  /\b(?:deep\s+dive|long(?:er)?\s+segment|full\s+segment|battle\s+it\s+out|fight\s+it\s+out|let\s+them\s+cook|go\s+all\s+out|full\s+showdown|really\s+go\s+at\s+it|extended)\b/i;

const SHORTER_RE = /\b(?:quick\s+(?:take|hit|answer|one)|keep\s+it\s+(?:short|brief)|short\s+answer|one[\s-]?liner)\b/i;

/**
 * Find every NIX/FM cast member explicitly named in `text`, in exact order of first appearance.
 */
export function detectMentionedCast(text: string): CastProfile[] {
  const src = String(text || '');
  if (!src.trim()) return [];

  const hits: Array<{ idx: number; profile: CastProfile }> = [];
  for (const profile of CORE_CAST_PROFILES) {
    const re = new RegExp(`\\b${profile.name}\\b`, 'i');
    const m = re.exec(src);
    if (m) {
      hits.push({ idx: m.index, profile });
    }
  }
  hits.sort((a, b) => a.idx - b.idx);
  return hits.map((h) => h.profile);
}

export function extractStudioDirectives(question: string, isBoss: boolean): StudioDirectives {
  const mentionedHosts = detectMentionedCast(question);
  const isHeatedBeef = HEATED_BEEF_RE.test(question);
  const allowRatedR = isBoss && (RATED_R_RE.test(question) || isHeatedBeef);
  const wantExtended = EXTENDED_RE.test(question);
  const wantLonger = wantExtended || LONGER_RE.test(question);
  const wantShorter = !wantLonger && SHORTER_RE.test(question);
  return {
    mentionedHosts,
    isHeatedBeef,
    allowRatedR,
    wantLonger,
    wantExtended,
    wantShorter,
  };
}

function profileToSlot(p: CastProfile, slot: 'host1' | 'host2', larryVoice: string): StudioHostSlot {
  if (p.id === 'larry') {
    return { slot, name: 'Larry', role: 'Special Guest', voice: larryVoice };
  }
  return { slot, name: p.name, role: p.role, voice: p.voice };
}

function findProfileByName(name: string): CastProfile | null {
  const low = name.trim().toLowerCase();
  return CORE_CAST_PROFILES.find((p) => p.name.toLowerCase() === low || p.id === low) || null;
}

/**
 * Resolve exact host1 + host2 for a Direct Studio Line or Audience Q&A message.
 * - 2+ named cast members -> those exact two hosts step up to the mic (no forced Larry hijack!).
 * - 1 named human host -> that host leads the mic; if heated beef, pairs with their rival (preferring rated-r);
 *   otherwise pairs with Larry.
 * - 1 named Larry or 0 named hosts -> classic active studio anchor + Larry.
 */
export function resolveStudioCast(opts: {
  question: string;
  isBoss: boolean;
  isSpotlight: boolean;
  fallbackAnchor: StudioHostSlot;
  larryVoice: string;
  beefs?: BeefPairHint[];
}): ResolvedStudioCast {
  const directives = extractStudioDirectives(opts.question, opts.isBoss);
  const beefs = opts.beefs || [];
  const larrySlot: StudioHostSlot = {
    slot: 'host2',
    name: 'Larry',
    role: 'Special Guest',
    voice: opts.larryVoice,
  };

  // X Creator Spotlights always include Larry; if a specific human host was also named, let them co-host with Larry.
  if (opts.isSpotlight) {
    const namedHuman = directives.mentionedHosts.find((p) => p.id !== 'larry');
    const host1 = namedHuman ? profileToSlot(namedHuman, 'host1', opts.larryVoice) : { ...opts.fallbackAnchor, slot: 'host1' as const };
    return {
      host1,
      host2: larrySlot,
      isLarryInBooth: true,
      isExplicitCast: Boolean(namedHuman),
      directives,
    };
  }

  const mentioned = directives.mentionedHosts;

  // Case A: 2 or more cast members explicitly named!
  if (mentioned.length >= 2) {
    const first = mentioned[0]!;
    const second = mentioned[1]!;

    // If one of the two named is Larry and the other is human, put the human in host1 (anchor slot) and Larry in host2.
    let host1: StudioHostSlot;
    let host2: StudioHostSlot;
    if (first.id === 'larry' && second.id !== 'larry') {
      host1 = profileToSlot(second, 'host1', opts.larryVoice);
      host2 = profileToSlot(first, 'host2', opts.larryVoice);
    } else {
      host1 = profileToSlot(first, 'host1', opts.larryVoice);
      host2 = profileToSlot(second, 'host2', opts.larryVoice);
    }

    const pairHasRatedR = beefs.some(
      (b) =>
        b.heatLevel === 'rated-r' &&
        ((b.hostA.toLowerCase() === host1.name.toLowerCase() && b.hostB.toLowerCase() === host2.name.toLowerCase()) ||
          (b.hostA.toLowerCase() === host2.name.toLowerCase() && b.hostB.toLowerCase() === host1.name.toLowerCase())),
    );
    if (pairHasRatedR && (directives.isHeatedBeef || opts.isBoss)) {
      directives.allowRatedR = true;
    }

    return {
      host1,
      host2,
      isLarryInBooth: host1.name === 'Larry' || host2.name === 'Larry',
      isExplicitCast: true,
      directives,
    };
  }

  // Case B: Exactly 1 cast member explicitly named!
  if (mentioned.length === 1) {
    const solo = mentioned[0]!;
    if (solo.id === 'larry') {
      return {
        host1: { ...opts.fallbackAnchor, slot: 'host1' },
        host2: larrySlot,
        isLarryInBooth: true,
        isExplicitCast: true,
        directives,
      };
    }

    const host1 = profileToSlot(solo, 'host1', opts.larryVoice);

    // If it's a beef/fight callout mentioning 1 host, auto-pair with their active rival (preferring rated-r rivalry first!)
    if (directives.isHeatedBeef && beefs.length > 0) {
      const matchingBeefs = beefs
        .filter((b) => b.hostA.toLowerCase() === solo.name.toLowerCase() || b.hostB.toLowerCase() === solo.name.toLowerCase())
        .sort((a, b) => (b.heatLevel === 'rated-r' ? 1 : 0) - (a.heatLevel === 'rated-r' ? 1 : 0));
      const topBeef = matchingBeefs[0];
      if (topBeef) {
        const rivalName = topBeef.hostA.toLowerCase() === solo.name.toLowerCase() ? topBeef.hostB : topBeef.hostA;
        const rivalProfile = findProfileByName(rivalName);
        if (rivalProfile) {
          if (topBeef.heatLevel === 'rated-r') directives.allowRatedR = true;
          const host2 = profileToSlot(rivalProfile, 'host2', opts.larryVoice);
          return {
            host1,
            host2,
            isLarryInBooth: host2.name === 'Larry',
            isExplicitCast: true,
            directives,
          };
        }
      }
    }

    // Default for 1 named human host: that host leads the mic alongside Larry!
    return {
      host1,
      host2: larrySlot,
      isLarryInBooth: true,
      isExplicitCast: true,
      directives,
    };
  }

  // Case C: No specific cast member named -> active studio anchor + Larry
  return {
    host1: { ...opts.fallbackAnchor, slot: 'host1' },
    host2: larrySlot,
    isLarryInBooth: true,
    isExplicitCast: false,
    directives,
  };
}
