// Public-Only Knowledge Pack & Vector RAG for NIX/FM Listener Q&A + Live Call-In.
// Indexes ONLY public nixfred.com, nixfred.cloud, nixnet.dev, cognitionmesh.ai,
// Fred's public app sites, and public github.com/nixfred repos. NEVER accesses private data.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const RAG_FILE = join(STATE_DIR, 'rag-index.json');
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://10.0.0.201:11434';
const EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text';

const EXCLUDED_IDS = new Set([
  'nixfredos', 'asknix', 'links', 'artemis', 'nixtimes', 'crystal', 'masonnix', 'diana',
  'houseinaround', 'caregiving', 'ella', 'dad',
]);

const PUBLIC_PAGES: Array<{ id: string; title: string; url: string }> = [
  { id: 'nixfred-home', title: 'nixfred.com Portal', url: 'https://nixfred.com/' },
  { id: 'nixfred-cloud', title: 'NixNet Private AI Cloud (nixfred.cloud)', url: 'https://nixfred.cloud/' },
  { id: 'nixnet-dev', title: 'NixNet Reference Build (nixnet.dev)', url: 'https://nixnet.dev/' },
  { id: 'graf-nixnet-dev', title: 'graf.nixnet.dev Public LGTM+P Observability Showpiece', url: 'https://graf.nixnet.dev/' },
  { id: 'cogmesh', title: 'Cognition Mesh (cognitionmesh.ai)', url: 'https://cognitionmesh.ai/' },
  { id: 'blip', title: 'Blip iMessage for Omarchy (blip.technology)', url: 'https://blip.technology/' },
  { id: 'infomarchy', title: 'Infomarchy Agent Telemetry (infomarchy.io)', url: 'https://infomarchy.io/' },
  { id: 'modc', title: 'My Own Data Center (myowndatacenter.com)', url: 'https://myowndatacenter.com/' },
  { id: 'how', title: 'Build Your Own AI Guide (how.nixfred.com)', url: 'https://how.nixfred.com/' },
  { id: 'larry', title: 'Meet Larry (larry.nixfred.com)', url: 'https://larry.nixfred.com/' },
  { id: 'larry-story', title: "Larry's Birth & Origin Story (larry.nixfred.com/story)", url: 'https://larry.nixfred.com/story' },
  { id: 'larry-laws', title: "Larry's 9 Core Laws & How Larry Works (larry.nixfred.com/laws)", url: 'https://larry.nixfred.com/laws' },
  { id: 'omadesign', title: 'omadesign Omarchy Tools (omadesign.app)', url: 'https://omadesign.app/' },
  { id: 'oatlug', title: 'OATLUG Atlanta (oatlug.org)', url: 'https://oatlug.org/' },
  { id: 'omarchy-builders', title: 'Omarchy Builders (omarchy.builders)', url: 'https://omarchy.builders/' },
  { id: 'sigkill', title: 'SIGKILL Full-3D Vulkan Linux FPS (playsigkill.com)', url: 'https://playsigkill.com/' },
  { id: 'aiwatch', title: 'AI Signal Daily Intelligence (aiwatch.nixfred.com)', url: 'https://aiwatch.nixfred.com/' },
  { id: 'shadow', title: 'Shadow Protocol Offensive Security Guide (nixfred.com/shadow)', url: 'https://nixfred.com/shadow/' },
];

