// Every-8th-Segment Deep Technical "Under the Hood of NIX/FM" Builder.
// Written specifically for hardcore systems, audio DSP, Linux, and AI engineers:
//   - Hard-Rule Technical Spec Chapters (6 rotating layers of the REAL verified NIX/FM stack;
//     zero fake hype, zero hallucinated architecture, zero private IPs/secrets/credentials).
//   - Dynamic Tone Wrapper: reads the LAST 5 AIRED TALK STORIES from transcripts/YYYY-MM-DD.jsonl
//     so the hosts weave a brand-new custom wrapper story matching the exact energy and themes
//     of what just aired on the station!

import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TopicBrief } from './sources.ts';

export interface DeepDiveSpecChapter {
  id: string;
  chapterNumber: number;
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  hardSpecs: string[];
  engineeringHook: string;
}

export const STATION_TECH_SPECS: DeepDiveSpecChapter[] = [
  {
    id: 'broadcast-state-machine',
    chapterNumber: 1,
    title: 'Inside NIX/FM (Layer 1): The Zero-Drop Liquidsoap & Icecast2 Broadcast State Machine',
    subtitle: 'Deep Technical Architecture · 4-Tier Fallback Graph, Priority Preemption & Zero-Drop Deploys',
    sourceUrl: 'https://github.com/nixfred/NixFM',
    sourceLabel: 'github.com/nixfred/NixFM',
    engineeringHook:
      'Explain how NIX/FM runs 24/7 continuous stereo MP3 radio with zero mid-sentence cutoffs and zero stream drops even during live code deploys.',
    hardSpecs: [
      'Audio transport: Liquidsoap continuously encodes 192 kbps, 44.1 kHz stereo MP3 into an Icecast2 mount at /stream.mp3, wrapped in mksafe() so the encoder never stalls.',
      '4-tier fallback graph: [shows, buffer_music, fallback_bumpers, blank(2.0)]. Inside shows, fallback(track_sensitive=true, [priority_queue, normal_queue]) guarantees a host or listener Q&A is NEVER cut off mid-sentence.',
      'Preemption mechanics: priority_queue and normal_queue both use request.dynamic.list with prefetch=1 and retry_delay=1.5s polling internal HTTP endpoints (/internal/next-priority and /internal/next). When a priority listener Q&A or breaking X segment lands, priority_queue preempts cleanly at the exact clip boundary of the current track.',
      'Dead-air buffer crossfade: the outer radio fallback uses track_sensitive=false with transition_length=2.2s and a custom fade_into_show function (fade.final 2.0s on the outgoing full Omarchy song + fade.initial 0.25s on the incoming talk via add(normalize=false)). If the talk queue ever empties, full songs cover seamlessly and fade straight back into talk the instant a new render finishes without waiting for the song to end.',
      'Lock-free metadata sync: Liquidsoap attaches an on_track hook (notify_on_air) that spawns a non-blocking thread.run HTTP POST to /internal/on-air carrying the segment nixfm_id metadata tag. All queue and state files use atomic write-then-rename (.tmp -> rename) so concurrent readers never parse half-written JSON or truncated MP3s.',
      'Zero-drop deployments: producer, web server, TTS engine, Liquidsoap streamer, Icecast2, and watchdog run as separate systemd units, so restarting the producer, web UI, or TTS worker during a live deploy never drops a single connected listener from Icecast2.',
    ],
  },
  {
    id: 'neural-tts-pronunciation',
    chapterNumber: 2,
    title: 'Inside NIX/FM (Layer 2): Sentence-Chunked Neural TTS, Prosody Control & Pronunciation Compiler',
    subtitle: 'Deep Technical Architecture · Kyutai PocketTTS, Kokoro-82M ONNX & 730-Term Lexicon',
    sourceUrl: 'https://github.com/nixfred/NixFM',
    sourceLabel: 'github.com/nixfred/NixFM',
    engineeringHook:
      'Break down how NIX/FM makes local CPU neural TTS sound like real studio anchors without autoregressive drift, mispronounced tech acronyms, or click artifacts.',
    hardSpecs: [
      'Dedicated Python 3.13 local TTS HTTP microservice (ThreadingHTTPServer with a thread-safe inference lock) serving 24 kHz PCM WAV over /speak.',
      'Voice cast architecture: pre-warms 21 Kyutai PocketTTS human English voice prompt states into RAM at boot (~8.9s cold load, zero per-turn voice-loading overhead), with automatic Kokoro-82M ONNX fallback AND Kokoro am_eric pinned exclusively as Special Guest Larry.',
      'Sentence-level chunking for autoregressive stability: any turn over 135 characters is split on sentence boundaries (. ! ?, merging tiny fragments under 30 chars) so PocketTTS never loses prosody energy or slurs late in long turns, stitched with a 92 ms studio breath pause.',
      'Adaptive per-sentence sampling temperature: sentences containing URLs, semantic versions, numbers, or dense tech acronyms clamp down to temp=0.60 for crisp articulation, while questions and punchlines bump up to temp=0.76 for livelier human inflection.',
      'Per-turn NumPy DSP polish before WAV serialization: DC-offset removal, -44 dBFS silence edge trim preserving 35 ms lead-in and 55 ms tail plosives, smooth per-turn RMS leveling targeting -18.5 dBFS (gain clamped 0.55x to 1.65x), 0.92 soft ceiling, and 10 ms / 15 ms cosine micro-fades so stitched speaker turns never click.',
      'Multi-pass pronunciation compiler (pronunciation.ts): strips Markdown [label](url) links and curly Unicode quotes, compacts long hyphenated news URL slugs down to clean root domains, normalizes stray ALL-CAPS words while preserving known acronyms, runs a 730+ entry longest-term-first regex lexicon (tech-pronunciation.json, including soft-CH Oh-mar-chee), and eliminates the "live" adjective homograph deterministically.',
    ],
  },
  {
    id: 'broadcast-dsp-sfx-engine',
    chapterNumber: 3,
    title: 'Inside NIX/FM (Layer 3): Broadcast DSP Mastering, Stereo Soundstage & 112-SFX Procedural Synth',
    subtitle: 'Deep Technical Architecture · FFmpeg lavfi Math Synthesis, Stereo Panning & EBU R128',
    sourceUrl: 'https://github.com/nixfred/NixFM',
    sourceLabel: 'github.com/nixfred/NixFM',
    engineeringHook:
      'Dive into the pure-math FFmpeg DSP pipeline: zero third-party SFX files, 8 acoustic families, studio console stereo panning, and broadcast EBU R128 loudness mastering.',
    hardSpecs: [
      'Procedural 112-SFX library (sfx-library.ts): zero external WAV assets or licensing issues — every single sound effect is synthesized mathematically via FFmpeg lavfi aevalsrc expressions and anoisesrc (white/pink/brown noise) with resonant filters, peak-limited with alimiter=limit=0.33, and disk-cached once as 24 kHz WAV (<1 ms reuse).',
      '8-family acoustic diversity engine: all 112 SFX are tagged into 8 distinct acoustic families (keys_music Rhodes/brass/pluck, percussion marimba/rimshot/wood-knock, foley_mech typewriter/teletype/shutter, chime_bell, vinyl_tape, whoosh_brush, bass_impact, cyber_synth). Regular talks cap at 2 to 3 cues spaced at least 3 spoken turns apart with strict cross-family non-repetition.',
      'Stereo studio console soundstage: during stitching, Host 1 is gently panned left (55% L / 45% R), Host 2 gently right (45% L / 55% R), and announcer/SFX dead center (50% / 50%) at 24 kHz stereo so two hosts sit across a physical studio console instead of alternating dead-center mono.',
      'Cross-engine vocal booth matching: because Larry uses Kokoro am_eric while anchors use PocketTTS, Larry gets a per-turn booth EQ match (+1.4 dB @ 220 Hz warmth, -1.5 dB @ 5.2 kHz smoothing) so both TTS engines sound like they are speaking into matching Shure SM7B microphones in the same room.',
      'Conversational cadence timing: dynamically selects stereo inter-turn breath gaps — 0.06s snap gap for short reactions (<=52 chars), 0.10s for quick questions/exclamations, 0.15s for normal turns, and 0.09s around SFX cues.',
      'Master broadcast chain: 75 Hz high-pass rumble filter, +1.6 dB @ 180 Hz body, +1.3 dB @ 3.2 kHz vocal clarity, -1.8 dB @ 6.8 kHz de-ess, 2.4:1 studio compressor (-20 dB threshold, 12 ms attack, 160 ms release), and EBU R128 loudnorm targeting -16 LUFS, -1.5 dBTP true peak, LRA 11 into 44.1 kHz 192 kbps stereo MP3.',
    ],
  },
  {
    id: 'llm-showrunner-urlguard-decks',
    chapterNumber: 4,
    title: 'Inside NIX/FM (Layer 4): Local LLM Showrunner, Pre-Broadcast URL Gate & Exhaustive Decks',
    subtitle: 'Deep Technical Architecture · Bun 1.4.5, Local Ollama, Live HTTP URL Verification & Zero-Repeat Decks',
    sourceUrl: 'https://github.com/nixfred/NixFM',
    sourceLabel: 'github.com/nixfred/NixFM',
    engineeringHook:
      'Show engineers how NIX/FM stops local LLMs from hallucinating broken URLs, repeating apps, or drifting on facts across 24/7 autonomous production.',
    hardSpecs: [
      'Continuous lookahead producer in Bun 1.4.5 TypeScript: keeps 6 fully mastered talk segments pre-rendered in the queue at all times using local Ollama (qwen3-coder:30b primary with automatic gemma3:27b fallback) so LLM inference latency is completely hidden from listeners.',
      'Live Pre-Broadcast URL Verification Gate (urlguard.ts): extracts BOTH literal URLs and LLM-spelled spoken URLs ("foo dot nix fred dot com") from every generated turn, verifies every single URL live over HTTP HEAD/GET with a 4-second timeout and 30-minute 600-entry LRU cache, and even detects apex soft-404s by inspecting HTML <title> tags before replacing dead links PRIOR to TTS.',
      'Deterministic anti-drift & anti-cliche pipeline: scrubs dollar figures from scraped feeds, enforces Omarchy 4.6rc1 version truth, strips raw Markdown links, rotates shuffled Fisher-Yates synonym decks to eliminate repetitive LLM crutch adjectives, and enforces strict 1-to-1 leading track-number indexing across all 33 Official Omarchy Radio bumpers.',
      'Zero-repeat exhaustive catalog decks (exhaustive-decks.json + omarchy-deck.json): every catalog (55 Omarchy apps, 80+ nixfred.com sites, v8 B-Sides, GitHub repos, spotlights) deals strictly from persisted shuffled decks that NEVER refill until remaining hits 0, with cross-deck deduplication so an app listed in multiple registries never double-airs in the same pass.',
      'Restart-safe state persistence: pre-picked next-topic previews (for "Coming Up Next" bumper teases), voice cast rotation decks, bumper cursor, and Q&A history all persist atomically to disk so restarts never burn apps or reset rotation.',
      'Grounded local RAG index (rag-index.json): live listener questions are matched against indexed site/project documentation before script generation so hosts answer from verified repo/site facts instead of improvising.',
    ],
  },
  {
    id: 'web-cockpit-clip-engine-rss',
    chapterNumber: 5,
    title: 'Inside NIX/FM (Layer 5): Zero-Scroll Web Cockpit, Instant Bumper Clip Engine & Podcast RSS',
    subtitle: 'Deep Technical Architecture · Buffer-Compensated Transcripts, FFmpeg Clip Packaging & /feed.xml',
    sourceUrl: 'https://radio.nixfred.com/feed.xml',
    sourceLabel: 'radio.nixfred.com',
    engineeringHook:
      'Walk through the real-time browser architecture, how the player stays in sync with Icecast latency, and how pressing one Clip button packages full bumpered MP3s on demand.',
    hardSpecs: [
      'Single-screen zero-scroll cockpit (100dvh, overflow: hidden): served by a lightweight Bun HTTP server (nixfm-web) that dynamically injects live on-air OpenGraph and X/Twitter Card metadata straight into the root HTML response on every GET / request.',
      'Buffer-compensated live transcript sync: the browser polls /api/now-playing, subtracts a 4-second Icecast client audio buffer offset (heardSec = elapsedSec - 4), highlights the exact active spoken turn and speaking host mic card, and drives a live Canvas visualizer.',
      'Real-time spoken URL radar with specificity lock: scans spoken lines as heardSec advances to flash #sourceLink to URLs mentioned on air, protected by an isGenericHubUrl() guard so casual mentions of nixfred.com or github.com never overwrite a specific app or article URL like murder.nixfred.com.',
      'On-demand Clip Engine (clip-engine.ts): retains the last 20 aired MP3s in airing/. When a listener hits Clip, FFmpeg slices 8-second Official Omarchy Radio intro and outro bumpers (reusing adjacent aired bumpers when available), sandwiches the full segment with 0.25s breath gaps, masters to -16 LUFS / -1.5 dBTP, time-shifts every transcript cue by +8.25s, and caches up to 150 clips on disk.',
      'Distribution funnel built in: every generated /clip/:id page renders a synced clickable transcript, 1-click X intent share, MP3 download, and a pulsing ON AIR NOW banner polling /api/now-playing every 15s to pull clip viewers straight into the live stream.',
      'Automatic Podcast RSS 2.0 feed (/feed.xml): dynamically generates valid iTunes-tagged RSS XML with MP3 enclosures, exact byte lengths, and durations from the clip cache so listeners can subscribe in Apple Podcasts or Pocket Casts.',
    ],
  },
  {
    id: 'news-wire-hotline-ops',
    chapterNumber: 6,
    title: 'Inside NIX/FM (Layer 6): 70/30 Omarchy News Pipeline, Live X Scraping & Two-Way Studio Loop',
    subtitle: 'Deep Technical Architecture · X API v2 Budgeted Caching, Community GitHub Pulse & Interactive Polling',
    sourceUrl: 'https://radio.nixfred.com/',
    sourceLabel: 'radio.nixfred.com',
    engineeringHook:
      'Unpack how the station ingests live Omarchy X posts, GitHub PRs, and global tech news on a tight API budget while giving listeners real-time control over the rundown.',
    hardSpecs: [
      'Deterministic 50/50 show split with 70/30 News mix: half of all talk slots cover exhaustive Nix Universe decks and half are News. Inside News, a persisted 10-slot wheel guarantees exactly 70% Omarchy News and 30% General Tech News (The Register Atom, Phoronix RSS, Hacker News API with 7-day URL+title dedupe and live HTML paragraph extraction).',
      'Budget-capped X API v2 Omarchy scraper (omarchy-news.ts): queries recent English non-retweet posts mentioning Omarchy, scores by engagement (likes + 2x reposts + 2x replies + 3x quotes), filters spam, dedupes aired tweet IDs for 7 days, and enforces a 4-hour disk cache plus hard 6-fetch/day ceiling.',
      'Upstream & community GitHub radar: pulls live 4.x+ releases and merged PRs from basecamp/omarchy plus recently pushed community Omarchy plugins/tools across GitHub (60-minute cache, 48-hour dedupe) so real builders hear their shipped work shouted out by handle.',
      'Live studio Q&A hotline & auto X-link fetcher (/api/ask): listener questions enqueue into a priority folder that preempts normal shows on the next clip boundary; any submitted x.com status link is automatically hydrated via fxtwitter into verbatim author/post facts.',
      'Two-way listener pulse (/api/react & /api/vote): soft rate-limited reaction counters and 1-vote-per-IP next-topic polls persist to topic-poll.json; the producer consumes the winning category before generating the next talk, steers the harvester to that theme, and instructs hosts to shout out the listener poll winner on air.',
      'Autonomous self-healing ops: a dedicated watchdog service monitors stream health while isolated systemd restarts, 10% probabilistic cyberpunk takeovers (2-talk cooldown), every-8th Steel-Man Debates, top-of-hour Open-Meteo weather Station IDs, and Larry solo drop-ins keep programming fresh 24/7.',
    ],
  },
];

