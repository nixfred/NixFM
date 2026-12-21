// NIX/FM Reusable Season Engine & Registry
// Single source of truth for switching NIX/FM cleanly between seasons (S1 Cruise,
// S2 Station NIX-1, S3 NIX-DEEP 1, and future S4+ seasons) via one env knob:
//   NIXFM_ACTIVE_SEASON=2 (default today) | 3 (NIX-DEEP 1 Submarine) | ...
//
// Keeping season metadata centralized eliminates the ad-hoc post-launch patches
// Season 2 required (OG cards, HUD badges, wire leads, poll rollover, archive slugs).

import { join } from 'node:path';

export type SeasonId = 1 | 2 | 3 | 4;

export interface SeasonPollOptionSpec {
  id: string;
  name: string;
  shortLabel: string;
  tagline: string;
  href: string;
}

export interface SeasonMetadata {
  season: SeasonId;
  slug: string;
  name: string;
  subtitle: string;
  codePrefix: string; // CR | NX | ND
  badgePrefix: string; // S1 | S2 | S3
  cycleLabel: string; // Voyage Cycle | Orbit Cycle | Patrol Cycle
  wireLead: string;
  blueprintPath: string;
  blueprintTitle: string;
  ogImagePath: string;
  ogVersion: string;
  ogTitleLive: string;
  ogTitleFallback: string;
  ogDescription: string;
  ogImageAlt: string;
  noscriptHeadline: string;
  noscriptSummary: string;
  stateFilename: string;
  catalogFilename: string;
  pollTargetSeason: number;
  pollTitle: string;
  pollCandidates: readonly SeasonPollOptionSpec[];
}

export const SEASON_3_POLL_CANDIDATES: readonly SeasonPollOptionSpec[] = [
  {
    id: 'sub',
    name: 'NIX-DEEP 1',
    shortLabel: 'Submarine',
    tagline: 'Surplus nuclear research sub 2 miles deep',
    href: '/sub',
  },
  {
    id: 'train',
    name: 'THE NIX EXPRESS',
    shortLabel: 'Bunker Train',
    tagline: 'Armored 10-car transcontinental bunker train',
    href: '/train',
  },
  {
    id: 'vault',
    name: 'BUNKER NIX-9',
    shortLabel: 'Missile Silo',
    tagline: '1962 Titan II underground missile silo',
    href: '/vault',
  },
] as const;

export const SEASON_4_POLL_CANDIDATES: readonly SeasonPollOptionSpec[] = [
  {
    id: 'train',
    name: 'THE NIX EXPRESS',
    shortLabel: 'Bunker Train',
    tagline: 'Armored 10-car transcontinental bunker train',
    href: '/train',
  },
  {
    id: 'vault',
    name: 'BUNKER NIX-9',
    shortLabel: 'Missile Silo',
    tagline: '1962 Titan II underground missile silo',
    href: '/vault',
  },
  {
    id: 'polar',
    name: 'NIX-POLE 1',
    shortLabel: 'Ice Station',
    tagline: '1978 Antarctic research outpost at -60C ambient cooling',
    href: '/polar',
  },
] as const;

export const SEASON_5_POLL_CANDIDATES: readonly SeasonPollOptionSpec[] = [
  { ...SEASON_4_POLL_CANDIDATES[0]!, tagline: 'Ride the last armored radio train across the continent' },
  SEASON_4_POLL_CANDIDATES[1]!,
  { id: 'sky', name: 'SKYHOOK 9', shortLabel: 'Airship', tagline: 'A drifting weather lab with one last cylinder of helium', href: '/sky' },
];