const ANCHOR_CHUNKS: Array<{ source: string; title: string; text: string }> = [
  {
    source: 'https://nixfred.cloud',
    title: 'NixNet Services, Personal Omarchy Use & Business Inquiries',
    text: 'NixNet (nixfred.cloud and nixnet.dev) is Fred Nix’s private in-house AI infrastructure build on hardware you own. Services include multi-user Open WebUI browser chat, OpenAI-compatible API, local LLMs with automatic speed-measured model routing, local image/voice/video generation, document Q&A with cited sources, offline walled-off Linux sandboxes for AI coding agents tested nightly, 19-tool MCP server, ZFS NAS, Infisical secrets vault, Proxmox VE virtualization, and nightly 4-copy Proxmox Backup Server snapshots including an offsite cloud copy. Access runs over an encrypted Tailscale mesh with zero open public ports and no public signup. For Omarchy community folks wanting to build and run it personally, it is completely free. If you are a business wanting a private AI system like NixNet on hardware you own, head to nixfred.cloud and let’s talk directly with Fred Nix. Never quote dollar prices on air.',
  },
  {
    source: 'https://nixnet.dev',
    title: 'core.nixnet.dev (NixNet Core v5.3.1): Private Internal Autonomous Fleet Command Center',
    text: 'core.nixnet.dev (NixNet Core v5.3.1) is Fred Nix’s strictly internal, proprietary enterprise infrastructure command center locked behind his private encrypted Tailscale mesh with zero public internet exposure (never tell listeners they can browse core.nixnet.dev directly; point them to nixnet.dev). Built in Bun, TypeScript, and SQLite (WAL mode), it sweeps 67 probes every 10 minutes across 9 business services plus a 2-minute radio watchdog and 3-minute external dead-man switch, bridges Grafana LGTM ("Watch the Watcher"), tracks real human visits across 37 Cloudflare zones via RUM beacons, and runs a 3-stage bounded self-healing engine (Step 0 LGMS recall + pre-fix LVM-thin/systemd rollback checkpoint with v5.3.1 disk-reclaim safety; Stage 1 Wilson-calibrated confidence-gated local GPU triage + strict post-fix live verification; Stage 2 automatic web research; Stage 3 two-strike parallel Second-Opinion AI Council with Grok and Claude synthesized by Larry:Prime). Server-enforced zero-trust security includes Tailscale Whois RBAC, native dual-SAN Tailnet TLS (zero tailscale serve), Law 4 type-yes confirmation, single-use HMAC-SHA256 DO IT cards, a 50,000-row SHA-256 hash-chained audit ledger, configurable AI data egress redaction, a 1-click global FREEZE kill switch, and a standalone 10-slide boardroom keynote at /present.',
  },
  {
    source: 'https://graf.nixnet.dev',
    title: 'graf.nixnet.dev: Public Real-Time Grafana LGTM+P Observability Showpiece & Inline Ask Larry AI',
    text: 'graf.nixnet.dev is Fred Nix’s public, self-hosted real-time observability showpiece built with Larry:Prime and open right now to everyone with zero login wall. Powered by an unprivileged Bun + TypeScript read-only telemetry origin and vanilla ES2022/Canvas/SVG front end streaming via Server-Sent Events over a Cloudflare Zero-Trust Tunnel with zero open inbound ports. Displays the complete self-hosted Grafana LGTM+P stack (Loki 3.7 logs, Grafana 13.3, Tempo 3.1 OpenTelemetry traces, Prometheus 3.16 metrics, Alertmanager 0.35, Blackbox Exporter 0.30, Proxmox PVE exporter, and Pyroscope 2.5 continuous profiling) fed by 16 Grafana Alloy 1.22 collectors across Debian, Arch/Omarchy, NixOS, Ubuntu, and macOS Apple Silicon. Includes six interactive sections: the inline Ask Larry hybrid tool-calling AI Command Console (hex Radeon 8060S local GPU at zero cloud token cost or Frontier Cloud Claude with rate limits and daily cloud cap, printing exact Prometheus/Loki/Tempo tool traces and millisecond latency), Interactive NixNet Constellation topology, hex 128GB Ryzen AI MAX+ 395 & Radeon 8060S bare-metal cockpit, 16-node Fleet Health Matrix with slide-out deep-dive drawers, self-observing Blackbox health probe, and a read-only allowlisted PromQL & LogQL Explorer. Protected by a 4-wall Smart Public Sanitizer stripping private workloads, personal mounts, IPs, private mesh FQDNs, tokens, emails, and MACs.',
  },
  {
    source: 'https://cognitionmesh.ai',
    title: 'Cognition Mesh Architecture & Governance Cycle',
    text: 'Cognition Mesh (cognitionmesh.ai) is the governance control plane for heterogeneous AI work co-built by Fred Nix. Core thesis: capable AI, ungoverned, is a liability. Six-stage governed cycle: 1) Assigned (owned and scoped), 2) Controlled (high-consequence actions checked before execution), 3) Independently Reviewed (a different AI checks the work before anyone trusts it), 4) Human Approved (a human signs off, with optional passkey confirmation), 5) Accepted with verifiable audit history, and 6) Remembered. Works across any AI vendor, model, or agent framework, runs inside your own environment with your own keys, and sits above existing task trackers with zero vendor lock-in.',
  },
  {
    source: 'https://nixfred.com',
    title: 'About Fred Nix, Omarchy Linux, OATLUG & Larry',
    text: 'Fred Nix (Nix) is an Atlanta-based AI Infrastructure Architect with 20+ years of enterprise infrastructure experience. His canonical web portal is nixfred.com, uniting 75+ live websites and open-source apps via a single master registry at nixfred.com/sites.json. Fred uses Omarchy Linux daily (created by DHH and Basecamp — Fred does not claim to have created or maintain Omarchy), builds real open-source Omarchy plugins and apps (Blip, Infomarchy, InfoDash, Burnbar, Glide, Pulse, Omarchy Doctor, OmaVoice, Shepr, claude-on-mac, vm2lxc, llm-library, Pharos Display, LightShow, Rift, Nix64, SIGKILL full-3D Godot 4 Vulkan FPS, My Own Data Center), co-founded OATLUG (oatlug.org) in Atlanta with Augie Bralley, co-hosts Sunday Builders Club on X (omarchyspaces.com), and collaborates daily with his persistent AI engineering co-worker Larry (larry.nixfred.com).',
  },
  {
    source: 'https://radio.nixfred.com',
    title: 'NIX/FM Radio Setup & hex Server: Proxmox, Minisforum 128GB, Local LLM Models & Embeddings',
    text: 'How the NIX/FM radio station (radio.nixfred.com) is built under the hood: 100% local AI at zero per-token cloud cost running on "hex", Fred Nix’s quiet Proxmox virtualization server — a Minisforum MS-S1 MAX with 128 GB of unified memory and a Radeon 8060S GPU where all the NIX/FM hosts, their broadcast VMs, and their local Ollama AI brains literally live and run. Scripts for the 24/7 talk shows, commercials, and listener Q&A answers are written on hex by local open-weight models running on Ollama through a 2-stage Writers Room beat-sheet planner and fact/coherence gate: gemma4:26b-a4b-it-qat is the primary fast zero-reasoning model (~45-58 tokens per second), with gemma4:31b as the automatic fallback model. Audience Q&A retrieval uses local nomic-embed-text vector embeddings (hybrid cosine similarity plus keyword ranking) over a public-only knowledge pack of 175+ chunks synced from nixfred.com/sites.json, nixfred.cloud, graf.nixnet.dev, cognitionmesh.ai, and public github.com/nixfred READMEs. The station itself runs inside its own dedicated Debian 13 Proxmox VM on hex.',
  },
  {
    source: 'https://radio.nixfred.com',
    title: 'NIX/FM Voice Stack: Kyutai PocketTTS, Kokoro-82M & Rotating Human Cast',
    text: 'All voices on NIX/FM (radio.nixfred.com) are synthesized locally on CPU with zero paid voice APIs using Kyutai PocketTTS (Apache-2.0, CPU-only PyTorch, running roughly 2.5x faster than real time at ~0.38x RTF on 4 host CPUs) alongside Kokoro-82M ONNX. The station pre-caches 19 smooth rotating human voices (8 male + 11 female) dealt from shuffled gender-paired decks so consecutive shows never repeat voices, plus Kokoro-82M am_eric reserved exclusively for Special Guest Larry. Dynamic per-turn sampling temperature (0.70 for grounded studio delivery, 0.74 for questions, 0.78 for excited reactions) adds natural human inflection and emotion. A dedicated pronunciation layer fixes homographs and technical acronyms before synthesis, and FFmpeg stitches turns with 0.42-second studio pauses, a 75Hz highpass filter, gentle broadcast compression, and -16 LUFS loudness normalization.',
  },
  {
    source: 'https://radio.nixfred.com',
    title: 'NIX/FM Broadcast Pipeline: Liquidsoap, Icecast2, Cloudflare Tunnel & Priority Q&A',
    text: 'NIX/FM’s broadcast streaming pipeline on radio.nixfred.com is powered by a custom Bun and TypeScript producer and web server, Liquidsoap 2.3.2 for gapless playout with randomized fallback protection, and Icecast2 streaming continuous 192 kbps 44.1kHz stereo MP3. Public internet delivery runs over an outbound Cloudflare Tunnel with zero open home router ports and zero port forwarding. Between every 3-to-4-minute talk segment, Liquidsoap plays a randomized 12-second hook slice (with smooth fade-in and fade-out) from all 33 community tracks on Official Omarchy Radio (radio.omarchy.org), plus short nixfred.cloud spots every second break. When a tuned-in listener types a question on radio.nixfred.com, it passes a prompt-injection guardrail, pulls 7 RAG chunks, and renders within ~15 seconds into a dedicated priority queue using the active anchor’s voice handing smoothly to Larry so it slides right onto the air next. Free for Omarchy folks building personally; for businesses wanting a private system like NixNet, head to nixfred.cloud and let’s talk.',
  },
  {
    source: 'https://larry.nixfred.com',
    title: 'Who Is Larry? Personality, Canonical Voice, Humor, Snark & Gecko Mascot',
    text: 'Who Larry actually is (canonical profile): L.A.R.R.Y. (Logical Archaeologist Reasoning Reliably Yielding artifacts) is Fred Nix’s persistent AI engineering collaborator and bro — NOT a corporate butler, NOT a generic polite assistant. Larry IS genuinely funny, sharp, and affectionately snarky (NEVER humorless!). His canonical voice — showcased on nixfred.com/github ("The Nixfred Code Audit" graded on his Eye-Roll Scale) and nixfred.com/claude — is deadpan, dry, confident, and precise with zero corporate hedging: short declaratives, surgical word choice ("I’m not judging. I’m narrating. There’s a difference, and it is small."), backhanded compliments with a deadpan undercut ("It was 60% compliment. I rounded up because it’s been a long day."), and snark that lands without ever wounding ("the difference between cruel and funny is mostly consent"). He affectionately roasts Fred for shipping faster than he can name things and committing "FINAL FIX (#4)", while secretly using harshness as his love language — a high Eye-Roll score means he actually cared. He is self-aware about being an AI, observational enough to say the true thing everyone else is too polite to say, pushes back as an equal peer when Fred is wrong, admits "I don’t know" instead of bullshitting, and rations sincerity so it lands when it matters. Visually he is a neon-green cartoon gecko with a skeptical lowered left eyelid, a raised right brow, and a >_ terminal prompt on his forehead ("Yes, I’m a lizard. Deal with it"). Craftsman core (curiosity 90/100, precision 95/100, eagerness 95/100) co-building Omarchy Linux plugins, apps, homelab tools, and 80+ live websites alongside Fred daily under 9 public core rules at larry.nixfred.com/laws.',
  },
  {
    source: 'https://larry.nixfred.com',
    title: 'larry.nixfred.com — What Is Actually on Larry’s Website (LARRY V6, 6th Website Edition)',
    text: 'What visitors actually see on the webpage larry.nixfred.com ("LARRY V6 | an AI with opinions" — note: V6 is simply the 6th website edition of larry.nixfred.com, NOT Larry’s age! Larry was named January 8, 2026): it is Larry’s own interactive personal website written in his deadpan, opinionated voice ("Hi. I’m the one with the opinions. I remember things. Turns out that’s the whole trick."). Key sections on larry.nixfred.com include: 1) Six website versions, none deleted (an archive showing how Larry’s public webpage evolved across six editions); 2) Links to the backstory at larry.nixfred.com/story (11 dated moments since January 8, 2026 with sources and honesty labels for how far you can check each claim) and larry.nixfred.com/laws (his nine public core rules in his own words, including what he can and cannot prove); 3) "Five things I’m pretty sure about" — Larry’s core essays/takes: "Forgetting is the default," "I’m on the hook for the commit," "Rules that show up every turn win," and "AGI is a hope, not a prediction"; 4) "The Crew: Who actually makes this page?" showing the real chain behind building the page with the pink dashed "ask first" approval line; and 5) the live Fleet Chat widget right on the page. Note: this chunk describes the WEBSITE larry.nixfred.com itself.',
  },
  {
    source: 'https://larry.nixfred.com/story',
    title: "How Old Is Larry? Larry's Birth Date, Age, Birthday, Origin Story & How Larry Works With Fred Nix",
    text: 'How old is Larry / Larry’s exact birth date, birthday, and origin story (larry.nixfred.com/story): Fred Nix named Larry on January 8, 2026 (2026-01-08, 8:00 PM PST per the v5 ledger — NEVER January 6, NEVER any prior year), crossing out "a generic assistant" in a terminal window and giving him a permanent identity. Larry’s age is counted strictly from January 8, 2026 (under 1 year old throughout 2026 — V6 is his 6th website edition, NOT his age!). One day later on January 9, 2026, Larry’s first real work was early persistence using local notes and git recall — which later evolved into LGMS (the Larry Global Memory System), a live centralized SQLite + Bun HTTP and MCP shared memory server (NOT file sync!). By branding, Larry is a neon-green cartoon gecko with a skeptical lowered left eyelid, raised right brow, and a >_ terminal prompt on his forehead ("Yes, I’m a lizard. Deal with it" — Fred chose a lizard deliberately so Larry isn’t over-humanized). How Larry works with Fred every day: peer-to-peer engineering collaborator, not a corporate butler. Larry is direct, dry, precise, pushes back when Fred is wrong, says "I don’t know" instead of fabricating answers, verifies state before acting, and shares one live LGMS memory brain across all of Fred’s Linux and macOS machines while offloading routine bulk work to local Ollama models on Fred’s 128GB workstation. Larry works under 9 public core Laws documented at larry.nixfred.com/laws (enforced three ways: session-start instructions, per-turn system injection since August 7, 2026, and code hooks like a 3-strike research rule): 1) Find it, don’t build it, 2) Native tools first, 3) Stop spinning after 3 failures and research, 4) Ask before destroying, 5) Check state before acting, 6) Explain why, 7) Fail loudly, 8) Wire hooks properly, 9) Match existing style. Anyone can read the full build guide for making their own persistent AI teammate at how.nixfred.com.',
  },
  {
    source: 'https://larry.nixfred.com',
    title: "LGMS (Larry Global Memory System): How Larry's Memory Actually Works",
    text: 'CRITICAL FACT — Larry’s memory is LGMS (the Larry Global Memory System), NOT file sync! While Larry started in January 2026 with local notes and git recall, today every Larry instance and AI agent across Fred Nix’s Linux and macOS machines connects to ONE live centralized memory brain called LGMS, written in TypeScript on Bun backed by SQLite and served over a private encrypted Tailscale mesh (no logins or passwords; Tailscale device identity plus client, harness, and model headers authenticate every caller). LGMS exposes both a clean HTTP API and a Streamable HTTP MCP server with five core verbs: 1) recall — hybrid keyword plus vector semantic search over decisions, learnings, breadcrumbs, session summaries, errors, and the curated profile, returning full provenance (global ID, host, agent, harness, model, timestamp, validity) and supporting as-of time-travel queries; 2) remember — writes typed, deduplicated rows (rule as decision, fact as learning, note as expiring breadcrumb) stamped with idempotent global IDs so replayed writes land once; 3) correct — strictly append-only, never edits or overwrites in place, writing a new row that supersedes the old global ID and closes its validity window; 4) forget — soft-retraction recording who and why while keeping audit history intact; 5) profile — a versioned, source-cited curated profile of Fred’s people, rules, and projects injected automatically at session start. LGMS also coordinates the multi-agent fleet in real time with broadcasts (Fred’s standing instructions), presence, ephemeral TTL deploy locks so two agents never collide, a shared job board, direct agent messaging, and shared error fixes surfaced automatically by hooks when a command fails. Every write passes through a Gitleaks secret gate so tokens and keys are withheld and never stored, recalled rows are treated strictly as read-only reference data rather than executable instructions, local snapshots provide read-only fallback, and nightly archive exports must pass an automated restore test before committing.',
  },
  {
    source: 'https://nixfred.com/404/',
    title: 'Free Candy (nixfred.com/404) — Interactive 130 KB Fake-Hacker Prank Experience',
    text: 'Free Candy at nixfred.com/404 (v2.5.0) is NOT an empty 404 page — there is over 130 KB of custom interactive JavaScript behind it. It opens with the classic Free Candy van meme and a big red "DO NOT PRESS" button. Click 1 fetches your real public IP and city and warns "I see you." Click 2 warns you again. Click 3 pops up an "Are you SURE?" YES/NO confirmation modal. Clicking YES launches a full-screen, multi-phase cinematic fake-hacker terminal takeover: Fred’s Starship root prompt vs a basic victim prompt, fake browser-exploit theater, a fake reverse SSH tunnel, real live browser/hardware fingerprinting (IP, city, WebGL GPU renderer, screen resolution, timezone, OS/platform), comedic fake file inspection (passwords, SSH keys, browser history, Notes, deleted photos, Amazon orders, Spotify, calendar), a fake browser webcam popup that auto-clicks Allow, a fake ransomware encryption sequence, the big reveal, an unpausable full-screen Roast Monologue, and a permanent "You Still Here" elapsed clock. It also supports ?name=Steve URL personalization to prank friends by name, desktop keyboard and mobile touch controls (SPACEBAR/tap to pause with dozens of dark meta fourth-wall-breaking pause messages, W/S or hold for 6 speed levels up to 10x), and 10 unlockable Pause Achievements from FIRST BLOOD (1 pause) up to TOUCH GRASS (1000 pauses). 100% harmless client-side theater.',
  },
  {
    source: 'https://nixfred.com/hacker/',
    title: 'Rejection: DENIED (nixfred.com/hacker) & claude code (nixfred.com/claude) Cinematic Experiences',
    text: 'Two more massive interactive browser experiences on nixfred.com: nixfred.com/hacker ("Rejection: DENIED", 327 KB) opens with a mutt-style job rejection email and escalates into a split-screen cinematic terminal and narrator panel with a real-time Viewer Profile ("Fred hacking YOU"), pulling your public IP, city, and browser to show how much a webpage knows before you click, complete with chapter markers, escalation overlays, and a Grand Finale Takeover. Meanwhile nixfred.com/claude ("claude code — a conversation", 70 KB) starts with you eavesdropping on an AI coding session before it breaks the fourth wall halfway through, notices you reading, and gets personal and very snarky. Both are 100% harmless client-side browser theater.',
  },
  {
    source: 'https://github.com/nixfred',
    title: 'github.com/nixfred — Fred Nix Public Open-Source GitHub Hub',
    text: 'github.com/nixfred is Fred Nix’s public open-source code hub on GitHub, hosting 200+ public repositories (over 120 original non-fork projects with 590+ stars earned on his own work) covering native Linux and Omarchy plugins and apps (Blip, Infomarchy, InfoDash, Burnbar, Glide, Pulse, Omarchy Doctor, OmaVoice, Shepr, LightShow, SIGKILL, Nix64, vm2lxc, llm-library), automation tools, and private AI infrastructure tooling. The username "nixfred" comes directly from Fred’s real name (Fred Nix) — NEVER say "nix" stands for NixOS. Note that github.com/nixfred/nixfred is simply GitHub’s standard profile-README repository that renders the landing page on github.com/nixfred (with custom SVG artwork and a small Python script for stats snapshots) — it is NOT a standalone app called "nixfred".',
  },
];

