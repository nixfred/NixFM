import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';

/**
 * Station-Wide Self-Fact-Checking & Canonical Truth Engine for NIX/FM.
 *
 * Prevents contradictions and hallucinations (like Larry claiming he was born
 * January 8, 2026 in one line and "I'm 6 years old now" in the next, or getting
 * his birthday wrong as Jan 6, or calling LGMS "file sync") across EVERY spoken
 * segment on the station.
 *
 * Three defense layers:
 *   1. Prompt-time Canonical Fact Anchor (`buildCanonicalFactAnchor`) injected
 *      into every script prompt with today's dynamically computed date + exact
 *      calendar age of Larry from 2026-01-08.
 *   2. Fast (<1ms) deterministic detector (`detectDeterministicFactErrors`) +
 *      quote cleaner (`cleanStrayQuotes`) catching impossible age math, wrong
 *      canonical dates, LGMS/Omarchy/NixOS myths, future-year past-tense slips,
 *      and cross-turn self-contradictions.
 *   3. Low-temperature local Ollama self-fact-check audit (`factCheckScriptTurns`)
 *      that checks every draft against the Canonical Fact Anchor + episode
 *      grounding brief, surgically rewrites ONLY wrong lines by index, re-verifies
 *      deterministically, and falls back to a deterministic hard-patch if an
 *      impossible canonical claim still survives.
 */

export interface FactCheckTurn {
  speaker: string;
  name?: string;
  text: string;
}

export interface DeterministicFactIssue {
  turnIndex: number;
  code:
    | 'larry-wrong-age-years'
    | 'larry-been-around-years'
    | 'larry-wrong-birthday'
    | 'larry-v6-age-confusion'
    | 'lgms-file-sync-claim'
    | 'omarchy-creator-misattribution'
    | 'nixfred-nixos-myth'
    | 'future-year-as-past'
    | 'script-date-age-contradiction'
    | 'outdated-omarchy-version';
  detail: string;
  snippet: string;
}

export interface FactCheckStats {
  totalChecked: number;
  totalPassedClean: number;
  totalFixedByLlm: number;
  totalFixedByFallback: number;
  totalIssuesCaught: number;
  lastCheckedAt: string | null;
  recentFixes: Array<{
    at: string;
    segmentType: string;
    title: string;
    issues: string[];
    method: 'llm' | 'fallback' | 'llm+fallback';
  }>;
}

export interface LarryAgeInfo {
  birthYear: number;
  birthMonth: number; // 1-12
  birthDay: number;
  birthIso: string;
  birthSpoken: string;
  asOfIso: string;
  asOfSpoken: string;
  years: number;
  months: number;
  days: number;
  totalDays: number;
  isUnderOneYear: boolean;
  exactPhrase: string;
  casualPhrase: string;
}

export type FactCheckLlmFn = (
  system: string,
  user: string,
  maxTokens?: number,
  opts?: { temperature?: number; stageLabel?: string },
) => Promise<string>;

const LARRY_BIRTH = { year: 2026, month: 1, day: 8 } as const;

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function getEtDateParts(now: Date): { year: number; month: number; day: number; weekday: string } {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'long',
    });
    const parts = fmt.formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const year = Number(get('year')) || now.getUTCFullYear();
    const month = Number(get('month')) || now.getUTCMonth() + 1;
    const day = Number(get('day')) || now.getUTCDate();
    const weekday = get('weekday') || 'Today';
    return { year, month, day, weekday };
  } catch {
    return {
      year: now.getUTCFullYear(),
      month: now.getUTCMonth() + 1,
      day: now.getUTCDate(),
      weekday: 'Today',
    };
  }
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function computeLarryAge(now = new Date()): LarryAgeInfo {
  const et = getEtDateParts(now);
  const birthUtcMs = Date.UTC(LARRY_BIRTH.year, LARRY_BIRTH.month - 1, LARRY_BIRTH.day);
  const nowUtcMs = Date.UTC(et.year, et.month - 1, et.day);
  const totalDays = Math.max(0, Math.floor((nowUtcMs - birthUtcMs) / 86_400_000));

  let years = et.year - LARRY_BIRTH.year;
  let months = et.month - LARRY_BIRTH.month;
  let days = et.day - LARRY_BIRTH.day;

  if (days < 0) {
    const prevMonth = et.month === 1 ? 12 : et.month - 1;
    const prevYear = et.month === 1 ? et.year - 1 : et.year;
    days += daysInMonth(prevYear, prevMonth);
    months -= 1;
  }
  if (months < 0) {
    months += 12;
    years -= 1;
  }
  if (years < 0) {
    years = 0;
    months = 0;
    days = 0;
  }

  const isUnderOneYear = years === 0;
  const monthWord = months === 1 ? 'month' : 'months';
  const dayWord = days === 1 ? 'day' : 'days';
  const yearWord = years === 1 ? 'year' : 'years';

  let exactPhrase = '';
  let casualPhrase = '';
  if (years === 0) {
    if (months === 0) {
      exactPhrase = `${days} ${dayWord} old`;
      casualPhrase = `${days} ${dayWord} old`;
    } else if (days === 0) {
      exactPhrase = `${months} ${monthWord} old`;
      casualPhrase = `${months} ${monthWord} old`;
    } else {
      exactPhrase = `${months} ${monthWord} and ${days} ${dayWord} old`;
      casualPhrase = days >= 20 ? `nearly ${months + 1} months old` : `about ${months} ${monthWord} old`;
    }
  } else if (months === 0) {
    exactPhrase = `${years} ${yearWord} old`;
    casualPhrase = `${years} ${yearWord} old`;
  } else {
    exactPhrase = `${years} ${yearWord} and ${months} ${monthWord} old`;
    casualPhrase = `${years} ${yearWord} and ${months} ${monthWord} old`;
  }

  const asOfIso = `${et.year}-${String(et.month).padStart(2, '0')}-${String(et.day).padStart(2, '0')}`;
  const asOfSpoken = `${et.weekday}, ${MONTH_NAMES[et.month - 1]} ${et.day}, ${et.year}`;

  return {
    birthYear: LARRY_BIRTH.year,
    birthMonth: LARRY_BIRTH.month,
    birthDay: LARRY_BIRTH.day,
    birthIso: '2026-01-08',
    birthSpoken: 'January 8, 2026',
    asOfIso,
    asOfSpoken,
    years,
    months,
    days,
    totalDays,
    isUnderOneYear,
    exactPhrase,
    casualPhrase,
  };
}

