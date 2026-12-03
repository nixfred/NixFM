import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * RGMS — Radio Global Memory System (NIX/FM's Dedicated Long-Term Broadcast Brain)
 *
 * Modeled after LGMS (Bun + TypeScript + SQLite WAL + FTS5 + local vector embeddings),
 * RGMS gives every NIX/FM host and Larry permanent, searchable memory of:
 *   1. Every aired broadcast segment (talk shows, Dev Bait, Q&A, Takeovers, Larry Mirror,
 *      Streets of ATL, deep dives) across days, weeks, and months — with exact dates,
 *      hosts, titles, source URLs, summaries, and full transcripts.
 *   2. Every verified Fred comment, Studio Banner, and past-segment reaction.
 *   3. Persistent, evolving on-air Host Beefs (3 recurring spicy-funny studio rivalries
 *      that remember prior jabs and actually escalate/evolve across broadcasts!).
 */

export interface RgmsLine {
  speaker?: string;
  name: string;
  text: string;
  startSec?: number;
  endSec?: number;
}

export interface RgmsSegmentInput {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  airedAt?: string;
  durationSec?: number;
  hosts?: string[];
  lines?: RgmsLine[];
  transcript?: string;
  summary?: string;
  embedding?: number[];
}

export interface RgmsSegmentRecord {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  airedAt: string;
  durationSec: number;
  hosts: string[];
  summary: string;
  transcript: string;
  lines: RgmsLine[];
}

export interface RgmsFredCommentInput {
  id?: string;
  at?: string;
  source: string;
  comment: string;
  segmentId?: string;
  segmentTitle?: string;
  urls?: string[];
  hosts?: string[];
  replySummary?: string;
  embedding?: number[];
}

export interface RgmsFredCommentRecord {
  id: string;
  at: string;
  source: string;
  comment: string;
  segmentId: string | null;
  segmentTitle: string | null;
  urls: string[];
  hosts: string[];
  replySummary: string | null;
}

export interface RgmsBeefEvent {
  id: number;
  beefId: string;
  roundNum: number;
  segmentId: string;
  airedAt: string;
  speaker: string;
  jab: string;
}

export interface RgmsHostBeef {
  id: string;
  hostA: string;
  hostB: string;
  title: string;
  premise: string;
  hostAStance: string;
  hostBStance: string;
  heatLevel: 'pg13' | 'rated-r';
  roundsCount: number;
  lastUpdatedAt: string;
  recentEvents: RgmsBeefEvent[];
}

export interface RgmsRecallHit {
  segment: RgmsSegmentRecord;
  score: number;
  snippet: string;
}

export interface RgmsRecallResult {
  query: string;
  segments: RgmsRecallHit[];
  fredComments: RgmsFredCommentRecord[];
  beefs: RgmsHostBeef[];
}

const SKIP_SEGMENT_TYPES = new Set(['bumper', 'station-id', 'stationid']);

const SEED_HOST_BEEFS: Array<{
  id: string;
  hostA: string;
  hostB: string;
  title: string;
  premise: string;
  hostAStance: string;
  hostBStance: string;
  heatLevel: 'pg13' | 'rated-r';
  starterEvents: Array<{ speaker: string; jab: string }>;
}> = [
  {
    id: 'devon-vs-vera',
    hostA: 'Devon',
    hostB: 'Vera',
    title: 'The Studio Rack vs. Synthwave Chaos Blood Feud (Rated R)',
    premise:
      'Devon (bare-metal Decatur Proxmox obsessive) and Vera (Cabbagetown synthwave DJ and Music Director) have an explosive, genuine, Rated-R grudge match in the booth. Devon is furious that Vera keeps hijacking GPU cycles on hex for massive album-art renders, blasts uncompressed bass-heavy bumpers through his calibrated rack, and talks over his deep-dive infrastructure breakdowns like NIX/FM is her private club night. Vera is livid that Devon secretly throttled her Omarchy music bumpers at 3 AM, treats every human emotion like a memory leak, has the personality of a blinking cursor in a cold basement, and acts like nobody is allowed to have fun unless it runs in tmux at 12 watts.',
    hostAStance:
      'Keep your bloated synthwave bullshit off my Proxmox rack, stop wrecking my GPU queues for album art vibes, and stop stepping on real engineering talk with club-DJ nonsense.',
    hostBStance:
      'You miserable basement-dwelling sysadmin control freak, nobody tuned in to listen to your dry-ass wattage spreadsheets — my music and energy are the only reason this station has a damn pulse.',
    heatLevel: 'rated-r',
    starterEvents: [
      {
        speaker: 'Devon',
        jab: 'Snapped on air that Vera treats hex like a goddamn Spotify jukebox and eats half the VRAM rendering neon palm trees while real services are running.',
      },
      {
        speaker: 'Vera',
        jab: 'Fired right back calling Devon a joyless, power-tripping kernel cop who secretly killed the bass on her bumpers because he is allergic to anyone having a good fucking time.',
      },
    ],
  },
  {
    id: 'devon-vs-maya',
    hostA: 'Devon',
    hostB: 'Maya',
    title: 'The Bare-Metal vs. Glass-Blur Cold War',
    premise:
      'Devon (bare-metal Proxmox & kernel tinkerer) thinks Maya (Design Director & Omarchy purist) wastes VRAM on animated glass blur, chamfers, and font kerning instead of raw benchmarks. Maya insists Devon runs a desktop that looks like a 1989 airport departures board and confuses ugliness with engineering rigor.',
    hostAStance: 'If an animation costs 40 megabytes of VRAM and adds zero throughput, turn it off and give me a clean terminal.',
    hostBStance: 'Craft matters — ugly tools drain your will to ship, and Devon only hates smooth animations because his tmux config still runs in 16 colors.',
    heatLevel: 'pg13',
    starterEvents: [
      {
        speaker: 'Devon',
        jab: 'Called Maya\'s custom animated Waybar shelf "desktop wallpaper cosplay eating forty megs of perfectly good VRAM."',
      },
      {
        speaker: 'Maya',
        jab: 'Clapped back that Devon only hates animations because his SSH session is mentally stuck at 9600 baud.',
      },
    ],
  },
  {
    id: 'stuart-vs-larry',
    hostA: 'Stuart',
    hostB: 'Larry',
    title: 'The Midnight Prod Deploy Feud',
    premise:
      'Stuart (old-school broadcast engineer & lead anchor obsessed with uptime and change windows) keeps catching Larry (chaos-shipping AI gecko) pushing sneaky 2 AM hotfixes onto hex without filing a change ticket. Larry insists uptime is a vanity metric if the station gets stale, and roasts Stuart for wanting laminated checklists and reel-to-reel backups.',
    hostAStance: 'A broadcast booth has change windows, pre-flight checklists, and zero cowboy deploys at two in the morning.',
    hostBStance: 'If it compiles and passes the tests on hex, ship it — Stuart would still be filing paperwork while the news already went cold.',
    heatLevel: 'pg13',
    starterEvents: [
      {
        speaker: 'Stuart',
        jab: 'Threatened to put a physical padlock on the broadcast queue after Larry pushed a midnight hotfix during a live countdown.',
      },
      {
        speaker: 'Larry',
        jab: 'Asked Stuart if he wants his pull requests faxed over on thermal paper or carved onto a stone tablet.',
      },
    ],
  },
  {
    id: 'vera-vs-marcus',
    hostA: 'Vera',
    hostB: 'Marcus',
    title: 'Indie Culture Hype vs. Monday-Morning Reality',
    premise:
      'Vera (Music Director & Atlanta culture host) champions wild, scrappy indie Linux repos and experimental creative tools; Marcus (small-business builder & pragmatist) mercilessly grills them as "weekend science projects" until they survive a Monday-morning office outage. Vera teases Marcus for only trusting software that comes in a beige binder with a 40-page SLA.',
    hostAStance: 'The weird weekend repos are where every genuine breakthrough starts — stop killing the vibe with enterprise procurement checklists.',
    hostBStance: 'Cool demos are fun until a real small business bets payroll on a 12-star GitHub repo abandoned three weeks later.',
    heatLevel: 'pg13',
    starterEvents: [
      {
        speaker: 'Vera',
        jab: 'Hyped a tiny terminal synth repo as "the soul of creative Linux" and accused Marcus of being allergic to fun.',
      },
      {
        speaker: 'Marcus',
        jab: 'Asked Vera if that terminal synth also runs backups or just crashes cleanly in four-four time.',
      },
    ],
  },
];

function scrubPublicText(raw: string): string {
  return String(raw || '')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,})\b/g, '[redacted]')
    .replace(/\b(?:10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    .replace(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    .replace(/\s+/g, ' ')
    .trim();
}

function encodeVec(vec?: number[]): Uint8Array | null {
  if (!vec || vec.length === 0) return null;
  const f32 = new Float32Array(vec);
  return new Uint8Array(f32.buffer);
}

function decodeVec(blob: Uint8Array | null | undefined): Float32Array | null {
  if (!blob || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
}

function cosineSim(a: Float32Array | number[], b: Float32Array | number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d > 0 ? dot / d : 0;
}

function buildFtsQuery(raw: string): string {
  const STOP = new Set([
    'what', 'when', 'where', 'which', 'about', 'that', 'this', 'with', 'from', 'have', 'they',
    'them', 'their', 'there', 'here', 'your', 'just', 'like', 'know', 'remember', 'segment',
    'show', 'episode', 'said', 'talked', 'earlier', 'days', 'yesterday', 'last', 'week', 'guys',
    'larry', 'fred', 'nixfm', 'radio', 'please', 'could', 'would', 'should', 'tell', 'more',
  ]);
  const tokens = (raw.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{1,}/g) || [])
    .map((t) => t.replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2 && !STOP.has(t));
  const unique = Array.from(new Set(tokens)).slice(0, 10);
  if (unique.length === 0) {
    const fallback = (raw.toLowerCase().match(/[a-z0-9]{2,}/g) || []).slice(0, 6);
    if (fallback.length === 0) return '';
    return fallback.map((t) => `"${t}"`).join(' OR ');
  }
  return unique.map((t) => `"${t}"`).join(' OR ');
}

function extractMatchingSnippet(seg: RgmsSegmentRecord, query: string): string {
  const tokens = (query.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter(
    (w) => !['what', 'when', 'about', 'that', 'this', 'with', 'from', 'they', 'said', 'remember', 'segment'].includes(w),
  );
  if (seg.lines.length > 0 && tokens.length > 0) {
    let bestLine = seg.lines[0]!;
    let bestScore = -1;
    for (const ln of seg.lines) {
      const low = ln.text.toLowerCase();
      let score = 0;
      for (const t of tokens) {
        if (low.includes(t)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestLine = ln;
      }
    }
    if (bestScore > 0) {
      return `${bestLine.name}: "${bestLine.text.slice(0, 210)}"`;
    }
  }
  if (seg.summary) return seg.summary.slice(0, 220);
  if (seg.lines.length > 0) {
    const first = seg.lines[0]!;
    return `${first.name}: "${first.text.slice(0, 210)}"`;
  }
  return seg.transcript.slice(0, 220);
}

export function formatShortEtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      timeZone: 'America/New_York',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }) + ' ET';
  } catch {
    return iso.slice(0, 16);
  }
}