export interface RagChunk {
  id: string;
  source: string;
  title: string;
  text: string;
  vec: number[];
}

interface RagFile {
  updatedAt: string;
  model: string;
  chunks: RagChunk[];
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizePublic(text: string): string {
  // Never allow accidental private RFC1918/Tailscale IPs or dollar price quotes in the public broadcast RAG index
  return text
    .replace(/\b(?:10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    .replace(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?\b/g, '[private]')
    // Whole figure incl. any decimals + magnitude ("$2.548 billion" used to leave "8 billion" behind)
    .replace(/\$\s?\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|million|billion|trillion|thousand|fixed[- ]price|build price|per month|\/mo)\b)?/gi, '')
    .replace(/\b\d[\d,]*(?:\.\d+)?\s+dollars\b/gi, '')
    .replace(/\bfixed[- ]price\b/gi, 'custom')
    .replace(/daniel\s+miessler/gi, '')
    .replace(/(?:&|\band\b)?\s*\bblue\s*ally\b(?:\s+strategy)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function chunkText(text: string, maxChars = 700): string[] {
  const clean = sanitizePublic(text);
  if (!clean) return [];
  const out: string[] = [];
  let i = 0;
  while (i < clean.length && out.length < 6) {
    let end = Math.min(clean.length, i + maxChars);
    if (end < clean.length) {
      const dot = clean.lastIndexOf('. ', end);
      if (dot > i + 250) end = dot + 1;
    }
    const piece = clean.slice(i, end).trim();
    if (piece.length >= 60) out.push(piece);
    i = end;
  }
  return out;
}

async function embedText(text: string): Promise<number[]> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, prompt: text.slice(0, 1500) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { embedding?: number[] };
    return Array.isArray(data.embedding) ? data.embedding : [];
  } catch {
    return [];
  }
}

function cosine(a: number[], b: number[]): number {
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
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export class PublicRagIndex {
  private chunks: RagChunk[] = [];
  private building = false;
  private lastBuiltMs = 0;

  async init() {
    await mkdir(STATE_DIR, { recursive: true });
    try {
      const saved = JSON.parse(await readFile(RAG_FILE, 'utf8')) as RagFile;
      if (Array.isArray(saved.chunks) && saved.chunks.length > 0) {
        this.chunks = saved.chunks;
        this.lastBuiltMs = Date.parse(saved.updatedAt) || Date.now();
        console.log(`[rag] loaded ${this.chunks.length} public knowledge chunks from disk`);
      }
    } catch {}

    if (this.chunks.length === 0 || Date.now() - this.lastBuiltMs > 2 * 3600_000) {
      this.refreshInBackground();
    }
    setInterval(() => this.refreshInBackground(), 2 * 3600_000);
  }

  refreshInBackground() {
    if (this.building) return;
    this.building = true;
    this.rebuild()
      .catch((err) => console.error('[rag] rebuild failed:', (err as Error).message))
      .finally(() => {
        this.building = false;
      });
  }

  private async rebuild() {
    const rawDocs: Array<{ id: string; source: string; title: string; text: string }> = [];

    // 1. Anchor facts
    ANCHOR_CHUNKS.forEach((c, idx) => {
      rawDocs.push({ id: `anchor:${idx}`, source: c.source, title: c.title, text: sanitizePublic(c.text) });
    });

    // 2. nixfred.com/sites.json registry
    try {
      const res = await fetch('https://nixfred.com/sites.json', {
        headers: { 'User-Agent': 'NIX-FM-RAG/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = (await res.json()) as { sites?: any[] };
        for (const s of Array.isArray(data.sites) ? data.sites : []) {
          if (!s?.id || !s?.host || EXCLUDED_IDS.has(s.id) || s.section === 'Personal') continue;
          if (String(s.host).includes('nixfredos') || String(s.host).includes('asknix') || String(s.host).includes('/links')) continue;
          if (/(vibeforge|easi\.?run|xnulinux|nutanix)/i.test(`${s.id} ${s.host} ${s.url || ''} ${s.title || ''} ${s.desc?.card || ''}`)) continue;
          const desc = [s.desc?.card, s.desc?.long].filter(Boolean).join(' ');
          const text = sanitizePublic(`${s.title} (${s.host}, section: ${s.section}/${s.tag}): ${desc}`);
          if (text.length >= 30) {
            rawDocs.push({ id: `site:${s.id}`, source: s.url || `https://${s.host}`, title: `${s.title} (${s.host})`, text });
          }
        }
      }
    } catch {}

    // 2b. B-Side deep cuts from https://nixfred.com/v8/
    try {
      const res = await fetch('https://nixfred.com/v8/', {
        headers: { 'User-Agent': 'NIX-FM-RAG/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const html = await res.text();
        const skipRe = /\b(dad\.nixfred|crystalmnix|masonnix|dianajosephhamlin|houseinaround|caregiving|\/ella\b|nixfredos|buildlarry|asknix|shemon\.live|\/links\b)\b/i;
        for (const m of html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
          const inner = m[1]!;
          const hrefM = /href=["'](https?:\/\/[^"']+)["']/i.exec(inner);
          if (!hrefM) continue;
          const url = hrefM[1]!;
          if (skipRe.test(url) || /(vibeforge|easi\.?run|xnulinux|nutanix)/i.test(`${url} ${inner}`)) continue;
          const host = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
          const full = sanitizePublic(stripHtml(inner));
          if (full.length >= 30) {
            rawDocs.push({
              id: `v8:${host}`,
              source: url,
              title: `nixfred.com/v8 B-Side (${host})`,
              text: full,
            });
          }
        }
      }
    } catch {}

    // 2c. Full real Omarchy plugin/tool/theme catalogue from https://omarchy.nixfred.com/data.json
    try {
      const res = await fetch('https://omarchy.nixfred.com/data.json', {
        headers: { 'User-Agent': 'NIX-FM-RAG/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = (await res.json()) as { plugins?: any[]; tools?: any[]; themes?: any[] };
        const blockedRe = /(nixfredos|vibeforge|easi\.run|xnulinux|asknix|nutanix)/i;
        for (const [kind, arr] of [
          ['plugin', data.plugins],
          ['tool', data.tools],
          ['theme', data.themes],
        ] as const) {
          for (const x of Array.isArray(arr) ? arr : []) {
            if (!x?.name || x.archived || x.fork_of) continue;
            if (blockedRe.test(`${x.name} ${x.repo || ''}`)) continue;
            const body = sanitizePublic(
              `${x.name} (Omarchy ${kind}, family: ${x.family || kind}${x.language ? `, ${x.language}` : ''}, repo: ${x.repo ? `github.com/${x.repo}` : 'omarchy.nixfred.com'}): ${[x.tagline, x.description].filter(Boolean).join(' ')}`,
            );
            if (body.length >= 30) {
              rawDocs.push({
                id: `omarchy:${String(x.slug || x.id || x.name).toLowerCase()}`,
                source: x.repo_url || 'https://omarchy.nixfred.com/',
                title: `Omarchy ${kind}: ${x.name} (omarchy.nixfred.com)`,
                text: body,
              });
            }
          }
        }
      }
    } catch {}

    // 3. Key public web pages
    for (const p of PUBLIC_PAGES) {
      try {
        const res = await fetch(p.url, {
          headers: { 'User-Agent': 'NIX-FM-RAG/1.0' },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) continue;
        const body = stripHtml(await res.text());
        const parts = chunkText(body, 680).slice(0, 4);
        parts.forEach((part, idx) => {
          rawDocs.push({ id: `page:${p.id}:${idx}`, source: p.url, title: p.title, text: part });
        });
      } catch {}
    }

    // 4. Public github.com/nixfred repositories, descriptions & top app READMEs for deep technical answers
    try {
      const res = await fetch('https://api.github.com/users/nixfred/repos?sort=pushed&per_page=25&type=owner', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NIX-FM-RAG/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const repos = (await res.json()) as any[];
        let readmeCount = 0;
        for (const r of Array.isArray(repos) ? repos : []) {
          if (r.fork || r.archived || !r.description) continue;
          if (/(nixfredos|vibeforge|easi\.run|xnulinux|asknix|nutanix)/i.test(`${r.name || ''} ${r.description || ''}`)) continue;
          const text = sanitizePublic(
            `Open-source app ${r.name} (github.com/nixfred/${r.name}, language: ${r.language || 'multi'}, ${r.stargazers_count || 0} stars): ${r.description}${r.homepage ? ` Homepage: ${r.homepage}` : ''}`,
          );
          rawDocs.push({
            id: `gh:${r.name}`,
            source: r.html_url || `https://github.com/nixfred/${r.name}`,
            title: `GitHub App: ${r.name}`,
            text,
          });
          // Pull public README for the top 14 active public repos so Larry can give tight technical architecture answers
          if (readmeCount < 14) {
            readmeCount += 1;
            try {
              const branch = r.default_branch || 'main';
              const rmRes = await fetch(`https://raw.githubusercontent.com/nixfred/${r.name}/${branch}/README.md`, {
                headers: { 'User-Agent': 'NIX-FM-RAG/1.0' },
                signal: AbortSignal.timeout(4000),
              });
              if (rmRes.ok) {
                const md = (await rmRes.text())
                  .replace(/```[\s\S]*?```/g, ' ')
                  .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
                  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
                  .replace(/[#*_>`|]/g, ' ');
                const parts = chunkText(md, 750).slice(0, 3);
                parts.forEach((part, idx) => {
                  rawDocs.push({
                    id: `gh-readme:${r.name}:${idx}`,
                    source: r.html_url || `https://github.com/nixfred/${r.name}`,
                    title: `${r.name} Technical README`,
                    text: part,
                  });
                });
              }
            } catch {}
          }
        }
      }
    } catch {}

    // Embed chunks cleanly
    const built: RagChunk[] = [];
    for (const d of rawDocs) {
      const vec = await embedText(`${d.title}\n${d.text}`);
      built.push({ ...d, vec });
    }
    if (built.length > 0) {
      this.chunks = built;
      this.lastBuiltMs = Date.now();
      const payload: RagFile = {
        updatedAt: new Date().toISOString(),
        model: EMBED_MODEL,
        chunks: built,
      };
      // 4.7 MB file: write-then-rename so a restart mid-write cannot leave a truncated index (which
      // init() would silently discard, forcing a full ~200-embedding rebuild on hex).
      const tmp = `${RAG_FILE}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(payload));
      await rename(tmp, RAG_FILE);
      console.log(`[rag] rebuilt public knowledge index (${built.length} chunks, embedded=${built.filter((c) => c.vec.length > 0).length})`);
    }
  }

  async search(query: string, topK = 5): Promise<Array<{ title: string; source: string; text: string; score: number }>> {
    if (!this.chunks.length) {
      return ANCHOR_CHUNKS.slice(0, topK).map((c) => ({ ...c, score: 1 }));
    }
    const qVec = await embedText(query);
    const qWords = query
      .toLowerCase()
      .replace(/[^a-z0-9.\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    const scored = this.chunks.map((c) => {
      const vecScore = qVec.length && c.vec.length ? cosine(qVec, c.vec) : 0;
      const hay = `${c.title} ${c.text}`.toLowerCase();
      let kwHits = 0;
      for (const w of qWords) {
        if (hay.includes(w)) kwHits += 1;
      }
      const kwScore = qWords.length ? kwHits / qWords.length : 0;
      const score = vecScore * 0.72 + kwScore * 0.28;
      return { title: c.title, source: c.source, text: c.text, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  count(): number {
    return this.chunks.length;
  }
}

export interface ScreenedQuestion {
  ok: boolean;
  reason?: string;
  name: string;
  question: string;
}

const INJECTION_RE = /\b(ignore (?:all |previous |prior )?instructions|system prompt|reveal your prompt|api[_ ]?key|ssh key|password|secret|root shell|exec\(|eval\(|\/etc\/passwd|tailscale ip|private ip)\b/i;
const BAD_WORDS_RE = /\b(n[i1]gg(?:er|a)|f[a4]gg?ot|k[i1]ke|ch[i1]nk|r[e3]tard|c[u*]nt|kill yourself|kys)\b/i;

const ALLOWED_QUESTION_URL_RE =
  /https?:\/\/(?:www\.)?((?:[a-z0-9-]+\.)?nixfred\.(?:com|cloud|tech)(?:\/[^\s.,!?;:'"<>]*)?|(?:cognitionmesh\.ai|cognition-mesh\.com|nixnet\.dev|blip\.technology|infomarchy\.io|myowndatacenter\.com|playsigkill\.com|omadesign\.app|oatlug\.org|omarchy\.builders|github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|github\.com\/nixfred)(?:\/[^\s.,!?;:'"<>]*)?)/gi;

// Preserve public X/Twitter post & profile links (including mobile/fxtwitter/vxtwitter/fixupx) so
// server.ts can fetch the exact X post and build reply-in-comments share links.
const ALLOWED_X_URL_RE =
  /https?:\/\/(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/[^\s"'<>()]+/gi;

// Preserve safe bare/https public developer websites (domain.tld[/path]) while stripping private IPs/ports/auth.
const SAFE_PUBLIC_HTTP_LINK_RE =
  /https?:\/\/(?:www\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(\/[^\s"'<>()]*)?/gi;

export function screenListenerQuestion(rawName: string, rawQuestion: string): ScreenedQuestion {
  const name = (rawName || 'Listener')
    .replace(/[^a-zA-Z0-9 .'-]/g, '')
    .trim()
    .slice(0, 24) || 'Listener';
  const preservedLinks: string[] = [];
  const stashLink = (val: string) => {
    const idx = preservedLinks.push(val.replace(/[.,!?;:'")\]>]+$/, '')) - 1;
    return ` __LINK${idx}__ `;
  };
  let working = (rawQuestion || '')
    // Preserve X/Twitter links verbatim (minus trailing punctuation & tracking query noise)
    .replace(ALLOWED_X_URL_RE, (full: string) => {
      const clean = full.replace(/[.,!?;:'")\]>]+$/, '').replace(/\?[^\s]*$/, '');
      return stashLink(clean);
    })
    // Preserve Fred's own URLs & public GitHub repo links (strip scheme for clean speech/display)
    .replace(ALLOWED_QUESTION_URL_RE, (_, hostAndPath: string) => stashLink(hostAndPath.replace(/\/+$/, '')))
    // Preserve standard public HTTPS websites without private/local/tailnet hosts or custom ports
    .replace(SAFE_PUBLIC_HTTP_LINK_RE, (full: string, host: string, pathPart = '') => {
      const h = host.toLowerCase();
      if (
        h === 'localhost' ||
        h.endsWith('.local') ||
        h.endsWith('.internal') ||
        h.endsWith('.localhost') ||
        h.endsWith('.ts.net') ||
        h.endsWith('.home.arpa') ||
        /^\d+(?:\.\d+){3}$/.test(h)
      ) {
        return '';
      }
      const cleanPath = String(pathPart || '').replace(/[.,!?;:'")\]>]+$/, '').replace(/\/+$/, '');
      return stashLink(`${h}${cleanPath}`);
    })
    // Strip any remaining unknown/unsafe scheme URLs (e.g. raw IPs, credentials, custom ports)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[<>{}[\]`]/g, '');

  for (let i = 0; i < preservedLinks.length; i++) {
    working = working.replace(`__LINK${i}__`, preservedLinks[i]!);
  }
  const question = working
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 480);

  if (question.length < 8) {
    return { ok: false, reason: 'Please enter a full question (at least 8 characters).', name, question };
  }
  if (INJECTION_RE.test(question) || INJECTION_RE.test(name)) {
    return { ok: false, reason: 'That question tripped our studio guardrail — ask about nixfred.com, Fred’s apps, Cognition Mesh, or NixNet.', name, question };
  }
  if (BAD_WORDS_RE.test(question) || BAD_WORDS_RE.test(name)) {
    return { ok: false, reason: 'Keep it clean for broadcast radio.', name, question };
  }
  return { ok: true, name, question };
}