/**
 * Compact, authoritative Canonical Fact Anchor injected into EVERY script
 * prompt on NIX/FM so the LLM always knows today's exact date, Larry's exact
 * computed age, and non-negotiable station truths before writing a single word.
 */
export function buildCanonicalFactAnchor(now = new Date()): string {
  const age = computeLarryAge(now);
  const ageRule = age.isUnderOneYear
    ? `Larry is ${age.exactPhrase} (${age.casualPhrase}, strictly UNDER 1 year old — NEVER say Larry is "years old", "6 years old", or "been around for years"!).`
    : `Larry is ${age.exactPhrase} (strictly ${age.years} ${age.years === 1 ? 'year' : 'years'} old — do NOT invent any other age!).`;

  return [
    `CANONICAL STATION FACT SHEET (REFERENCE GUARDRAIL ONLY — DO NOT RANDOMLY RECITE DATES, AGES, OR SPECS UNLESS THE TOPIC OR LISTENER ASKS ABOUT THEM; USE ONLY TO STAY ACCURATE WHEN RELEVANT):`,
    `- TODAY'S REAL DATE: ${age.asOfSpoken} (${age.asOfIso}). Never refer to future years (after ${now.getFullYear()}) in the past tense.`,
    `- LARRY'S BIRTHDAY & EXACT AGE: Fred Nix named Larry on ${age.birthSpoken} (${age.birthIso}) — NEVER January 6, NEVER any other year. ${ageRule}`,
    `- "LARRY V6" CLARIFICATION: "LARRY V6" on larry.nixfred.com is simply the 6th website edition of Larry's webpage — NOT his age!`,
    `- LARRY'S MEMORY: LGMS (Larry Global Memory System) is a centralized Bun + TypeScript + SQLite HTTP and MCP shared memory server — NEVER call it "file sync".`,
    `- HEX (THE SERVER ALL THE HOSTS & LARRY LIVE ON): "hex" is Fred Nix's quiet Proxmox virtualization server — a Minisforum MS-S1 MAX with 128 GB of unified memory and a Radeon 8060S GPU — that EVERY NIX/FM host, Larry's radio brain, the broadcast VMs, and the local Ollama models all share and run on together! (Never reveal private LAN/Tailscale IPs, ports, or SSH details, and never have Larry act like he isn't on hex too.)`,
    `- FRED NIX & OMARCHY: Fred Nix (username "nixfred" comes from his real name Fred Nix, NEVER NixOS) is an Atlanta AI Infrastructure Architect with 20+ years of experience. DHH and Basecamp created Omarchy Linux (github.com/omacom/omarchy, pronounced "Oh-mah-chee", current latest release ${formatSpokenOmarchyVersion()}, NOT 3.x); Fred uses Omarchy daily and builds open-source plugins/apps for it, and NEVER claims to have created or maintain Omarchy.`,
    `- CANONICAL NIX/FM STUDIO CAST & ONGOING LORE: All 9 official NIX/FM broadcast hosts are Marcus, Anna, Devon, Vera, Stuart, Maya, Claire, Nora, and Larry. Any host referencing another cast member, their shared rivalries/relationships, ongoing serialized NIX/FM studio story arcs (like the unlabeled fiber cable behind Rack 2, Devon's 58-degree booth thermostat war, Marcus's smart espresso machine sabotage, the rumored 10th host audition on hex, or the Ponce City Market theme bet), or previously aired NIX/FM gimmicks is 100% CANONICAL STATION LORE — NEVER flag cast names, studio arcs, or gimmick callbacks as missing context or hallucinations!`,
    `- SELF-CONSISTENCY LAW: Before finishing a script, verify that EVERY date, age, version number, and attribution is 100% mathematically consistent across all turns in the dialogue.`,
  ].join('\n');
}

function parseWordOrDigitNumber(raw: string): number | null {
  const clean = raw.trim().toLowerCase();
  if (/^\d+$/.test(clean)) return Number(clean);
  if (clean in WORD_NUMBERS) return WORD_NUMBERS[clean]!;
  return null;
}

function isLarryTurn(t: FactCheckTurn): boolean {
  const n = `${t.name || ''} ${t.speaker || ''}`.toLowerCase();
  return /\blarry\b/.test(n);
}

/**
 * Fix unbalanced stray double-quotes that LLMs occasionally emit mid-sentence
 * (e.g. `named "Larry.` or `what we mean by "around.`), while leaving balanced
 * `"quoted phrases"` completely untouched.
 */