export const SEASON_REGISTRY: Record<SeasonId, SeasonMetadata> = {
  1: {
    season: 1,
    slug: 'cruise',
    name: 'SS OMARCHY',
    subtitle: 'World Cruise At Sea',
    codePrefix: 'CR',
    badgePrefix: 'S1',
    cycleLabel: 'Voyage Cycle',
    wireLead: 'SS OMARCHY:',
    blueprintPath: '/space',
    blueprintTitle: 'Season 1 SS Omarchy Archive',
    ogImagePath: '/v2/og-station-nix1.jpg',
    ogVersion: '20261215-nix1',
    ogTitleLive: 'ON AIR: {title} | NIX/FM (SS OMARCHY)',
    ogTitleFallback: 'NIX/FM | Live 24/7 Local-AI Talk Radio aboard SS OMARCHY',
    ogDescription:
      'Season 1 aboard the SS Omarchy world cruise. 100% local-AI voices & GPU art ($0 cloud API), live chat replies & Call In at NixFM.com.',
    ogImageAlt: 'NIX/FM Broadcast Control Wall live aboard SS Omarchy',
    noscriptHeadline: 'NIX/FM - 100% Local-AI 24/7 Broadcast Studio (SS OMARCHY)',
    noscriptSummary:
      'Self-hosted autonomous AI talk radio built by Fred Nix (@nixfred) and Larry aboard the SS Omarchy.',
    stateFilename: 'omarchy-cruise-state.json',
    catalogFilename: 'omarchy-cruise-200.json',
    pollTargetSeason: 2,
    pollTitle: 'Vote Next Season (Season 2)',
    pollCandidates: SEASON_3_POLL_CANDIDATES,
  },
  2: {
    season: 2,
    slug: 'space',
    name: 'STATION NIX-1',
    subtitle: 'Low Earth Orbit · 254 mi Up',
    codePrefix: 'NX',
    badgePrefix: 'S2',
    cycleLabel: 'Orbit Cycle',
    wireLead: 'STATION NIX-1:',
    blueprintPath: '/space',
    blueprintTitle: 'Season 2 · STATION NIX-1 Blueprint',
    ogImagePath: '/v2/og-station-nix1.jpg',
    ogVersion: '20261215-nix1',
    ogTitleLive: 'ON AIR: {title} | NIX/FM (STATION NIX-1)',
    ogTitleFallback: 'NIX/FM | Live 24/7 Local-AI Talk Radio from STATION NIX-1',
    ogDescription:
      'Season 2 aboard STATION NIX-1 in low Earth orbit (500-segment storyline). 100% local-AI voices & GPU art ($0 cloud API), live chat replies & Call In at NixFM.com.',
    ogImageAlt: 'NIX/FM Broadcast Control Wall live from STATION NIX-1 in low Earth orbit',
    noscriptHeadline: 'NIX/FM — 100% Local-AI 24/7 Broadcast Studio (STATION NIX-1)',
    noscriptSummary:
      'Self-hosted autonomous AI talk radio built by Fred Nix (@nixfred) and Larry. Season 2 broadcasts 24/7 from low Earth orbit aboard STATION NIX-1 with 100% local GPU voices (Qwen3-TTS) and local GPU artwork (MOSS-Image) on a Minisforum MS-S1 MAX.',
    stateFilename: 'nix-station-state.json',
    catalogFilename: 'nix-station-500.json',
    pollTargetSeason: 3,
    pollTitle: 'Vote Next Season (Season 3)',
    pollCandidates: SEASON_3_POLL_CANDIDATES,
  },
  3: {
    season: 3,
    slug: 'sub',
    name: 'NIX-DEEP 1',
    subtitle: 'Abyssal Research Submarine · 2 Miles Down',
    codePrefix: 'ND',
    badgePrefix: 'S3',
    cycleLabel: 'Patrol Cycle',
    wireLead: 'NIX-DEEP 1:',
    blueprintPath: '/sub',
    blueprintTitle: 'Season 3 · NIX-DEEP 1 Submarine Blueprint',
    ogImagePath: '/v2/og-nix-deep-1.jpg',
    ogVersion: '20261219-nd1',
    ogTitleLive: 'ON AIR: {title} | NIX/FM (NIX-DEEP 1)',
    ogTitleFallback: 'NIX/FM | Live 24/7 Local-AI Talk Radio from NIX-DEEP 1',
    ogDescription:
      'Season 3 aboard NIX-DEEP 1 two miles under the Atlantic (500-segment submarine storyline). 100% local-AI voices & GPU art ($0 cloud API), live chat replies & Call In at NixFM.com.',
    ogImageAlt: 'NIX/FM Broadcast Control Wall live from NIX-DEEP 1 two miles underwater',
    noscriptHeadline: 'NIX/FM - 100% Local-AI 24/7 Broadcast Studio (NIX-DEEP 1)',
    noscriptSummary:
      'Self-hosted autonomous AI talk radio built by Fred Nix (@nixfred) and Larry. Season 3 broadcasts 24/7 from two miles beneath the Atlantic aboard 1986 Cold-War research submarine NIX-DEEP 1 with 100% local GPU voices (Qwen3-TTS) and local GPU artwork (MOSS-Image) on a Minisforum MS-S1 MAX.',
    stateFilename: 'nix-deep-state.json',
    catalogFilename: 'nix-deep-500.json',
    pollTargetSeason: 4,
    pollTitle: 'Vote Next Season (Season 4)',
    pollCandidates: SEASON_4_POLL_CANDIDATES,
  },
  4: {
    season: 4, slug: 'polar', name: 'NIX-POLE 1', subtitle: 'Line Nine · Ross Island, Antarctica',
    codePrefix: 'PL', badgePrefix: 'S4', cycleLabel: 'Winter', wireLead: 'LINE NINE',
    blueprintPath: '/polar', blueprintTitle: 'Season 4 · Line Nine field log',
    ogImagePath: '/v2/og-nix-pole-1.jpg', ogVersion: '20261220-photo',
    ogTitleLive: '{title} | Line Nine · NIX/FM', ogTitleFallback: 'NIX/FM · Line Nine | Season 4',
    ogDescription: 'A 1978 Antarctic outpost. A tape that plays 78 seconds ahead. Larry runs the broadcast. You decide what happens next.',
    ogImageAlt: 'The last light on Ross Island, NIX-POLE 1, Antarctica',
    noscriptHeadline: 'NIX/FM · Season 4 · Line Nine',
    noscriptSummary: 'Fred gave Larry control of the show. At a fictional Antarctic outpost, listeners hold the ninth line. Listen to the premiere and steer the next watch.',
    stateFilename: 'nix-pole.sqlite', catalogFilename: 'nix-pole.json',
    pollTargetSeason: 5, pollTitle: 'Vote Next Season (Season 5)', pollCandidates: SEASON_5_POLL_CANDIDATES,
  },
};

