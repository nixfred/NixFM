// NIX/FM 2.0 IPTV M3U8 Playlist & XMLTV Program Guide (EPG) Generator
// Powers Uber TV (Omarchy program guide), VLC, mpv, Kodi, Apple TV, and any IPTV player
// with 1280x720 H.264/AAC live HLS streams for Channel 1 (Talk Radio) and Channel 2 (Omarchy Radio).

export interface IptvProgramSlot {
  title: string;
  description: string;
  category: string;
  startMs: number;
  endMs: number;
  subTitle?: string;
}

export interface XmltvEpgInput {
  publicOrigin: string;
  nowMs?: number;
  ch1Now?: {
    title: string;
    subtitle?: string;
    elapsedSec?: number;
    durationSec?: number;
  } | null;
  ch1Upcoming?: Array<{
    title: string;
    subtitle?: string;
    durationSec?: number;
  }>;
  ch2Now?: {
    title: string;
    artist?: string;
    track?: number | null;
    bside?: number | null;
    backstory?: string;
    elapsedSec?: number;
    durationSec?: number;
  } | null;
  ch2Next?: {
    title: string;
    artist?: string;
    track?: number | null;
    bside?: number | null;
  } | null;
}

export function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatXmltvUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())} +0000`
  );
}

export function buildIptvPlaylist(publicOrigin: string): string {
  const origin = publicOrigin.replace(/\/+$/, '');
  const lines = [
    `#EXTM3U url-tvg="${origin}/iptv/epg.xml"`,
    `#EXTINF:-1 tvg-id="nixfm.ch1" tvg-name="NIX/FM CH 1 · Talk Radio" tvg-logo="${origin}/v2/studio-hero-default.jpg" group-title="NIX/FM",NIX/FM CH 1 · Talk Radio`,
    `${origin}/iptv/ch1/stream.m3u8`,
    `#EXTINF:-1 tvg-id="nixfm.ch2" tvg-name="NIX/FM CH 2 · Omarchy Radio" tvg-logo="${origin}/art/bumper-cover-01.jpg" group-title="NIX/FM",NIX/FM CH 2 · Omarchy Radio`,
    `${origin}/iptv/ch2/stream.m3u8`,
    '',
  ];
  return lines.join('\n');
}

function buildHalfHourGrid(
  startMs: number,
  horizonMs: number,
  templates: Array<{ title: string; subTitle: string; description: string; category: string }>,
): IptvProgramSlot[] {
  const out: IptvProgramSlot[] = [];
  const halfHour = 30 * 60_000;
  // Align first repeating block cleanly to the next half-hour boundary (or 30m after startMs if close)
  let cursor = startMs;
  let idx = Math.floor(cursor / halfHour) % templates.length;
  while (cursor < horizonMs) {
    const nextBoundary = Math.ceil((cursor + 60_000) / halfHour) * halfHour;
    const stop = Math.min(horizonMs, Math.max(cursor + 10 * 60_000, nextBoundary));
    const tpl = templates[idx % templates.length]!;
    out.push({
      title: tpl.title,
      subTitle: tpl.subTitle,
      description: tpl.description,
      category: tpl.category,
      startMs: cursor,
      endMs: stop,
    });
    cursor = stop;
    idx += 1;
  }
  return out;
}