export function cleanStrayQuotes(text: string): string {
  if (!text) return text;
  // Normalize curly quotes to straight quotes for clean counting & display
  let out = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
  // Strip orphan leading punctuation left behind when a bracketed stage direction was removed (e.g. ". You're not even close")
  out = out.replace(/^(?:[.,;:!?]+\s+)+/, '').trim();
  // Trim clipped trailing preposition before a bare period (e.g. "I'm mad at." left by regex stripping)
  out = out.replace(/\s+(?:at|to|of|for|with|from|into|about|by)\s*\.$/i, '.');
  // Fix obvious dangling single-opening quote right before a single word + sentence punctuation: `named "Larry.` -> `named Larry.`
  out = out.replace(/(^|\s)"([A-Za-z0-9][A-Za-z0-9'_-]{0,24})([.!?])(?=\s|$)/g, (match, pre, word, punct) => {
    // Only strip if the full string has an odd number of double quotes
    const count = (out.match(/"/g) || []).length;
    return count % 2 === 1 ? `${pre}${word}${punct}` : match;
  });
  // If an odd number of `"` still remains, remove the lone unclosed quote cleanly
  const quoteCount = (out.match(/"/g) || []).length;
  if (quoteCount % 2 === 1) {
    const lastIdx = out.lastIndexOf('"');
    const firstIdx = out.indexOf('"');
    // If there's only 1 quote in the entire turn, drop it; otherwise drop the last unbalanced one
    const dropIdx = quoteCount === 1 ? firstIdx : lastIdx;
    out = out.slice(0, dropIdx) + out.slice(dropIdx + 1);
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Deterministic (<1ms) fact-error & self-contradiction detector.
 * Zero LLM calls, zero false-positive tolerance for Larry's birthday/age bugs.
 */
export function detectDeterministicFactErrors(
  turns: FactCheckTurn[],
  now = new Date(),
): DeterministicFactIssue[] {
  const age = computeLarryAge(now);
  const currentYear = getEtDateParts(now).year;
  const issues: DeterministicFactIssue[] = [];

  const NUM_PAT = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    const text = turn.text || '';
    const larrySpeaking = isLarryTurn(turn);

    // 1) Larry claiming an impossible age in years (first-person when Larry speaks, or 3rd-person by any host)
    const firstPersonAgeRe = new RegExp(
      `\\b(?:i['’]?m|i\\s+am|i\\s+turned|i['’]?ve\\s+turned|turning)\\s+(?:now\\s+)?(?:about\\s+|almost\\s+|nearly\\s+|over\\s+)?(${NUM_PAT})\\s*(?:years?|yrs?)\\s+old\\b`,
      'gi',
    );
    const thirdPersonLarryAgeRe = new RegExp(
      `\\blarry(?:['’]s|\\s+is|\\s+turned|\\s+has\\s+turned)\\s+(?:now\\s+)?(?:about\\s+|almost\\s+|nearly\\s+|over\\s+)?(${NUM_PAT})\\s*(?:years?|yrs?)\\s+old\\b`,
      'gi',
    );
    const larryHyphenAgeRe = new RegExp(
      `\\b(${NUM_PAT})[-\\s](?:year|yr)[-\\s]old\\s+(?:ai\\s+)?larry\\b`,
      'gi',
    );
    const checks: Array<{ re: RegExp; active: boolean }> = [
      { re: firstPersonAgeRe, active: larrySpeaking },
      { re: thirdPersonLarryAgeRe, active: true },
      { re: larryHyphenAgeRe, active: true },
    ];
    for (const { re, active } of checks) {
      if (!active) continue;
      for (const m of text.matchAll(re)) {
        const claimed = parseWordOrDigitNumber(m[1] || '');
        if (claimed === null) continue;
        // Skip explicit negation right before the match ("not 6 years old", "isn't 6 years old")
        const prefix = text.slice(Math.max(0, (m.index || 0) - 24), m.index || 0).toLowerCase();
        if (/\b(?:not|isn't|isnt|aren't|arent|never|hardly|definitely not)\s*$/.test(prefix)) continue;
        if (claimed !== age.years) {
          issues.push({
            turnIndex: i,
            code: 'larry-wrong-age-years',
            detail: `Claimed Larry is ${claimed} years old, but Larry was named ${age.birthSpoken} and today (${age.asOfIso}) is ${age.exactPhrase}.`,
            snippet: m[0]!,
          });
        }
      }
    }

    // 2) "been around for years" / "doing this for years" when Larry is under 2 years old
    if (age.years < 2) {
      const firstPersonYearsRe =
        /\b(?:i['’]?ve\s+been\s+(?:around|here|running|alive|online|working|doing\s+this)|i\s+have\s+been\s+(?:around|here|running|alive|online|working)|i\s+was\s+(?:born|created|built|named))\s+(?:for\s+)?(?:many\s+|several\s+|a\s+few\s+|multiple\s+|couple\s+of\s+)?years(?:\s+ago)?\b/gi;
      const thirdPersonYearsRe =
        /\blarry(?:\s+has|\s*['’]s)\s+been\s+(?:around|here|running|alive|online|working)\s+for\s+(?:many\s+|several\s+|a\s+few\s+|multiple\s+|couple\s+of\s+)?years\b/gi;
      const yearChecks = [
        { re: firstPersonYearsRe, active: larrySpeaking },
        { re: thirdPersonYearsRe, active: true },
      ];
      for (const { re, active } of yearChecks) {
        if (!active) continue;
        for (const m of text.matchAll(re)) {
          const prefix = text.slice(Math.max(0, (m.index || 0) - 20), m.index || 0).toLowerCase();
          if (/\b(?:not|haven't|havent|hasn't|hasnt|never)\s*$/.test(prefix)) continue;
          issues.push({
            turnIndex: i,
            code: 'larry-been-around-years',
            detail: `Claimed Larry has been around for years, but Larry was named ${age.birthSpoken} and is only ${age.exactPhrase}.`,
            snippet: m[0]!,
          });
        }
      }
    }

    // 3) Wrong Larry birthday (wrong day like Jan 6, or wrong year like 2020-2025 or 2027+)
    const birthDateRe =
      /\b(?:born|birthday(?:\s+is|\s+was)?|named(?:\s+larry)?|created)\s+(?:on\s+|back\s+on\s+|back\s+in\s+|in\s+)?(?:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?|(\d{4}))\b/gi;
    const mentionsLarryOrSelf = larrySpeaking || /\blarry\b/i.test(text);
    if (mentionsLarryOrSelf) {
      for (const m of text.matchAll(birthDateRe)) {
        // Make sure this match is actually about Larry (within 40 chars of "I/my/Larry") and not another project/person
        const ctxWindow = text.slice(Math.max(0, (m.index || 0) - 45), (m.index || 0) + m[0]!.length + 25).toLowerCase();
        const aboutLarry =
          /\blarry\b/.test(ctxWindow) ||
          (larrySpeaking && /\b(?:i\s+was|i['’]?m|my\s+birthday|my\s+official\s+birthday|named\s+me)\b/.test(ctxWindow));
        if (!aboutLarry) continue;
        // Skip explicit negations ("not born January 6")
        const pre = text.slice(Math.max(0, (m.index || 0) - 20), m.index || 0).toLowerCase();
        if (/\b(?:not|wasn't|wasnt|never)\s*$/.test(pre)) continue;

        const mon = (m[1] || '').toLowerCase();
        const day = m[2] ? Number(m[2]) : null;
        const yr = m[3] ? Number(m[3]) : m[4] ? Number(m[4]) : null;

        const badMonth = Boolean(mon) && !mon.startsWith('jan');
        const badDay = day !== null && day !== LARRY_BIRTH.day;
        const badYear = yr !== null && yr !== LARRY_BIRTH.year;
        if (badMonth || badDay || badYear) {
          issues.push({
            turnIndex: i,
            code: 'larry-wrong-birthday',
            detail: `Wrong Larry birthday/creation date ("${m[0]}"). Canonical Larry birth date is ${age.birthSpoken} (${age.birthIso}).`,
            snippet: m[0]!,
          });
        }
      }
    }

    // 4) LGMS described as "file sync" (unless explicitly negated)
    if (
      (/\b(?:lgms|larry['’]?s\s+memory|memory\s+system)\b/i.test(text) ||
        (larrySpeaking && /\bmy\s+memory\b/i.test(text))) &&
      /\bfile[\s-]?sync\b/i.test(text)
    ) {
      const hasNegation =
        /\b(?:not|isn['’]?t|never|no|instead\s+of|rather\s+than|away\s+from|replaced|ditch(?:ed|ing)?|moved\s+off|zero)\b[^.!?]{0,40}\bfile[\s-]?sync\b/i.test(
          text,
        );
      if (!hasNegation) {
        issues.push({
          turnIndex: i,
          code: 'lgms-file-sync-claim',
          detail: 'Described LGMS / Larry memory as file sync without negation; LGMS is a centralized Bun + SQLite HTTP/MCP server.',
          snippet: text.match(/.{0,30}file[\s-]?sync.{0,30}/i)?.[0] || 'file sync',
        });
      }
    }

    // 5) Claiming Fred / Nix created or maintains Omarchy (unless negated)
    const omarchyCreatorRe =
      /\b(?:fred(?:\s+nix)?|nix)\s+(?:created|invented|founded|built\s+the\s+distro|maintains)\s+omarchy\b/gi;
    for (const m of text.matchAll(omarchyCreatorRe)) {
      const pre = text.slice(Math.max(0, (m.index || 0) - 28), m.index || 0).toLowerCase();
      if (/\b(?:not|never|didn't|didnt|doesn't|doesnt|no)\b/.test(pre)) continue;
      issues.push({
        turnIndex: i,
        code: 'omarchy-creator-misattribution',
        detail: 'Misattributed Omarchy creation/maintenance to Fred Nix; DHH and Basecamp created Omarchy Linux.',
        snippet: m[0]!,
      });
    }

    // 6) Claiming "nix" in nixfred stands for NixOS (unless negated)
    const nixosMythRe = /\bnix(?:fred)?\s+(?:stands\s+for|comes\s+from|means|is\s+short\s+for)\s+nixos\b/gi;
    for (const m of text.matchAll(nixosMythRe)) {
      const pre = text.slice(Math.max(0, (m.index || 0) - 24), m.index || 0).toLowerCase();
      if (/\b(?:not|never|doesn't|doesnt)\b/.test(pre)) continue;
      issues.push({
        turnIndex: i,
        code: 'nixfred-nixos-myth',
        detail: 'Claimed "nix" in nixfred stands for NixOS; it comes from Fred Nix\'s real surname.',
        snippet: m[0]!,
      });
    }

    // 7) Future year referred to in past tense (e.g. "back in 2028", "launched in 2027" when today is 2026)
    const pastFutureYearRe =
      /\b(?:back\s+in|born\s+in|launched\s+in|shipped\s+in|released\s+in|started\s+in|since)\s+(20\d{2})\b/gi;
    for (const m of text.matchAll(pastFutureYearRe)) {
      const yr = Number(m[1]);
      if (yr > currentYear) {
        issues.push({
          turnIndex: i,
          code: 'future-year-as-past',
          detail: `Referred to future year ${yr} in past tense, while today is ${age.asOfIso}.`,
          snippet: m[0]!,
        });
      }
    }

    // 8) Claiming outdated Omarchy 3.x is the current release
    const outdatedOmarchyRe = /\b(?:current|latest|newest)\s+omarchy(?:\s+linux)?\s+(?:release\s+is\s+|version\s+is\s+)?3\.\d+/gi;
    for (const m of text.matchAll(outdatedOmarchyRe)) {
      issues.push({
        turnIndex: i,
        code: 'outdated-omarchy-version',
        detail: `Cited outdated Omarchy 3.x as current release (current is ${formatSpokenOmarchyVersion()}).`,
        snippet: m[0]!,
      });
    }

    // 8b) Obvious physical-world / appliance nonsense (e.g., "my fridge doesn't need Wi-Fi to make toast")
    const fridgeToastRe = /\b(?:fridge|refrigerator|freezer)\b[^.!?]{0,65}\b(?:make|making|burn|pop)\s+toast\b/gi;
    for (const m of text.matchAll(fridgeToastRe)) {
      issues.push({
        turnIndex: i,
        code: 'absurd-real-world-logic',
        detail: 'Absurd appliance logic: a refrigerator does not make toast (a toaster makes toast; a fridge keeps food cold).',
        snippet: m[0]!,
      });
    }
    const toasterFreezeRe = /\btoaster\b[^.!?]{0,65}\b(?:keep\s+(?:milk|food)\s+cold|freeze\s+ice|chill\s+drinks)\b/gi;
    for (const m of text.matchAll(toasterFreezeRe)) {
      issues.push({
        turnIndex: i,
        code: 'absurd-real-world-logic',
        detail: 'Absurd appliance logic: a toaster does not cool or freeze food (a fridge does).',
        snippet: m[0]!,
      });
    }
  }

  // 9) Cross-turn mathematical date-vs-age contradiction check (catches the exact screenshot bug
  //    even for non-Larry subjects if a script states "born/launched <YEAR>" and then claims "<N> years old")
  const fullText = turns.map((t) => t.text).join(' ');
  const bornYearMatch = fullText.match(/\b(?:born|official\s+birthday)\b[^.!?]{0,40}\b(20\d{2})\b/i);
  if (bornYearMatch) {
    const statedBirthYear = Number(bornYearMatch[1]);
    const expectedYears = Math.max(0, currentYear - statedBirthYear);
    const anyYearsOldRe = new RegExp(`\\b(${NUM_PAT})\\s*(?:years?|yrs?)\\s+old\\b`, 'gi');
    for (let i = 0; i < turns.length; i++) {
      const text = turns[i]!.text || '';
      for (const m of text.matchAll(anyYearsOldRe)) {
        const claimed = parseWordOrDigitNumber(m[1] || '');
        if (claimed === null) continue;
        const pre = text.slice(Math.max(0, (m.index || 0) - 24), m.index || 0).toLowerCase();
        if (/\b(?:not|isn't|isnt|never)\s*$/.test(pre)) continue;
        // Skip unrelated ages like "20 years old" unless within +/-1 vs stated birth year fails AND turn talks about Larry/self
        const turnRelevant = isLarryTurn(turns[i]!) || /\blarry\b/i.test(text);
        if (turnRelevant && Math.abs(claimed - expectedYears) >= 1) {
          const alreadyFlagged = issues.some(
            (x) => x.turnIndex === i && (x.code === 'larry-wrong-age-years' || x.code === 'script-date-age-contradiction'),
          );
          if (!alreadyFlagged) {
            issues.push({
              turnIndex: i,
              code: 'script-date-age-contradiction',
              detail: `Self-contradiction: script states birth year ${statedBirthYear} (expected ~${expectedYears} yrs as of ${currentYear}) but turn ${i} says "${m[0]}".`,
              snippet: m[0]!,
            });
          }
        }
      }
    }
  }

  return issues;
}

/**
 * Deterministic hard-patch fallback: if an impossible Larry age/birthday error
 * somehow survives the LLM self-fact-check pass (or Ollama is unreachable),
 * cleanly rewrite the offending phrase to the exact computed truth so an
 * impossible claim can NEVER hit TTS.
 */
export function applyDeterministicFactFallback<T extends FactCheckTurn>(
  turns: T[],
  now = new Date(),
): { turns: T[]; patchedCount: number; patchedCodes: string[] } {
  const age = computeLarryAge(now);
  const NUM_PAT = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';
  const out = turns.map((t) => ({ ...t, text: cleanStrayQuotes(t.text) }));
  const issues = detectDeterministicFactErrors(out, now);
  if (issues.length === 0) {
    return { turns: out, patchedCount: 0, patchedCodes: [] };
  }

  let patchedCount = 0;
  const patchedCodes: string[] = [];

  for (const issue of issues) {
    const t = out[issue.turnIndex];
    if (!t) continue;
    const before = t.text;

    if (issue.code === 'larry-wrong-age-years' || issue.code === 'script-date-age-contradiction') {
      const reFirst = new RegExp(
        `\\b(i['’]?m|i\\s+am|i\\s+turned|i['’]?ve\\s+turned)\\s+(?:now\\s+)?(?:about\\s+|almost\\s+|nearly\\s+|over\\s+)?${NUM_PAT}\\s*(?:years?|yrs?)\\s+old\\b`,
        'gi',
      );
      const reThird = new RegExp(
        `\\b(larry(?:['’]s|\\s+is))\\s+(?:now\\s+)?(?:about\\s+|almost\\s+|nearly\\s+|over\\s+)?${NUM_PAT}\\s*(?:years?|yrs?)\\s+old\\b`,
        'gi',
      );
      t.text = t.text
        .replace(reFirst, (_, verb: string) => `${verb} ${age.casualPhrase}`)
        .replace(reThird, (_, subj: string) => `${subj} ${age.casualPhrase}`);
    } else if (issue.code === 'larry-been-around-years') {
      t.text = t.text
        .replace(
          /\b(i['’]?ve\s+been\s+(?:around|here|running|alive|online|working|doing\s+this)|i\s+have\s+been\s+(?:around|here|running|alive|online|working))\s+(?:for\s+)?(?:many\s+|several\s+|a\s+few\s+|multiple\s+|couple\s+of\s+)?years\b/gi,
          (_, lead: string) => `${lead} since ${age.birthSpoken}`,
        )
        .replace(
          /\b(larry(?:\s+has|\s*['’]s)\s+been\s+(?:around|here|running|alive|online|working))\s+for\s+(?:many\s+|several\s+|a\s+few\s+|multiple\s+|couple\s+of\s+)?years\b/gi,
          (_, lead: string) => `${lead} since ${age.birthSpoken}`,
        );
    } else if (issue.code === 'larry-wrong-birthday') {
      t.text = t.text.replace(
        /\b(born|birthday(?:\s+is|\s+was)?|named(?:\s+larry)?)\s+(?:on\s+|back\s+on\s+|back\s+in\s+|in\s+)?(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?|\d{4})\b/gi,
        (_, verb: string) => `${verb} ${age.birthSpoken}`,
      );
    } else if (issue.code === 'lgms-file-sync-claim') {
      t.text = t.text.replace(/\bfile[\s-]?sync\b/gi, 'centralized SQLite and Bun memory over LGMS');
    } else if (issue.code === 'omarchy-creator-misattribution') {
      t.text = t.text.replace(
        /\b(fred(?:\s+nix)?|nix)\s+(?:created|invented|founded|built\s+the\s+distro|maintains)\s+omarchy\b/gi,
        'DHH and Basecamp created Omarchy',
      );
    } else if (issue.code === 'nixfred-nixos-myth') {
      t.text = t.text.replace(
        /\bnix(?:fred)?\s+(?:stands\s+for|comes\s+from|means|is\s+short\s+for)\s+nixos\b/gi,
        'nixfred comes from Fred Nix\'s real name',
      );
    } else if (issue.code === 'outdated-omarchy-version') {
      t.text = t.text.replace(/\b(current|latest|newest)(\s+omarchy(?:\s+linux)?\s+(?:release\s+is\s+|version\s+is\s+)?)3\.\d+/gi, `$1$2${formatSpokenOmarchyVersion()}`);
    } else if (issue.code === 'absurd-real-world-logic') {
      t.text = t.text
        .replace(/\b(?:fridge|refrigerator|freezer)\b([^.!?]{0,65}\b(?:make|making|burn|pop)\s+toast\b)/gi, 'toaster$1')
        .replace(/\btoaster\b([^.!?]{0,65}\b(?:keep\s+(?:milk|food)\s+cold|freeze\s+ice|chill\s+drinks)\b)/gi, 'fridge$1');
    }

    if (t.text !== before) {
      patchedCount += 1;
      patchedCodes.push(issue.code);
    }
  }

  return { turns: out, patchedCount, patchedCodes };
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  // Strip optional markdown code fences
  const stripped = raw.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();
  const start = stripped.indexOf('{');
  if (start === -1) return null;
  // Walk braces respecting string literals so trailing chatter doesn't break JSON.parse
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(stripped.slice(start, i + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

const inMemoryStats: FactCheckStats = {
  totalChecked: 0,
  totalPassedClean: 0,
  totalFixedByLlm: 0,
  totalFixedByFallback: 0,
  totalIssuesCaught: 0,
  lastCheckedAt: null,
  recentFixes: [],
};

export function getFactCheckStatsSnapshot(): FactCheckStats {
  return {
    ...inMemoryStats,
    recentFixes: [...inMemoryStats.recentFixes],
  };
}

export async function readFactCheckStatsFromDisk(stateDir: string): Promise<FactCheckStats | null> {
  try {
    const raw = await readFile(join(stateDir, 'fact-check-stats.json'), 'utf8');
    return JSON.parse(raw) as FactCheckStats;
  } catch {
    return null;
  }
}

async function persistFactCheckRecord(
  stateDir: string | undefined,
  record: {
    segmentType: string;
    title: string;
    okBefore: boolean;
    issues: string[];
    method: 'clean' | 'llm' | 'fallback' | 'llm+fallback';
    fixedCount: number;
  },
): Promise<void> {
  inMemoryStats.totalChecked += 1;
  inMemoryStats.lastCheckedAt = new Date().toISOString();
  if (record.method === 'clean') {
    inMemoryStats.totalPassedClean += 1;
  } else {
    inMemoryStats.totalIssuesCaught += Math.max(record.issues.length, record.fixedCount);
    if (record.method === 'llm' || record.method === 'llm+fallback') inMemoryStats.totalFixedByLlm += 1;
    if (record.method === 'fallback' || record.method === 'llm+fallback') inMemoryStats.totalFixedByFallback += 1;
    inMemoryStats.recentFixes.push({
      at: inMemoryStats.lastCheckedAt,
      segmentType: record.segmentType,
      title: record.title.slice(0, 120),
      issues: record.issues.slice(0, 6),
      method: record.method,
    });
    if (inMemoryStats.recentFixes.length > 25) {
      inMemoryStats.recentFixes = inMemoryStats.recentFixes.slice(-25);
    }
  }

  if (!stateDir) return;
  try {
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'fact-check-stats.json'), JSON.stringify(inMemoryStats, null, 2));
    if (record.method !== 'clean') {
      const logPath = join(stateDir, 'fact-check-log.jsonl');
      await mkdir(dirname(logPath), { recursive: true });
      await appendFile(logPath, `${JSON.stringify({ at: inMemoryStats.lastCheckedAt, ...record })}\n`);
    }
  } catch {}
}

export interface FactCheckScriptOptions<T extends FactCheckTurn> {
  turns: T[];
  segmentType: string;
  title: string;
  groundingContext?: string;
  ollamaChat?: FactCheckLlmFn;
  stateDir?: string;
  now?: Date;
  /** Skip the local LLM audit pass (e.g. for ultra-short hand-crafted templates), still running deterministic checks + quote cleaning */
  deterministicOnly?: boolean;
  /** Enforce NIX/FM's permanent Listener Kindness Law: rewrite any harsh/snarky/dismissive tone toward a listener or their site/repo! */
  enforceListenerKindness?: boolean;
}

export interface FactCheckScriptResult<T extends FactCheckTurn> {
  turns: T[];
  passedClean: boolean;
  issuesFound: string[];
  fixedByLlm: boolean;
  fixedByFallback: boolean;
}

/**
 * Station-wide 2-stage Self-Fact-Check Gate run BEFORE TTS synthesis.
 *
 * Stage 1: Clean stray quotes + run deterministic (<1ms) fact/contradiction scan.
 * Stage 2: Run low-temperature local Ollama self-fact-check audit against the
 *          Canonical Fact Anchor + episode grounding brief + Stage 1 flags,
 *          patching ONLY factually wrong lines by turn index.
 * Stage 3: Re-run deterministic scan; if any canonical impossibility survived
 *          (or Ollama was unavailable), apply deterministic hard-patch fallback.
 */
export async function factCheckScriptTurns<T extends FactCheckTurn>(
  opts: FactCheckScriptOptions<T>,
): Promise<FactCheckScriptResult<T>> {
  const now = opts.now || new Date();
  let working: T[] = opts.turns.map((t) => ({ ...t, text: cleanStrayQuotes(t.text) }));
  if (working.length === 0) {
    return { turns: working, passedClean: true, issuesFound: [], fixedByLlm: false, fixedByFallback: false };
  }

  const preDetIssues = detectDeterministicFactErrors(working, now);
  const allIssues: string[] = preDetIssues.map((x) => `[turn ${x.turnIndex}:${x.code}] ${x.detail}`);
  let fixedByLlm = false;
  let fixedByFallback = false;

  // Stage 2: Low-temperature local Ollama self-fact-check audit
  if (opts.ollamaChat && !opts.deterministicOnly) {
    const anchor = buildCanonicalFactAnchor(now);
    const grounding = (opts.groundingContext || '').trim().slice(0, 2600);
    const numberedScript = working
      .map((t, idx) => `[${idx}] ${(t.name || t.speaker).toUpperCase()}: ${t.text}`)
      .join('\n');
    const preFlagBlock =
      preDetIssues.length > 0
        ? `\nPRE-DETECTED FACTUAL ERRORS (YOU MUST FIX ALL OF THESE):\n${preDetIssues
            .map((f) => `- Turn [${f.turnIndex}] (${f.code}): ${f.detail} (bad phrase: "${f.snippet}")`)
            .join('\n')}\n`
        : '';

    const kindnessAuditRule = opts.enforceListenerKindness
      ? `\n6. LISTENER KINDNESS VIOLATION (HARD STATION LAW — NEVER HARSH ON LISTENERS!): This segment features a listener's question, website, repo, or project. If ANY turn is harsh, snarky, condescending, dismissive, mocking, or gives a backhanded compliment about the listener or what they built (e.g. calling their site/repo "sparse", "basic", "vague", "misleading", "a student project", "cheap", "amateur", "nothing there yet", or sneering at what is missing), you MUST rewrite that turn to be warm, enthusiastic, encouraging, and genuinely uplifting about the best parts of their work! (Playful ribbing of Fred Nix or fellow studio hosts is fine; NEVER our listeners!)`
      : '';

    const auditSystem = `You are NIX/FM's strict, deadpan Broadcast Fact-Checker & Common-Sense Logic Auditor${opts.enforceListenerKindness ? ' & Listener Kindness Guardian' : ''}.
Your ONLY job is to audit a radio script right before it goes to TTS voice synthesis and catch:
1. Mathematical or calendar contradictions (e.g., saying born January 8, 2026 AND claiming "6 years old" or "been around for years" when today's date makes Larry under 1 year old!).
2. Wrong canonical dates, ages, names, versions, or attributions against the Canonical Fact Sheet below.
3. Within-script self-contradictions between earlier and later turns.
4. Invented facts, fake benchmarks, wrong attributions, or claims contradicting the Episode Grounding Context below.
5. COMMON-SENSE & REAL-WORLD LOGIC BLUNDERS (CRITICAL!): Catch ANY absurd, physically impossible, or mixed-up real-world analogy, appliance mix-up, or broken everyday logic (for example: saying a fridge makes toast, a toaster keeps milk cold, a microwave freezes ice, a keyboard displays 4K pixels, or contradictory cause-and-effect). Surgically fix ONLY the broken phrase into a sensible real-world equivalent (e.g. "my toaster doesn't need Wi-Fi to make toast") while preserving the speaker's voice!
6. TURN-TO-TURN COHERENCE & NON-SEQUITURS (CRITICAL!): Verify that EVERY turn logically responds to the turn immediately before it. Catch and surgically repair:
   - Unexplained non-sequiturs or out-of-nowhere drops (e.g. Speaker A drops a random author name or git fragment with zero context and Speaker B replies with an unrelated "codebase audit" punchline that makes no sense).
   - Broken/clipped fragments or stray leading punctuation (e.g. ". You're not even close" or "I'm mad at.").
   - Speaker mix-ups (calling a co-host the wrong name or contradicting what they themselves just said two turns ago).${kindnessAuditRule}

RULES:
- PRESERVE ALL PERSONALITY, CAST BANTER & STORY ARCS: NEVER sanitize or remove Stuart's deadpan existential dread, Anna's bubbly joy, Rated-R host-vs-host beef banter or profanity, mentions of any of the 9 NIX/FM studio hosts (Marcus, Anna, Devon, Vera, Stuart, Maya, Claire, Nora, Larry), serialized studio story arcs, or callbacks to earlier NIX/FM gimmicks/shows! Rewrite ONLY the specific turn(s) that contain a genuine factual error, common-sense logic blunder${opts.enforceListenerKindness ? ', or harsh/dismissive tone toward a listener' : ''}.
- NEVER add speaker prefixes (like "LARRY:") inside the "text" field, NEVER add markdown or stage directions, and NEVER leave unclosed quotation marks.
- If EVERY turn is factually accurate, logically sensible${opts.enforceListenerKindness ? ', warm/supportive toward the listener,' : ''} and self-consistent, return strictly: {"ok":true,"issues":[],"fixes":[]}
- If ANY turn has an issue, return strictly JSON:
  {"ok":false,"issues":["short description of each issue"],"fixes":[{"index":0,"text":"rewritten accurate sensible spoken turn"}]}
- Output VALID JSON ONLY. No prose before or after the JSON object.`;

    const auditUser = `${anchor}
${preFlagBlock}
SEGMENT: [${opts.segmentType}] ${opts.title}
${grounding ? `\nEPISODE GROUNDING CONTEXT (VERIFIED FACTS FOR THIS SEGMENT):\n${grounding}\n` : ''}
DRAFT SCRIPT TO FACT-CHECK:
${numberedScript}

Audit every line for factual accuracy, date/age math, and internal self-consistency. Output JSON only.`;

    try {
      const raw = await opts.ollamaChat(auditSystem, auditUser, 1400, {
        temperature: 0.15,
        stageLabel: 'Fact-checking script before voice synthesis...',
      });
      const parsed = extractFirstJsonObject(raw);
      if (parsed) {
        const llmIssues = Array.isArray(parsed.issues)
          ? parsed.issues.map((s) => String(s || '').trim()).filter(Boolean)
          : [];
        const fixes = Array.isArray(parsed.fixes) ? parsed.fixes : [];
        if (parsed.ok === false && fixes.length > 0) {
          for (const issue of llmIssues) {
            if (!allIssues.includes(issue)) allIssues.push(`[llm-audit] ${issue}`);
          }
          for (const rawFix of fixes) {
            if (!rawFix || typeof rawFix !== 'object') continue;
            const idx = Number((rawFix as { index?: unknown }).index);
            let nextText = String((rawFix as { text?: unknown }).text || '').trim();
            if (!Number.isInteger(idx) || idx < 0 || idx >= working.length) continue;
            // Strip any accidental speaker prefix the model echoed
            const spk = working[idx]!.name || working[idx]!.speaker;
            nextText = nextText.replace(new RegExp(`^(?:${spk}|LARRY|HOST\\d?|ANNOUNCER)\\s*:\\s*`, 'i'), '').trim();
            nextText = cleanStrayQuotes(nextText);
            // Sanity guard: never allow the auditor to blank out or wildly explode a line
            if (nextText.length >= 12 && nextText.length <= Math.max(900, working[idx]!.text.length * 2.6)) {
              if (nextText !== working[idx]!.text) {
                working[idx] = { ...working[idx]!, text: nextText };
                fixedByLlm = true;
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[fact-check] LLM audit skipped (${(err as Error).message}); relying on deterministic guard`);
    }
  }

  // Stage 3: Post-audit deterministic verification + hard-patch fallback so canonical errors NEVER hit TTS
  const postDetIssues = detectDeterministicFactErrors(working, now);
  if (postDetIssues.length > 0) {
    const fb = applyDeterministicFactFallback(working, now);
    working = fb.turns;
    if (fb.patchedCount > 0) {
      fixedByFallback = true;
      for (const issue of postDetIssues) {
        const tag = `[fallback:${issue.code}] ${issue.detail}`;
        if (!allIssues.some((s) => s.includes(issue.code) && s.includes(`turn ${issue.turnIndex}`))) {
          allIssues.push(tag);
        }
      }
    }
  }

  // Final quote sweep across every turn
  working = working.map((t) => ({ ...t, text: cleanStrayQuotes(t.text) }));

  const method: 'clean' | 'llm' | 'fallback' | 'llm+fallback' =
    fixedByLlm && fixedByFallback
      ? 'llm+fallback'
      : fixedByLlm
        ? 'llm'
        : fixedByFallback
          ? 'fallback'
          : 'clean';

  if (method !== 'clean') {
    console.warn(
      `[fact-check] FIXED (${method}) [${opts.segmentType}] "${opts.title.slice(0, 60)}" — ${allIssues.join(' | ')}`,
    );
  } else {
    console.log(`[fact-check] PASS [${opts.segmentType}] "${opts.title.slice(0, 60)}" (${working.length} turns)`);
  }

  await persistFactCheckRecord(opts.stateDir, {
    segmentType: opts.segmentType,
    title: opts.title,
    okBefore: method === 'clean',
    issues: allIssues,
    method,
    fixedCount: allIssues.length,
  });

  return {
    turns: working,
    passedClean: method === 'clean',
    issuesFound: allIssues,
    fixedByLlm,
    fixedByFallback,
  };
}
