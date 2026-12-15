import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractPublicUrls, formatRelativeAge } from './fred-memory.ts';

export interface StudioBannerRecord {
  id: string;
  text: string;
  postedAt: string;
  expiresAt: string;
  durationMin: number;
  persistent?: boolean;
  readOnAir?: boolean;
}

export interface ActiveStudioBanner extends StudioBannerRecord {
  remainingSec: number;
  remainingMin: number;
}

export interface StudioNoteQueueRecord {
  id: string;
  name: string;
  location: string;
  verifiedFred: true;
  isStudioNote: true;
  studioNoteId: string;
  studioNoteDurationMin: number;
  question: string;
  sources: string[];
  facts: string[];
  createdAt: string;
  askedAt: string;
}

export function extractXHandlesFromText(text: string): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[^a-zA-Z0-9_./])@([A-Za-z0-9_]{1,15})(?=$|[^a-zA-Z0-9_.])/g;
  for (const m of String(text || '').matchAll(re)) {
    const handle = m[1];
    if (!handle) continue;
    const key = handle.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      hits.push(`@${handle}`);
    }
  }
  return hits.slice(0, 6);
}

export function shouldSkipDuplicateStudioNoteReadout(
  prevActive: Pick<StudioBannerRecord, 'text' | 'readOnAir'> | null | undefined,
  newText: string,
): boolean {
  if (!prevActive?.text) return false;
  // If the previous banner was silent (Banner Only), upgrading the same note to Hosts Comment MUST read on air!
  if (prevActive.readOnAir === false) return false;
  return prevActive.text.trim().toLowerCase() === String(newText || '').trim().toLowerCase();
}

export async function readActiveStudioBanner(
  stateDir: string,
  nowMs = Date.now(),
): Promise<ActiveStudioBanner | null> {
  try {
    const raw = await readFile(join(stateDir, 'studio-banner.json'), 'utf8');
    const parsed = JSON.parse(raw) as StudioBannerRecord;
    if (!parsed || typeof parsed.text !== 'string' || !parsed.text.trim()) {
      return null;
    }
    const isPersistent = Boolean(parsed.persistent || parsed.durationMin === 0);
    if (isPersistent) {
      return {
        ...parsed,
        persistent: true,
        durationMin: 0,
        remainingSec: 0,
        remainingMin: 0,
      };
    }
    if (!parsed.expiresAt) return null;
    const expMs = Date.parse(parsed.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs) return null;
    const remainingSec = Math.max(0, Math.ceil((expMs - nowMs) / 1000));
    return {
      ...parsed,
      remainingSec,
      remainingMin: Math.max(1, Math.ceil(remainingSec / 60)),
    };
  } catch {
    return null;
  }
}

export function buildStudioNoteQueueRecord(rec: StudioBannerRecord): StudioNoteQueueRecord {
  const urls = extractPublicUrls(rec.text);
  const handles = extractXHandlesFromText(rec.text);
  const ts = Date.parse(rec.postedAt) || Date.now();
  const id = `note-${ts}`;

  const isPersistent = Boolean(rec.persistent || rec.durationMin === 0);
  const durationPhrase = isPersistent
    ? 'PINNED AT THE TOP OF EVERY LISTENER\'S SCREEN UNTIL FRED CLEARS IT'
    : `SCROLLING AT THE TOP OF EVERY LISTENER'S SCREEN RIGHT NOW FOR ${rec.durationMin} MINUTES`;
  const facts: string[] = [
    `LIVE STUDIO NOTE BANNER POSTED BY FRED (${durationPhrase}): "${rec.text}"`,
    'This is an official live Studio Note posted by Fred from the verified Studio Mode NOTE button so every listener on Channel 1 and Channel 2 sees it at the top of their screen.',
    'Read Fred\'s note clearly and faithfully on the air (keep EVERY key detail, speed/number, timeframe, abbreviation, @handle, and URL accurate — do NOT invent extra outage times, technical claims, or specs that Fred did not write).',
  ];

  if (handles.length > 0) {
    facts.push(`X HANDLES MENTIONED IN FRED'S NOTE (shout them out warmly on air and remind listeners they're clickable right in the banner): ${handles.join(', ')}`);
  }
  if (urls.length > 0) {
    facts.push(`LINKS IN FRED'S NOTE (remind listeners they can click the link right in the banner or on the station site): ${urls.join(', ')}`);
  }

  return {
    id,
    name: 'Fred',
    location: 'SS Omarchy (Live Studio Note)',
    verifiedFred: true,
    isStudioNote: true,
    studioNoteId: rec.id,
    studioNoteDurationMin: rec.durationMin,
    question: rec.text,
    sources: urls.length > 0 ? urls : ['https://radio.nixfred.com'],
    facts,
    createdAt: rec.postedAt,
    askedAt: rec.postedAt,
  };
}

export function buildActiveStudioBannerPromptBlock(
  banner: ActiveStudioBanner | null,
  nowMs = Date.now(),
): string {
  if (!banner || !banner.text.trim()) return '';
  if (banner.readOnAir === false) return '';
  const age = formatRelativeAge(banner.postedAt, new Date(nowMs));
  const urls = extractPublicUrls(banner.text);
  const handles = extractXHandlesFromText(banner.text);
  const extras = [
    handles.length ? `Handles: ${handles.join(', ')}` : '',
    urls.length ? `Links: ${urls.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const isPersistent = Boolean(banner.persistent || banner.durationMin === 0);
  const windowLabel = isPersistent ? 'pinned until cleared' : `active for ~${banner.remainingMin}m more`;
  return [
    `LIVE STUDIO NOTE BANNER ON YOUR CONSOLE RIGHT NOW (posted by Fred ${age}, ${windowLabel} across all listener screens):`,
    `"${banner.text}"${extras ? ` (${extras})` : ''}`,
    '(Both hosts can see this amber banner scrolling at the top of the studio screen right now — feel free to mention or weave it in naturally if it fits the conversation, without robotically reading it word-for-word on every segment.)',
  ].join('\n');
}