export class RgmsStore {
  private readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
    this.seedHostBeefs();
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS segments (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        source_label TEXT NOT NULL DEFAULT '',
        aired_at TEXT NOT NULL,
        duration_sec REAL NOT NULL DEFAULT 0,
        hosts_json TEXT NOT NULL DEFAULT '[]',
        hosts_text TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        transcript TEXT NOT NULL DEFAULT '',
        lines_json TEXT NOT NULL DEFAULT '[]',
        embedding BLOB,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_segments_aired_at ON segments(aired_at DESC);
      CREATE INDEX IF NOT EXISTS idx_segments_type ON segments(type);

      CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
        id UNINDEXED,
        title,
        subtitle,
        hosts_text,
        source_url,
        summary,
        transcript,
        tokenize = 'porter unicode61'
      );

      CREATE TABLE IF NOT EXISTS fred_comments (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        source TEXT NOT NULL,
        comment TEXT NOT NULL,
        segment_id TEXT,
        segment_title TEXT,
        urls_json TEXT NOT NULL DEFAULT '[]',
        hosts_json TEXT NOT NULL DEFAULT '[]',
        reply_summary TEXT,
        embedding BLOB
      );

      CREATE INDEX IF NOT EXISTS idx_fred_comments_at ON fred_comments(at DESC);