export function buildXmltvEpg(input: XmltvEpgInput): string {
  const origin = input.publicOrigin.replace(/\/+$/, '');
  const nowMs = input.nowMs ?? Date.now();
  const horizonMs = nowMs + 24 * 3600_000;
  const pastStartMs = nowMs - 30 * 60_000;

  // Channel 1 schedule
  const ch1Slots: IptvProgramSlot[] = [];
  let ch1Cursor = nowMs;
  if (input.ch1Now?.title) {
    const elMs = Math.max(0, Number(input.ch1Now.elapsedSec || 0) * 1000);
    const durMs = Math.max(60_000, Number(input.ch1Now.durationSec || 240) * 1000);
    const startMs = Math.min(nowMs, nowMs - elMs);
    const endMs = Math.max(nowMs + 60_000, startMs + durMs);
    if (startMs > pastStartMs + 60_000) {
      ch1Slots.push({
        title: 'NIX/FM 2.0 Live Talk Radio',
        subTitle: 'Larry & the 9-Host Local-AI Studio',
        description: '24/7 100% local-AI tech talk radio from Atlanta covering Omarchy, Linux, local LLMs, and live listener call-ins.',
        category: 'Talk',
        startMs: pastStartMs,
        endMs: startMs,
      });
    }
    ch1Slots.push({
      title: input.ch1Now.title,
      subTitle: input.ch1Now.subtitle || 'Live on NIX/FM CH 1',
      description: input.ch1Now.subtitle
        ? `${input.ch1Now.subtitle} — Live 24/7 from the NIX/FM local-AI studio in Atlanta.`
        : 'Live 24/7 from the NIX/FM local-AI studio in Atlanta.',
      category: 'Talk',
      startMs,
      endMs,
    });
    ch1Cursor = endMs;
  } else {
    ch1Cursor = pastStartMs;
  }

  for (const up of (input.ch1Upcoming || []).slice(0, 6)) {
    if (!up.title) continue;
    const durMs = Math.max(90_000, Number(up.durationSec || 210) * 1000);
    ch1Slots.push({
      title: up.title,
      subTitle: up.subtitle || 'Up Next on NIX/FM CH 1',
      description: up.subtitle || 'Queued live segment from the NIX/FM 2.0 studio.',
      category: 'Talk',
      startMs: ch1Cursor,
      endMs: ch1Cursor + durMs,
    });
    ch1Cursor += durMs;
  }

  ch1Slots.push(
    ...buildHalfHourGrid(ch1Cursor, horizonMs, [
      {
        title: 'NIX/FM 2.0 Live Talk Radio',
        subTitle: 'Larry, Marcus, Vera & the Studio Cast',
        description: '24/7 local-AI tech talk, Omarchy news, GitHub trending, and live listener Q&A at radio.nixfred.com.',
        category: 'Talk',
      },
      {
        title: 'NIX/FM Tech Roundtable & Call-Ins',
        subTitle: 'Live Listener Questions & Dev Bait Repo Reviews',
        description: 'Submit questions, voice call-ins, or GitHub repos at radio.nixfred.com for live multi-host studio coverage.',
        category: 'Tech',
      },
      {
        title: 'Streets of ATL & Local-AI Deep Dives',
        subTitle: 'On-Location Atlanta Field Bits + Zero-Cloud Silicon',
        description: 'Field dispatches across Atlanta paired with zero-cloud local-AI builds running on Radeon 8060S.',
        category: 'Talk',
      },
    ]),
  );

  // Channel 2 schedule
  const ch2Slots: IptvProgramSlot[] = [];
  let ch2Cursor = nowMs;
  if (input.ch2Now?.title) {
    const elMs = Math.max(0, Number(input.ch2Now.elapsedSec || 0) * 1000);
    const durMs = Math.max(60_000, Number(input.ch2Now.durationSec || 240) * 1000);
    const startMs = Math.min(nowMs, nowMs - elMs);
    const endMs = Math.max(nowMs + 60_000, startMs + durMs);
    const numTag =
      input.ch2Now.track != null
        ? `#${input.ch2Now.track}`
        : input.ch2Now.bside != null
          ? `B-Side #${input.ch2Now.bside}`
          : '';
    const titleLine = [numTag, input.ch2Now.title, input.ch2Now.artist ? `by ${input.ch2Now.artist}` : '']
      .filter(Boolean)
      .join(' ');
    if (startMs > pastStartMs + 60_000) {
      ch2Slots.push({
        title: 'Official Omarchy Radio: Behind the Music',
        subTitle: 'Hosted by DJ nixfred (@nixfred)',
        description: 'The 33-to-1 Official Omarchy Radio Countdown plus 69 community B-Sides with full artist backstories.',
        category: 'Music',
        startMs: pastStartMs,
        endMs: startMs,
      });
    }
    ch2Slots.push({
      title: titleLine || input.ch2Now.title,
      subTitle: 'DJ nixfred · Official Omarchy Radio',
      description:
        input.ch2Now.backstory ||
        'Official Omarchy Radio Behind the Music hosted by DJ nixfred (@nixfred).',
      category: 'Music',
      startMs,
      endMs,
    });
    ch2Cursor = endMs;
  } else {
    ch2Cursor = pastStartMs;
  }

  if (input.ch2Next?.title) {
    const nTag =
      input.ch2Next.track != null
        ? `#${input.ch2Next.track}`
        : input.ch2Next.bside != null
          ? `B-Side #${input.ch2Next.bside}`
          : '';
    const nextLine = [nTag, input.ch2Next.title, input.ch2Next.artist ? `by ${input.ch2Next.artist}` : '']
      .filter(Boolean)
      .join(' ');
    ch2Slots.push({
      title: nextLine || input.ch2Next.title,
      subTitle: 'Up Next · DJ nixfred',
      description: 'Official Omarchy Radio Behind the Music hosted by DJ nixfred (@nixfred).',
      category: 'Music',
      startMs: ch2Cursor,
      endMs: ch2Cursor + 4 * 60_000,
    });
    ch2Cursor += 4 * 60_000;
  }

  ch2Slots.push(
    ...buildHalfHourGrid(ch2Cursor, horizonMs, [
      {
        title: 'Official Omarchy Radio: 33 to 1 Countdown',
        subTitle: 'Behind the Music with DJ nixfred (@nixfred)',
        description: 'Every track from the Official Omarchy Radio vault with creator backstories, lyric highlights, and DJ nixfred intros.',
        category: 'Music',
      },
      {
        title: 'NIX/FM B-Sides: Beyond the 33',
        subTitle: '69 Community Omarchy Tracks with DJ nixfred',
        description: 'Deep cuts and community anthems from Omarchy builders worldwide, 24/7 in stereo.',
        category: 'Music',
      },
    ]),
  );

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tv generator-info-name="NIX/FM 2.0" generator-info-url="https://radio.nixfred.com">',
    '  <channel id="nixfm.ch1">',
    '    <display-name>NIX/FM CH 1 · Talk Radio</display-name>',
    '    <display-name>NIX/FM CH 1</display-name>',
    `    <icon src="${escapeXml(origin)}/v2/studio-hero-default.jpg"/>`,
    '  </channel>',
    '  <channel id="nixfm.ch2">',
    '    <display-name>NIX/FM CH 2 · Omarchy Radio</display-name>',
    '    <display-name>NIX/FM CH 2</display-name>',
    `    <icon src="${escapeXml(origin)}/art/bumper-cover-01.jpg"/>`,
    '  </channel>',
  ];

  const emitSlots = (channelId: string, slots: IptvProgramSlot[]) => {
    for (const s of slots) {
      if (s.endMs <= s.startMs) continue;
      lines.push(
        `  <programme start="${formatXmltvUtc(s.startMs)}" stop="${formatXmltvUtc(s.endMs)}" channel="${escapeXml(channelId)}">`,
      );
      lines.push(`    <title lang="en">${escapeXml(s.title)}</title>`);
      if (s.subTitle) {
        lines.push(`    <sub-title lang="en">${escapeXml(s.subTitle)}</sub-title>`);
      }
      lines.push(`    <desc lang="en">${escapeXml(s.description)}</desc>`);
      lines.push(`    <category lang="en">${escapeXml(s.category)}</category>`);
      lines.push('  </programme>');
    }
  };

  emitSlots('nixfm.ch1', ch1Slots);
  emitSlots('nixfm.ch2', ch2Slots);
  lines.push('</tv>', '');
  return lines.join('\n');
}