export interface RecentStorySummary {
  seq: number;
  title: string;
  subtitle: string;
  hosts: string;
  vibeSnippet: string;
}

interface DeepDiveState {
  talksSinceLast: number;
  cursor: number;
  history: Array<{ at: string; chapterId: string; wrapperHook: string }>;
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export class StationDeepDiveScheduler {
  private readonly statePath: string;
  readonly everyNTalks: number;
  private state: DeepDiveState;

  constructor(stateDir: string, everyN = Number(process.env.DEEPDIVE_EVERY_N_TALKS || '8')) {
    this.statePath = join(stateDir, 'deepdive-state.json');
    this.everyNTalks = Number.isFinite(everyN) && everyN >= 3 ? Math.floor(everyN) : 8;
    this.state = { talksSinceLast: 0, cursor: 0, history: [] };
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<DeepDiveState>;
      this.state = {
        talksSinceLast:
          typeof parsed.talksSinceLast === 'number' && Number.isFinite(parsed.talksSinceLast)
            ? Math.max(0, Math.floor(parsed.talksSinceLast))
            : 0,
        cursor:
          typeof parsed.cursor === 'number' && Number.isFinite(parsed.cursor)
            ? Math.max(0, Math.floor(parsed.cursor)) % STATION_TECH_SPECS.length
            : 0,
        history: Array.isArray(parsed.history) ? parsed.history.slice(-12) : [],
      };
    } catch {
      this.state = { talksSinceLast: 0, cursor: 0, history: [] };
    }
  }