      CREATE TABLE IF NOT EXISTS host_beefs (
        id TEXT PRIMARY KEY,
        host_a TEXT NOT NULL,
        host_b TEXT NOT NULL,
        title TEXT NOT NULL,
        premise TEXT NOT NULL,
        host_a_stance TEXT NOT NULL,
        host_b_stance TEXT NOT NULL,
        heat_level TEXT NOT NULL DEFAULT 'pg13',
        rounds_count INTEGER NOT NULL DEFAULT 0,
        last_updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS beef_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        beef_id TEXT NOT NULL,
        round_num INTEGER NOT NULL,
        segment_id TEXT NOT NULL,
        aired_at TEXT NOT NULL,
        speaker TEXT NOT NULL,
        jab TEXT NOT NULL,
        UNIQUE(beef_id, segment_id, speaker)
      );

      CREATE INDEX IF NOT EXISTS idx_beef_events_beef ON beef_events(beef_id, round_num DESC, id DESC);
    `);
    try {
      this.db.exec(`ALTER TABLE host_beefs ADD COLUMN heat_level TEXT NOT NULL DEFAULT 'pg13'`);
    } catch {}
  }

  private seedHostBeefs(): void {
    const nowIso = new Date().toISOString();
    const insBeef = this.db.prepare(`
      INSERT OR IGNORE INTO host_beefs
        (id, host_a, host_b, title, premise, host_a_stance, host_b_stance, heat_level, rounds_count, last_updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const syncHeat = this.db.prepare(`
      UPDATE host_beefs SET heat_level = ? WHERE id = ? AND heat_level != ?
    `);
    const insEvt = this.db.prepare(`
      INSERT OR IGNORE INTO beef_events (beef_id, round_num, segment_id, aired_at, speaker, jab)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const b of SEED_HOST_BEEFS) {
      insBeef.run(b.id, b.hostA, b.hostB, b.title, b.premise, b.hostAStance, b.hostBStance, b.heatLevel, 1, nowIso);
      syncHeat.run(b.heatLevel, b.id, b.heatLevel);
      for (const ev of b.starterEvents) {
        insEvt.run(b.id, 1, `seed-${b.id}`, nowIso, ev.speaker, ev.jab);
      }
    }
  }

  ingestSegment(input: RgmsSegmentInput): { inserted: boolean; beefUpdated: string | null } {
    const id = String(input.id || '').trim();
    if (!id) return { inserted: false, beefUpdated: null };
    const type = String(input.type || 'talk').toLowerCase();
    if (SKIP_SEGMENT_TYPES.has(type) || /^buffer-song-/.test(id) || /-bumper-/.test(id)) {
      return { inserted: false, beefUpdated: null };
    }

    const lines: RgmsLine[] = Array.isArray(input.lines)
      ? input.lines
          .filter((l) => l && typeof l.text === 'string' && l.text.trim())
          .map((l) => ({
            ...(l.speaker ? { speaker: String(l.speaker) } : {}),
            name: String(l.name || l.speaker || 'Host').trim(),
            text: scrubPublicText(l.text),
            ...(typeof l.startSec === 'number' ? { startSec: l.startSec } : {}),
            ...(typeof l.endSec === 'number' ? { endSec: l.endSec } : {}),
          }))
      : [];

    const hostsSet = new Set<string>();
    for (const h of input.hosts || []) {
      const clean = String(h || '').trim();
      if (clean) hostsSet.add(clean);
    }
    for (const l of lines) {
      if (l.name) hostsSet.add(l.name);
    }
    const hosts = Array.from(hostsSet);
    const hostsText = hosts.join(', ');

    const transcript = scrubPublicText(
      input.transcript || lines.map((l) => `${l.name}: ${l.text}`).join('\n'),
    ).slice(0, 14_000);
    if (transcript.length < 25 && !input.title) return { inserted: false, beefUpdated: null };

    const title = scrubPublicText(input.title || id).slice(0, 220);
    const subtitle = scrubPublicText(input.subtitle || '').slice(0, 260);
    const sourceUrl = String(input.sourceUrl || '').trim().slice(0, 400);
    const sourceLabel = scrubPublicText(input.sourceLabel || '').slice(0, 140);
    const airedAt = input.airedAt || new Date().toISOString();
    const durationSec = Number.isFinite(Number(input.durationSec)) ? Number(input.durationSec) : 0;

    const summary = scrubPublicText(
      input.summary ||
        (lines.length >= 2
          ? `${lines[0]!.name}: ${lines[0]!.text.slice(0, 140)} | ${lines[1]!.name}: ${lines[1]!.text.slice(0, 140)}`
          : transcript.slice(0, 260)),
    ).slice(0, 420);

    const existed = Boolean(this.db.query('SELECT 1 FROM segments WHERE id = ?').get(id));
    const vecBlob = encodeVec(input.embedding);

    this.db.transaction(() => {
      this.db
        .prepare(`
          INSERT INTO segments
            (id, type, title, subtitle, source_url, source_label, aired_at, duration_sec, hosts_json, hosts_text, summary, transcript, lines_json, embedding)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            subtitle = excluded.subtitle,
            source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE segments.source_url END,
            aired_at = CASE WHEN excluded.aired_at > segments.aired_at THEN excluded.aired_at ELSE segments.aired_at END,
            summary = excluded.summary,
            transcript = CASE WHEN length(excluded.transcript) > length(segments.transcript) THEN excluded.transcript ELSE segments.transcript END,
            lines_json = CASE WHEN length(excluded.lines_json) > length(segments.lines_json) THEN excluded.lines_json ELSE segments.lines_json END,
            embedding = COALESCE(excluded.embedding, segments.embedding)
        `)
        .run(
          id,
          type,
          title,
          subtitle,
          sourceUrl,
          sourceLabel,
          airedAt,
          durationSec,
          JSON.stringify(hosts),
          hostsText,
          summary,
          transcript,
          JSON.stringify(lines),
          vecBlob,
        );

      this.db.prepare('DELETE FROM segments_fts WHERE id = ?').run(id);
      this.db
        .prepare(
          'INSERT INTO segments_fts (id, title, subtitle, hosts_text, source_url, summary, transcript) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, title, subtitle, hostsText, sourceUrl, summary, transcript);
    })();

    const beefUpdated = !existed ? this.maybeRecordBeefFromSegment(id, airedAt, hosts, lines) : null;
    return { inserted: !existed, beefUpdated };
  }

  private maybeRecordBeefFromSegment(
    segmentId: string,
    airedAt: string,
    hosts: string[],
    lines: RgmsLine[],
  ): string | null {
    if (lines.length < 4) return null;
    const hostLow = new Set(hosts.map((h) => h.toLowerCase()));
    const beefs = this.listBeefs();
    const JAB_SIGNAL_RE =
      /\b(vram|cosplay|blur|waybar|tmux|9600|baud|airport|ticket|midnight|deploy|padlock|fax|checklist|cassette|paper|binder|sla|payroll|weekend|science project|outage|boring|ugly|cowboy|petty|feud|beef|truce|score|remember when you)\b/i;

    for (const b of beefs) {
      const aLow = b.hostA.toLowerCase();
      const bLow = b.hostB.toLowerCase();
      if (!hostLow.has(aLow) || !hostLow.has(bLow)) continue;

      // Find the sharpest jab line from either rival addressing or teasing the other
      const rivalLines = lines.filter((l) => {
        const who = l.name.toLowerCase();
        if (who !== aLow && who !== bLow) return false;
        const other = who === aLow ? bLow : aLow;
        return l.text.toLowerCase().includes(other) || JAB_SIGNAL_RE.test(l.text);
      });
      if (rivalLines.length === 0) continue;

      // Pick the punchiest line (prefers explicit jab keywords + concise zinger length)
      rivalLines.sort((x, y) => {
        const sx = (JAB_SIGNAL_RE.test(x.text) ? 5 : 0) + (x.text.length >= 40 && x.text.length <= 200 ? 2 : 0);
        const sy = (JAB_SIGNAL_RE.test(y.text) ? 5 : 0) + (y.text.length >= 40 && y.text.length <= 200 ? 2 : 0);
        return sy - sx;
      });
      const best = rivalLines[0]!;
      this.recordBeefRound(b.id, segmentId, best.name, best.text.slice(0, 220), airedAt);
      return b.id;
    }
    return null;
  }

  recordBeefRound(beefId: string, segmentId: string, speaker: string, jab: string, airedAt = new Date().toISOString()): boolean {
    const row = this.db.query('SELECT rounds_count FROM host_beefs WHERE id = ?').get(beefId) as { rounds_count: number } | null;
    if (!row) return false;
    const nextRound = row.rounds_count + 1;
    const res = this.db
      .prepare('INSERT OR IGNORE INTO beef_events (beef_id, round_num, segment_id, aired_at, speaker, jab) VALUES (?, ?, ?, ?, ?, ?)')
      .run(beefId, nextRound, segmentId, airedAt, scrubPublicText(speaker), scrubPublicText(jab).slice(0, 260));
    if (res.changes > 0) {
      this.db
        .prepare('UPDATE host_beefs SET rounds_count = ?, last_updated_at = ? WHERE id = ?')
        .run(nextRound, airedAt, beefId);
      return true;
    }
    return false;
  }

  recordFredComment(input: RgmsFredCommentInput): RgmsFredCommentRecord | null {
    const clean = scrubPublicText(input.comment).slice(0, 500);
    if (clean.length < 2) return null;
    const id = input.id || `fc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const at = input.at || new Date().toISOString();
    const urls = (input.urls || []).map((u) => String(u).trim()).filter(Boolean).slice(0, 6);
    const hosts = (input.hosts || []).map((h) => String(h).trim()).filter(Boolean).slice(0, 4);
    const replySummary = input.replySummary ? scrubPublicText(input.replySummary).slice(0, 300) : null;
    const vecBlob = encodeVec(input.embedding);

    this.db
      .prepare(`
        INSERT OR REPLACE INTO fred_comments
          (id, at, source, comment, segment_id, segment_title, urls_json, hosts_json, reply_summary, embedding)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        at,
        String(input.source || 'studio-line'),
        clean,
        input.segmentId || null,
        input.segmentTitle ? scrubPublicText(input.segmentTitle).slice(0, 200) : null,
        JSON.stringify(urls),
        JSON.stringify(hosts),
        replySummary,
        vecBlob,
      );

    return {
      id,
      at,
      source: String(input.source || 'studio-line'),
      comment: clean,
      segmentId: input.segmentId || null,
      segmentTitle: input.segmentTitle || null,
      urls,
      hosts,
      replySummary,
    };
  }

  setSegmentEmbedding(id: string, vec: number[]): void {
    const blob = encodeVec(vec);
    if (!blob) return;
    this.db.prepare('UPDATE segments SET embedding = ? WHERE id = ?').run(blob, id);
  }

  listUnembeddedSegmentIds(limit = 10): Array<{ id: string; text: string }> {
    const rows = this.db
      .query('SELECT id, title, hosts_text, summary FROM segments WHERE embedding IS NULL ORDER BY aired_at DESC LIMIT ?')
      .all(limit) as Array<{ id: string; title: string; hosts_text: string; summary: string }>;
    return rows.map((r) => ({
      id: r.id,
      text: `${r.title} (${r.hosts_text}): ${r.summary}`.slice(0, 800),
    }));
  }

  private rowToSegment(row: Record<string, unknown>): RgmsSegmentRecord {
    let hosts: string[] = [];
    let lines: RgmsLine[] = [];
    try {
      hosts = JSON.parse(String(row.hosts_json || '[]')) as string[];
    } catch {}
    try {
      lines = JSON.parse(String(row.lines_json || '[]')) as RgmsLine[];
    } catch {}
    return {
      id: String(row.id),
      type: String(row.type),
      title: String(row.title),
      subtitle: String(row.subtitle || ''),
      sourceUrl: String(row.source_url || ''),
      sourceLabel: String(row.source_label || ''),
      airedAt: String(row.aired_at),
      durationSec: Number(row.duration_sec || 0),
      hosts,
      summary: String(row.summary || ''),
      transcript: String(row.transcript || ''),
      lines,
    };
  }

  getSegmentById(rawId: string): RgmsSegmentRecord | null {
    const clean = String(rawId || '').trim();
    if (!clean) return null;
    // Support both raw segment ID and clip-<segmentId> lookup seamlessly
    const stripped = clean.replace(/^clip-/, '');
    const row = this.db
      .query('SELECT * FROM segments WHERE id = ? OR id = ? LIMIT 1')
      .get(clean, stripped) as Record<string, unknown> | null;
    return row ? this.rowToSegment(row) : null;
  }

  listRecentSegments(opts: { limit?: number; host?: string; q?: string; days?: number } = {}): RgmsSegmentRecord[] {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 30));
    if (opts.q && opts.q.trim()) {
      const res = this.recall({ query: opts.q, host: opts.host, limit });
      return res.segments.map((s) => s.segment);
    }
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.host && opts.host.trim()) {
      where.push('lower(hosts_text) LIKE ?');
      params.push(`%${opts.host.trim().toLowerCase()}%`);
    }
    if (opts.days && opts.days > 0) {
      const cutoff = new Date(Date.now() - opts.days * 86_400_000).toISOString();
      where.push('aired_at >= ?');
      params.push(cutoff);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .query(`SELECT * FROM segments ${clause} ORDER BY aired_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToSegment(r));
  }

  listBeefs(): RgmsHostBeef[] {
    const rows = this.db.query('SELECT * FROM host_beefs ORDER BY rounds_count DESC, id ASC').all() as Array<
      Record<string, unknown>
    >;
    const getEvts = this.db.prepare(
      'SELECT id, beef_id, round_num, segment_id, aired_at, speaker, jab FROM beef_events WHERE beef_id = ? ORDER BY round_num DESC, id DESC LIMIT 4',
    );
    return rows.map((r) => {
      const evs = (getEvts.all(String(r.id)) as Array<Record<string, unknown>>).map((e) => ({
        id: Number(e.id),
        beefId: String(e.beef_id),
        roundNum: Number(e.round_num),
        segmentId: String(e.segment_id),
        airedAt: String(e.aired_at),
        speaker: String(e.speaker),
        jab: String(e.jab),
      }));
      return {
        id: String(r.id),
        hostA: String(r.host_a),
        hostB: String(r.host_b),
        title: String(r.title),
        premise: String(r.premise),
        hostAStance: String(r.host_a_stance),
        hostBStance: String(r.host_b_stance),
        heatLevel: String(r.heat_level || 'pg13') === 'rated-r' ? ('rated-r' as const) : ('pg13' as const),
        roundsCount: Number(r.rounds_count || 0),
        lastUpdatedAt: String(r.last_updated_at),
        recentEvents: evs.reverse(),
      };
    });
  }

  /**
   * Build the live Studio Rivalry / Host Beef prompt block for whichever hosts
   * are stepping up to the mic right now.
   *  - Head-to-head (BOTH rivals in booth): give them the full rivalry context + last jabs.
   *    For `rated-r` rivalries (like Devon vs. Vera), take the gloves off: raw late-night
   *    radio anger, cursing allowed, vicious funny studio warfare!
   *  - Solo rival in booth: give a light optional 1-liner opportunity.
   */
  buildBeefPromptForHosts(hostNames: string[]): string {
    const low = new Set(hostNames.map((h) => h.trim().toLowerCase()));
    const beefs = this.listBeefs();

    // 1. Direct head-to-head rivalry in the booth! (Prefer rated-r beef if multiple match)
    const direct = beefs
      .filter((b) => low.has(b.hostA.toLowerCase()) && low.has(b.hostB.toLowerCase()))
      .sort((a, b) => (b.heatLevel === 'rated-r' ? 1 : 0) - (a.heatLevel === 'rated-r' ? 1 : 0))[0];
    if (direct) {
      const lastJabs = direct.recentEvents
        .slice(-3)
        .map((e) => `  - Round ${e.roundNum} (${e.speaker}): ${e.jab}`)
        .join('\n');
      if (direct.heatLevel === 'rated-r') {
        return [
          `LIVE RATED-R STUDIO BLOOD FEUD (GLOVES OFF — HIGH HEAT, REAL ANGER, NATURAL CURSING ALLOWED!):`,
          `- FEUD: ${direct.hostA} vs. ${direct.hostB} — "${direct.title}" (Round ${direct.roundsCount + 1}!)`,
          `- WHAT STARTED IT: ${direct.premise}`,
          `- ${direct.hostA.toUpperCase()}'S SIDE: ${direct.hostAStance}`,
          `- ${direct.hostB.toUpperCase()}'S SIDE: ${direct.hostBStance}`,
          lastJabs ? `- RECEIPTS FROM EARLIER ROUNDS (THROW THESE RIGHT BACK IN EACH OTHER'S FACES!):\n${lastJabs}` : '',
          `- DIRECTION (RATED-R LATE-NIGHT FM RADIO ENERGY): Do NOT play nice or soften the blow! ${direct.hostA} and ${direct.hostB} are legitimately pissed at each other in the studio right now. Interrupt each other, snap back hard, raise the emotional temperature, and use natural, punchy Rated-R profanity (damn, hell, bullshit, shit, ass, pissed, fucking, goddamn) where a genuinely heated human coworker would cuss on uncensored internet radio! Make it fiery, razor-sharp, petty, hilarious, and totally real for listeners (zero slurs or hate speech — pure personal studio/tech/ego warfare!).`,
        ]
          .filter(Boolean)
          .join('\n');
      }
      return [
        `ONGOING STUDIO RIVALRY / HOST BEEF (PLAY THIS UP NATURALLY — FUNNY, SPICY PG-13, REAL CHEMISTRY, NEVER MEAN-SPIRITED!):`,
        `- FEUD: ${direct.hostA} vs. ${direct.hostB} — "${direct.title}" (Round ${direct.roundsCount + 1}!)`,
        `- WHAT STARTED IT: ${direct.premise}`,
        `- ${direct.hostA.toUpperCase()}'S SIDE: ${direct.hostAStance}`,
        `- ${direct.hostB.toUpperCase()}'S SIDE: ${direct.hostBStance}`,
        lastJabs ? `- RECENT JABS FROM EARLIER SHOWS (CALLBACK TO THESE!):\n${lastJabs}` : '',
        `- DIRECTION: Stay focused on today's main topic, BUT weave in 1 or 2 genuinely hilarious, sharp competitive jabs between ${direct.hostA} and ${direct.hostB} that build on their running studio beef so regular listeners laugh out loud and follow the rivalry! Keep it PG-13, sharp, and affectionate coworker energy (like great sports-talk radio hosts).`,
      ]
        .filter(Boolean)
        .join('\n');
    }

    // 2. One rival in the booth with someone else — light optional aside
    const partial = beefs.find((b) => low.has(b.hostA.toLowerCase()) || low.has(b.hostB.toLowerCase()));
    if (partial) {
      const inBooth = low.has(partial.hostA.toLowerCase()) ? partial.hostA : partial.hostB;
      const absent = inBooth === partial.hostA ? partial.hostB : partial.hostA;
      const lastJab = partial.recentEvents[partial.recentEvents.length - 1];
      return [
        `OPTIONAL STUDIO BEEF SIDE-EYE (LIGHT 1-LINER ONLY IF IT FITS NATURALLY):`,
        `- ${inBooth} has an ongoing playful studio rivalry with ${absent} ("${partial.title}").${lastJab ? ` Last round, ${lastJab.speaker} said: ${lastJab.jab}` : ''}`,
        `- If the topic touches design, deploys, uptime, or indie tools, ${inBooth} may drop ONE dry, funny side-eye jab about ${absent} not being in the booth to defend themselves.`,
      ].join('\n');
    }

    return '';
  }

  recall(opts: {
    query: string;
    host?: string;
    limit?: number;
    queryVec?: number[];
  }): RgmsRecallResult {
    const query = String(opts.query || '').trim();
    const limit = Math.max(1, Math.min(12, opts.limit ?? 5));
    const hostFilter = opts.host ? opts.host.trim().toLowerCase() : '';
    const scoredMap = new Map<string, { seg: RgmsSegmentRecord; ftsScore: number; vecScore: number }>();

    // 1. SQLite FTS5 BM25 keyword retrieval (fast across thousands of segments & weeks of history!)
    const ftsQuery = buildFtsQuery(query);
    if (ftsQuery) {
      try {
        const ftsRows = this.db
          .query(`
            SELECT s.*, bm25(segments_fts, 4.0, 2.0, 2.5, 2.0, 2.5, 1.0) AS rank
            FROM segments_fts
            JOIN segments s ON s.id = segments_fts.id
            WHERE segments_fts MATCH ?
            ORDER BY rank ASC
            LIMIT 40
          `)
          .all(ftsQuery) as Array<Record<string, unknown>>;

        for (const row of ftsRows) {
          const seg = this.rowToSegment(row);
          if (hostFilter && !seg.hosts.some((h) => h.toLowerCase().includes(hostFilter))) continue;
          // bm25() returns negative scores where more-negative is stronger match
          const rank = Math.abs(Number(row.rank || 0));
          const norm = Math.min(1, rank / (rank + 5));
          scoredMap.set(seg.id, { seg, ftsScore: norm, vecScore: 0 });
        }
      } catch {}
    }

    // 2. Semantic cosine similarity over stored nomic-embed-text vectors (recent 400 embedded segments)
    if (opts.queryVec && opts.queryVec.length > 0) {
      const vecRows = this.db
        .query('SELECT * FROM segments WHERE embedding IS NOT NULL ORDER BY aired_at DESC LIMIT 400')
        .all() as Array<Record<string, unknown>>;
      for (const row of vecRows) {
        const vec = decodeVec(row.embedding as Uint8Array | null);
        if (!vec || vec.length !== opts.queryVec.length) continue;
        const sim = cosineSim(opts.queryVec, vec);
        if (sim < 0.35) continue;
        const seg = this.rowToSegment(row);
        if (hostFilter && !seg.hosts.some((h) => h.toLowerCase().includes(hostFilter))) continue;
        const prev = scoredMap.get(seg.id);
        if (prev) {
          prev.vecScore = sim;
        } else {
          scoredMap.set(seg.id, { seg, ftsScore: 0, vecScore: sim });
        }
      }
    }

    const segments: RgmsRecallHit[] = Array.from(scoredMap.values())
      .map(({ seg, ftsScore, vecScore }) => {
        const score = vecScore > 0 && ftsScore > 0 ? vecScore * 0.58 + ftsScore * 0.42 : Math.max(vecScore, ftsScore);
        return {
          segment: seg,
          score: Number(score.toFixed(4)),
          snippet: extractMatchingSnippet(seg, query),
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    // 3. Matching + recent verified Fred comments
    const fcRows = this.db
      .query('SELECT * FROM fred_comments ORDER BY at DESC LIMIT 80')
      .all() as Array<Record<string, unknown>>;
    const qTokens = (query.toLowerCase().match(/[a-z0-9]{3,}/g) || []).slice(0, 8);
    const fredComments: RgmsFredCommentRecord[] = fcRows
      .map((r) => {
        let urls: string[] = [];
        let hosts: string[] = [];
        try { urls = JSON.parse(String(r.urls_json || '[]')) as string[]; } catch {}
        try { hosts = JSON.parse(String(r.hosts_json || '[]')) as string[]; } catch {}
        const rec: RgmsFredCommentRecord = {
          id: String(r.id),
          at: String(r.at),
          source: String(r.source),
          comment: String(r.comment),
          segmentId: r.segment_id ? String(r.segment_id) : null,
          segmentTitle: r.segment_title ? String(r.segment_title) : null,
          urls,
          hosts,
          replySummary: r.reply_summary ? String(r.reply_summary) : null,
        };
        const hay = `${rec.comment} ${rec.segmentTitle || ''} ${rec.urls.join(' ')} ${rec.replySummary || ''}`.toLowerCase();
        const hits = qTokens.reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0);
        return { rec, hits };
      })
      .filter((x, idx) => idx < 2 || x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 4)
      .map((x) => x.rec);

    // 4. Matching Host Beefs (if query mentions beef/feud/rivalry or any feuding host name)
    const qLow = query.toLowerCase();
    const mentionsBeef = /\b(beef|feud|rival|rivalry|fight|drama|arguing|argue|beefing|clapping back|score)\b/i.test(qLow);
    const allBeefs = this.listBeefs();
    const beefs = allBeefs.filter(
      (b) =>
        mentionsBeef ||
        qLow.includes(b.hostA.toLowerCase()) ||
        qLow.includes(b.hostB.toLowerCase()),
    );

    return { query, segments, fredComments, beefs };
  }

  async backfillFromStateDir(stateDir: string): Promise<{
    transcriptSegments: number;
    clipSegments: number;
    airingSegments: number;
    fredComments: number;
  }> {
    let transcriptSegments = 0;
    let clipSegments = 0;
    let airingSegments = 0;
    let fredComments = 0;

    // 1. Daily transcript JSONL archives (/var/lib/nixfm/transcripts/YYYY-MM-DD.jsonl)
    try {
      const tDir = join(stateDir, 'transcripts');
      const files = (await readdir(tDir)).filter((f) => f.endsWith('.jsonl')).sort();
      for (const f of files) {
        const raw = await readFile(join(tDir, f), 'utf8').catch(() => '');
        for (const line of raw.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const obj = JSON.parse(trimmed) as any;
            const hosts = Array.isArray(obj.hosts)
              ? obj.hosts.map((h: any) => (typeof h === 'string' ? h : h?.name)).filter(Boolean)
              : [];
            const res = this.ingestSegment({
              id: obj.id,
              type: obj.type || 'talk',
              title: obj.title || obj.id,
              subtitle: obj.subtitle || '',
              sourceUrl: obj.sourceUrl || '',
              sourceLabel: obj.sourceLabel || '',
              airedAt: obj.airedAtIso || obj.createdAt || new Date().toISOString(),
              durationSec: Number(obj.durationSec || 0),
              hosts,
              lines: Array.isArray(obj.lines) ? obj.lines : [],
            });
            if (res.inserted) transcriptSegments += 1;
          } catch {}
        }
      }
    } catch {}

    // 2. Saved Broadcast Library clips (/var/lib/nixfm/clips/*.json)
    try {
      const cDir = join(stateDir, 'clips');
      const files = (await readdir(cDir)).filter((f) => f.endsWith('.json') && f.startsWith('clip-'));
      for (const f of files) {
        try {
          const obj = JSON.parse(await readFile(join(cDir, f), 'utf8')) as any;
          const segId = String(obj.segmentId || obj.clipId || f.replace(/\.json$/, '')).replace(/^clip-/, '');
          const hosts = Array.isArray(obj.hosts)
            ? obj.hosts.map((h: any) => (typeof h === 'string' ? h : h?.name)).filter(Boolean)
            : [];
          const res = this.ingestSegment({
            id: segId,
            type: obj.type || 'talk',
            title: obj.title || segId,
            subtitle: obj.subtitle || '',
            sourceUrl: obj.sourceUrl || '',
            sourceLabel: obj.sourceLabel || '',
            airedAt: obj.createdAt || new Date().toISOString(),
            durationSec: Number(obj.durationSec || 0),
            hosts,
            lines: Array.isArray(obj.lines) ? obj.lines : [],
          });
          if (res.inserted) clipSegments += 1;
        } catch {}
      }
    } catch {}

    // 3. Currently/recently airing folder (/var/lib/nixfm/airing/*.json)
    try {
      const aDir = join(stateDir, 'airing');
      const files = (await readdir(aDir)).filter((f) => f.endsWith('.json'));
      for (const f of files) {
        try {
          const obj = JSON.parse(await readFile(join(aDir, f), 'utf8')) as any;
          const hosts = Array.isArray(obj.hosts)
            ? obj.hosts.map((h: any) => (typeof h === 'string' ? h : h?.name)).filter(Boolean)
            : [];
          const res = this.ingestSegment({
            id: obj.id || f.replace(/\.json$/, ''),
            type: obj.type || 'talk',
            title: obj.title || f,
            subtitle: obj.subtitle || '',
            sourceUrl: obj.sourceUrl || '',
            sourceLabel: obj.sourceLabel || '',
            airedAt: obj.createdAt || new Date().toISOString(),
            durationSec: Number(obj.durationSec || 0),
            hosts,
            lines: Array.isArray(obj.lines) ? obj.lines : [],
          });
          if (res.inserted) airingSegments += 1;
        } catch {}
      }
    } catch {}

    // 4. Verified Fred long-term comments (/var/lib/nixfm/fred-memory.jsonl)
    try {
      const fmRaw = await readFile(join(stateDir, 'fred-memory.jsonl'), 'utf8');
      for (const line of fmRaw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as any;
          if (obj && obj.comment) {
            const exists = this.db.query('SELECT 1 FROM fred_comments WHERE id = ?').get(obj.id);
            if (!exists) {
              this.recordFredComment({
                id: obj.id,
                at: obj.at,
                source: obj.source || 'studio-line',
                comment: obj.comment,
                urls: obj.urls || [],
                hosts: obj.hosts || [],
                replySummary: obj.replySummary,
              });
              fredComments += 1;
            }
          }
        } catch {}
      }
    } catch {}

    return { transcriptSegments, clipSegments, airingSegments, fredComments };
  }

  getStats(): {
    segments: number;
    embeddedSegments: number;
    fredComments: number;
    beefs: Array<{ id: string; pair: string; title: string; rounds: number }>;
    earliestAiredAt: string | null;
    latestAiredAt: string | null;
  } {
    const segCount = (this.db.query('SELECT COUNT(*) as c FROM segments').get() as { c: number }).c;
    const embCount = (this.db.query('SELECT COUNT(*) as c FROM segments WHERE embedding IS NOT NULL').get() as { c: number }).c;
    const fcCount = (this.db.query('SELECT COUNT(*) as c FROM fred_comments').get() as { c: number }).c;
    const bounds = this.db
      .query('SELECT MIN(aired_at) as minAt, MAX(aired_at) as maxAt FROM segments')
      .get() as { minAt: string | null; maxAt: string | null };
    const beefs = this.listBeefs().map((b) => ({
      id: b.id,
      pair: `${b.hostA} vs ${b.hostB}`,
      title: b.title,
      rounds: b.roundsCount,
    }));
    return {
      segments: segCount,
      embeddedSegments: embCount,
      fredComments: fcCount,
      beefs,
      earliestAiredAt: bounds.minAt || null,
      latestAiredAt: bounds.maxAt || null,
    };
  }
}