/**
 * Resolves the active season number from environment variables.
 * - Explicit `NIXFM_ACTIVE_SEASON` (1 through 4) always wins.
 * - Backward compatible: if unset and `NIX_STATION_SEASON2` is explicitly disabled ('0'/'false'/'off'), returns 1.
 * - Otherwise defaults to Season 2 (STATION NIX-1).
 */
export function getActiveSeasonNumber(env: Record<string, string | undefined> = process.env): SeasonId {
  const explicit = String(env.NIXFM_ACTIVE_SEASON ?? '').trim();
  if (/^(4|polar|nix-pole)$/i.test(explicit)) return 4;
  if (explicit === '3' || explicit.toLowerCase() === 'sub' || explicit.toLowerCase() === 'nix-deep') return 3;
  if (explicit === '2' || explicit.toLowerCase() === 'space' || explicit.toLowerCase() === 'station') return 2;
  if (explicit === '1' || explicit.toLowerCase() === 'cruise') return 1;
  const legacyS2 = String(env.NIX_STATION_SEASON2 ?? '1').trim().toLowerCase();
  if (legacyS2 === '0' || legacyS2 === 'false' || legacyS2 === 'off' || legacyS2 === 'no') return 1;
  return 2;
}

export function getActiveSeasonMeta(env: Record<string, string | undefined> = process.env): SeasonMetadata {
  return SEASON_REGISTRY[getActiveSeasonNumber(env)];
}

export function getSeasonMeta(season: SeasonId): SeasonMetadata {
  return SEASON_REGISTRY[season];
}

export function isSeason3DeepEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return getActiveSeasonNumber(env) === 3;
}

export function getSeasonCatalogPath(season: SeasonId): string {
  return join(import.meta.dir, '..', 'data', SEASON_REGISTRY[season].catalogFilename);
}

export function extractSeasonEpisodeCode(input: string): string | null {
  const s = String(input || '');
  const polar = /(?:^|[-_\s])PL[-_]?(\d{4})(?=$|[-_.\s])/i.exec(s);
  if (polar && Number(polar[1]) > 0 && Number(polar[1]) <= 4000) return 'PL-' + polar[1];
  const m = /\b(NX|ND|CR)[-_]?(\d{1,3})\b/i.exec(s);
  if (!m?.[1] || !m[2]) return null;
  const num = Number.parseInt(m[2], 10);
  if (!Number.isFinite(num) || num < 1 || num > 500) return null;
  return `${m[1].toUpperCase()}-${String(num).padStart(3, '0')}`;
}