  // Fires on every 8th talk segment (7 regular talks -> 8th is a Deep Technical "Inside NIX/FM" show!)
  isDue(): boolean {
    return this.state.talksSinceLast >= this.everyNTalks - 1;
  }

  remainingUntilNext(): number {
    return Math.max(0, this.everyNTalks - 1 - this.state.talksSinceLast);
  }

  nextChapter(): DeepDiveSpecChapter {
    return STATION_TECH_SPECS[this.state.cursor % STATION_TECH_SPECS.length]!;
  }

  recentWrapperHooks(): string[] {
    return this.state.history.slice(-6).map((h) => `${h.chapterId}: ${h.wrapperHook}`);
  }

  async recordOtherTalk(): Promise<void> {
    this.state.talksSinceLast += 1;
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  async recordCompleted(chapterId: string, wrapperHook: string): Promise<void> {
    this.state.talksSinceLast = 0;
    this.state.cursor = (this.state.cursor + 1) % STATION_TECH_SPECS.length;
    this.state.history.push({ at: new Date().toISOString(), chapterId, wrapperHook: wrapperHook.slice(0, 160) });
    if (this.state.history.length > 12) this.state.history = this.state.history.slice(-12);
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}

// Read the LAST 5 AIRED TALK STORIES from /var/lib/nixfm/transcripts/*.jsonl to set the exact tone & wrapper story!
export async function readRecentFiveStories(stateDir: string): Promise<RecentStorySummary[]> {
  const transcriptsDir = join(stateDir, 'transcripts');
  const results: RecentStorySummary[] = [];
  try {
    const files = (await readdir(transcriptsDir))
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .reverse()
      .slice(0, 2);

    for (const file of files) {
      const raw = await readFile(join(transcriptsDir, file), 'utf8').catch(() => '');
      const lines = raw.trim().split('\n').filter(Boolean).reverse();
      for (const line of lines) {
        if (results.length >= 5) break;
        try {
          const rec = JSON.parse(line);
          if (rec?.type !== 'talk') continue;
          const title = String(rec.title || '').trim();
          if (!title || /^Inside NIX\/FM/i.test(title)) continue;
          const hosts = Array.isArray(rec.hosts)
            ? rec.hosts.map((h: any) => String(h.name || '')).filter(Boolean).join(' & ')
            : 'Studio Hosts';
          const firstLine = Array.isArray(rec.lines) && rec.lines[0]?.text ? String(rec.lines[0].text) : '';
          results.push({
            seq: Number(rec.seq || 0),
            title,
            subtitle: String(rec.subtitle || '').slice(0, 120),
            hosts,
            vibeSnippet: firstLine.slice(0, 140),
          });
        } catch {}
      }
      if (results.length >= 5) break;
    }
  } catch {}
  return results.reverse();
}

export async function buildStationDeepDiveTopic(
  stateDir: string,
  scheduler: StationDeepDiveScheduler,
): Promise<{ chapter: DeepDiveSpecChapter; recentStories: RecentStorySummary[]; topic: TopicBrief }> {
  const chapter = scheduler.nextChapter();
  const recentStories = await readRecentFiveStories(stateDir);
  const avoidHooks = scheduler.recentWrapperHooks();

  const recentContextFacts = recentStories.length
    ? [
        `TONE ANCHOR — LAST ${recentStories.length} AIRED STORIES ON NIX/FM (USE THESE TO SET THE EXACT TONE & INVENT YOUR CUSTOM WRAPPER STORY AROUND THE HARD SPECS BELOW):`,
        ...recentStories.map(
          (s, i) => `Recent Story ${i + 1}: "${s.title}" (${s.subtitle || s.hosts})${s.vibeSnippet ? ` — opening vibe: "${s.vibeSnippet}"` : ''}`,
        ),
      ]
    : ['TONE ANCHOR: Pick up the sharp, late-night systems-engineering vibe of NIX/FM and invent a fresh custom wrapper story around the hard specs below.'];

  const avoidFact = avoidHooks.length
    ? [`DO NOT REUSE THESE PREVIOUS WRAPPER STORIES: ${avoidHooks.join(' | ')}`]
    : [];

  const facts: string[] = [
    ...recentContextFacts,
    '=== IMMUTABLE HARD-RULE TECHNICAL SPECIFICATIONS (FOLLOW 100% VERBATIM — DO NOT INVENT, EXAGGERATE, OR ALTER ANY NUMBER, FILTER, CODEC, PORT, OR COMPONENT!) ===',
    ...chapter.hardSpecs.map((spec, idx) => `HARD SPEC ${idx + 1}: ${spec}`),
    'SECURITY & CREDIBILITY BOUNDARY (HARD RULE): Go as deep as possible on the exact architecture, DSP math, frequencies, timings, codecs, state machines, and code design above — NEVER invent fake specs and NEVER mention private LAN IP addresses, passwords, API keys, or internal server IDs.',
    ...avoidFact,
  ];

  const topic: TopicBrief = {
    id: `station-deepdive:${chapter.id}:${Date.now()}`,
    kind: 'app-spotlight',
    title: chapter.title,
    subtitle: `${chapter.subtitle} · Custom Wrapper from Last ${recentStories.length || 5} Shows`,
    sourceUrl: chapter.sourceUrl,
    sourceLabel: chapter.sourceLabel,
    facts,
    angle: `DEEP TECHNICAL SYSTEMS-ENGINEERING SEGMENT FOR EXTREMELY TECHNICAL LISTENERS:
1. WRAPPER STORY (CUSTOM EVERY TIME): Look at the Last ${recentStories.length || 5} Aired Stories above and invent a sharp, natural, original narrative hook that bridges directly out of the mood/themes of those recent segments into THIS technical deep dive (e.g. referencing 2-3 of those exact recent stories to set the tone!).
2. HARD-RULE ENGINEERING DEPTH: Deliver ALL of the real technical specifications above (exact frequencies, dB values, LUFS/dBTP targets, buffer/retry timings, codec parameters, fallback mechanics, chunking thresholds, and architecture names) like two veteran systems/audio engineers nerding out at a whiteboard — NEVER dumb it down, NEVER dilute the specs into fluffy marketing, and NEVER fabricate any spec not written above!
3. ${chapter.engineeringHook}`,
  };

  return { chapter, recentStories, topic };
}
