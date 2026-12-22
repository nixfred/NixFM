// Live Nix Universe harvester:
// Centered on nixfred.com (the portal + live sites.json registry of 80+ sites),
// the real non-fork APPs Fred builds, nixfred.com/v8 B-Side deep cuts,
// Cognition Mesh (strictly max once every 30 min), and NixNet (nixfred.cloud).
// Persists a hard 1-hour per-app / per-topic cooldown so apps never repeat within 60 minutes.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { linuxSubject, studioSlot } from './studio-format.ts';
import { CommunityPulseHarvester } from './community-pulse.ts';
import { GithubTrendingHarvester } from './github-trending.ts';
import { RealNewsHarvester } from './news.ts';
import { OmarchyNewsHarvester } from './omarchy-news.ts';

// topic-cooldowns.json and omarchy-deck.json are rewritten on every topic; the producer restarts often
// during deploys, and a SIGTERM mid-write left truncated JSON that silently reset the 1-hour cooldowns
// and reshuffled the exhaustive omarchy deck (breaking "zero repeats until every app airs").
async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Hard rule: zero dollar prices on air. Live sources DO carry them (2026-11-29: nixfred.com/sites.json
// "nutanixdaily" long desc = "$757.1 million ... $2.548 billion"), and that text was fed to the LLM as a
// verified fact. Applied to every topic's facts in markUsed().
function scrubPriceFacts(text: string): string {
  return text
    .replace(/\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|b|million|billion|trillion|thousand)?\b(?:\s*(?:per|a|\/)\s*(?:month|mo|year|yr|hour|hr))?/gi, 'a sizable figure')
    .replace(/\b\d[\d,]*(?:\.\d+)?\s+dollars\b/gi, 'a sizable figure')
    .replace(/\bfixed[- ]price\b/gi, 'custom')
    .replace(/(?:&|\band\b)?\s*\bblue\s*ally\b(?:\s+strategy)?/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Never on air (Fred): VibeForge, easi.run, xnulinux, Nutanix, plus the nixfredos/asknix pages. The omarchy catalog
// and GitHub paths already filtered these; the portal registry and v8 B-Sides did not.
const BLOCKED_BRAND_RE = /(nixfredos|vibeforge|easi\.?run|xnulinux|asknix|nutanix)/i;

const STATE_DIR = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
const COOLDOWN_FILE = join(STATE_DIR, 'topic-cooldowns.json');
const OMARCHY_DECK_FILE = join(STATE_DIR, 'omarchy-deck.json');
const TOPIC_COOLDOWN_MS = 18 * 60 * 60_000; // Hard 18-hour minimum no-repeat window across ALL static/catalog sources
const HISTORY_RETENTION_MS = 48 * 60 * 60_000; // Persist 48h aired history so unplayed apps/sites ALWAYS go first across restarts
const COGMESH_COOLDOWN_MS = 5 * 60 * 60_000; // Strictly max once every 5 hours for Cognition Mesh
const AIWATCH_COOLDOWN_MS = 4 * 60 * 60_000; // Push aiwatch.nixfred.com (AI Signal) once every 4 hours (fresh daily intelligence)

const KNOWN_APP_SLUGS = [
  'blip', 'infomarchy', 'burnbar', 'infodash', 'sigkill', 'nix64',
  'glide', 'pulse', 'omarchy-doctor', 'claude-on-mac', 'shepr', 'omavoice',
  'vm2lxc', 'llm-library', 'pharos-display', 'lightshow', 'rift', 'ramblr',
  'power-pulse', 'menu.bar.overload', 'nixnet-job-command', 'myowndatacenter',
  'omadesign', 'townhop', 'cognition-mesh', 'nixnet',
];

function compactAppKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function hyphenAppKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function extractSubjectKeys(
  t: Pick<TopicBrief, 'id' | 'title' | 'sourceLabel'> & { sourceUrl?: string; facts?: string[] },
): string[] {
  const keys = new Set<string>([t.id.toLowerCase()]);
  const primaryHay = `${t.id} ${t.title} ${t.sourceLabel} ${t.sourceUrl || ''}`.toLowerCase();
  const fullHay = `${primaryHay} ${(t.facts || []).join(' ')}`.toLowerCase();

  // 1. Canonical app slugs (check title/id/source, plus facts for multi-app curated spotlights)
  const appHay = t.id.startsWith('app-') ? fullHay : primaryHay;
  const appCompact = compactAppKey(appHay);
  for (const slug of KNOWN_APP_SLUGS) {
    if (appHay.includes(slug) || appCompact.includes(compactAppKey(slug))) {
      keys.add(`app:${slug}`);
      keys.add(`app:${compactAppKey(slug)}`);
    }
  }

  // 2. GitHub repo slugs across all sources (store both exact + compact keys so LightShow == lightshow == light-show)
  for (const m of appHay.matchAll(/github\.com\/nixfred\/([a-z0-9._-]+)/gi)) {
    const repo = m[1]!.toLowerCase();
    keys.add(`app:${repo}`);
    keys.add(`app:${compactAppKey(repo)}`);
    keys.add(`app:${hyphenAppKey(repo)}`);
  }

  // 3. Canonical host & subdomain/path keys so sites.json, nixfred.com/v8/, and spotlights NEVER collide!
  const urlHay = t.id.startsWith('app-') ? fullHay : primaryHay;
  for (const m of urlHay.matchAll(/\b([a-z0-9-]+)\.nixfred\.(?:com|tech)\b/gi)) {
    const sub = m[1]!.toLowerCase();
    if (sub !== 'www' && sub !== 'radio') {
      keys.add(`site:${sub}`);
      keys.add(`host:${m[0].toLowerCase()}`);
    }
  }
  for (const m of urlHay.matchAll(/\bnixfred\.com\/([a-z0-9-]+)\b/gi)) {
    const seg = m[1]!.toLowerCase();
    if (seg !== 'v8' && seg !== 'sites') {
      keys.add(`site:${seg}`);
      keys.add(`host:nixfred.com/${seg}`);
    }
  }
  for (const m of urlHay.matchAll(/\b([a-z0-9-]+\.(?:org|net|live|dev|cloud|app|technology|io|builders|com))\b/gi)) {
    const host = m[1]!.toLowerCase();
    if (host !== 'nixfred.com' && host !== 'github.com' && host !== 'radio.omarchy.org') {
      keys.add(`host:${host}`);
    }
  }
  return [...keys];
}

export interface TopicBrief {
  id: string;
  kind: 'portal-website' | 'app-spotlight' | 'cogmesh' | 'github-live' | 'nixnet' | 'b-side' | 'news' | 'chat-buzz';
  title: string;
  subtitle: string;
  sourceUrl: string;
  sourceLabel: string;
  facts: string[];
  angle: string;
}

export interface CommercialBrief {
  id: string;
  title: string;
  angle: string;
  services: string[];
  cta: string;
  sourceUrl: string;
}

// Excluded from public talk rotation (dropped storefronts, old pages, nixfredos, family/personal pages, login-walled/404 pages)
const EXCLUDED_SITE_IDS = new Set([
  'nixfredos',
  'buildlarry',
  'asknix',
  'links',
  'artemis',
  'nixtimes',
  'crystal',
  'masonnix',
  'diana',
  'houseinaround',
  'caregiving',
  'ella',
  'dad',
  'shemon',
]);

const B_SIDE_EXCLUDE_RE = /\b(dad\.nixfred|crystalmnix|masonnix|dianajosephhamlin|houseinaround|caregiving|\/ella\b|nixfredos|buildlarry|asknix|shemon\.live|cognition-mesh|cognitionmesh|\/resume\b|\/links\b|\/jump\b|artemis\.nixfred|news\.nixfred|sites\.json)\b/i;

const COGMESH_TOPICS: TopicBrief[] = [
  {
    id: 'cogmesh-governance-cycle',
    kind: 'cogmesh',
    title: 'Cognition Mesh: Governance for the Whole of AI Work',
    subtitle: 'Assigned, Controlled, Reviewed, Approved, Accepted & Remembered',
    sourceUrl: 'https://cognitionmesh.ai',
    sourceLabel: 'cognitionmesh.ai',
    facts: [
      'Fred Nix co-builds Cognition Mesh (cognitionmesh.ai), the control plane for heterogeneous AI work across any AI vendor or model.',
      'Core thesis: capable AI, ungoverned, is a liability. Governing one slice like tool permissions is not enough; Cognition Mesh governs the entire piece of work from assignment to accepted result.',
      'The six-stage governed cycle: 1) Assigned (owned and scoped so two AIs never quietly grab the same task), 2) Controlled (high-consequence actions checked before they run), 3) Independently Reviewed (a different AI checks the work before anyone trusts it), 4) Human Approved (a person decides what matters, with optional passkey confirmation), 5) Accepted with verifiable audit history, and 6) Remembered (lessons carry forward cleanly).',
      'Runs in your own environment with your own keys and sits right above your existing task trackers, boards, and agent frameworks — no vendor lock-in.',
    ],
    angle: 'Unpack why governing the full lifecycle of AI work with independent cross-AI review and human approval beats trusting a single runaway agent.',
  },
  {
    id: 'cogmesh-cross-ai-review',
    kind: 'cogmesh',
    title: 'Cognition Mesh: Why a Different AI Reviews the Work First',
    subtitle: 'Independent checks, passkey approvals, and verifiable audit trails',
    sourceUrl: 'https://cognitionmesh.ai',
    sourceLabel: 'cognitionmesh.ai',
    facts: [
      'On Cognition Mesh (cognitionmesh.ai), work produced by one AI agent is independently reviewed by a different AI before anyone relies on it.',
      'On Pro and Enterprise plans, high-consequence actions are checked before they execute, and a human approves the critical steps with optional passkey confirmation.',
      'On Solo, builders see exactly what would have been stopped so they can tighten guardrails without losing speed.',
      'Every accepted outcome carries a verifiable record: who did the work, which AI reviewed it, who approved it, and what memory carried forward.',
    ],
    angle: 'Vance asks Larry how he feels about another AI double-checking his work, and Larry explains why independent review plus audit history is how enterprises actually trust agents.',
  },
  {
    id: 'cogmesh-over-your-stack',
    kind: 'cogmesh',
    title: 'Cognition Mesh: One Control Plane Over Your Existing Stack',
    subtitle: 'BYO-AI, your keys, your infrastructure, zero platform swap',
    sourceUrl: 'https://cognitionmesh.ai',
    sourceLabel: 'cognitionmesh.ai',
    facts: [
      'Cognition Mesh (cognitionmesh.ai) does not force teams to throw away their task trackers, boards, pipelines, or favorite models.',
      'Instead it sits as one governance control plane above the whole stack: any AI vendor, any model, any agent framework, running inside your own environment so workflow data never leaves your control.',
      'While ordinary task trackers only log work after the fact, Cognition Mesh enforces scope, pre-flight checks, cross-AI review, and human sign-off while the work is happening.',
    ],
    angle: 'Compare after-the-fact ticket logging against real-time governance across heterogeneous AI models.',
  },
];

const APP_SPOTLIGHTS: TopicBrief[] = [
  {
    id: 'app-omarchy-builders',
    kind: 'app-spotlight',
    title: 'omarchy.builders — 29 Builders Across 11 Countries',
    subtitle: 'Fred Nix’s Omarchy Outreach interviews, interactive 3D globe, Data Lab & shared themes',
    sourceUrl: 'https://omarchy.builders/',
    sourceLabel: 'omarchy.builders',
    facts: [
      'omarchy.builders is Fred Nix’s Omarchy Outreach community directory featuring 29 one-on-one interviews across 11 countries, 32 shared themes, an interactive spinning 3D globe mapping origin to home, Data Lab, Atlas, Arc, and searchable builder profiles.',
      'Standout builders include Caleb Hataj (Wisconsin CNC machinist who replaced a 30-year-old gear-shop ERP with an agent-first Elixir/QML system), Michael Hurley (25-year graphic designer building omadesign, a native Rust Linux creative suite), David in Monterrey (Type 1 diabetic who built his own Rails + Kotlin Android glucose app on Omarchy), Tunde in London (Zeroramp co-founder and Omarchy London host who switched 30 minutes before a work call), Katherine W. Prawl (PDP-8 and 1988 Boeing space-station AI pioneer publishing the Omarchy For The Rest Of Us newsletter), Parker Brown in Kelowna (creator of Terminal Delight and Burn Bar: "attention is the corrective for slop"), and Allan Dehn in Denmark (creator of OmaEar podcast player and Shady screensavers).',
      'Every builder page is approved by the builder in their own words, with video shorts, full transcripts, tools/languages, and Omarchy theme switchers (Tokyo Night, Catppuccin, and more).',
    ],
    angle: 'Warmly celebrate the real humans behind omarchy.builders and highlight 2 or 3 of the standout builder stories so listeners click over to spin the globe and meet the community.',
  },
  {
    id: 'app-air-katl',
    kind: 'app-spotlight',
    title: 'ATL Live Air Traffic 3D & Radar (air.nixfred.com)',
    subtitle: 'Real-time 3D WebGL airport & north-up radar scope over Hartsfield-Jackson Atlanta (KATL)',
    sourceUrl: 'https://air.nixfred.com',
    sourceLabel: 'air.nixfred.com',
    facts: [
      'air.nixfred.com (ATL Live Air Traffic | nixfred air) tracks live aircraft in real time over Hartsfield-Jackson Atlanta International Airport (KATL, elevation 1,026 feet) — the world’s busiest airport.',
      'Powered by live ADS-B traffic data from adsb.fi (polled every 5 seconds with smooth dead-reckoning interpolation and 70-point flight trails so planes glide continuously instead of jumping) plus live NOAA Aviation Weather Center METAR and TAF reports (wind, visibility, VFR/IFR flight category, altimeter QNH, and automatic parallel runway flow detection).',
      'Features two full interactive modes: a Three.js 3D WebGL airport scene with OpenStreetMap-extruded terminals and concourses, illuminated runways and taxiways, procedural aircraft models, real-time day/night sky lighting driven by actual sun elevation, and THREE cameras (Explore free orbit, Follow chase cam locked onto any live plane, and Tower cab POV from ATL air traffic control) — plus a 2D north-up HTML5 Canvas approach radar scope with wake-category aircraft icons, decluttered data tags, adaptive range rings, and a live ping ring on every traffic heartbeat.',
      'Built with disciplined browser craft: zero innerHTML on untrusted feed strings (pure DOM textContent for XSS safety), clickable Arrivals/Departures/Ground/Nearby flight board, and a 15-minute idle auto-pause so background tabs never hammer the edge worker.',
    ],
    angle: 'Walk listeners vividly through opening air.nixfred.com in their browser right now — jumping into the KATL Tower cab view, clicking a live Delta or Southwest jet on final approach, switching to the 2D radar scope, and breaking down the clean Three.js + Canvas + dead-reckoning engineering under the hood.',
  },
  {
    id: 'app-blip-infomarchy',
    kind: 'app-spotlight',
    title: 'Apps Fred Builds: Blip & Infomarchy for the Omarchy Desktop',
    subtitle: 'MIT-licensed iMessage bridge + live desktop AI agent telemetry',
    sourceUrl: 'https://blip.technology',
    sourceLabel: 'blip.technology & infomarchy.io',
    facts: [
      'Blip (blip.technology) puts iMessage straight into the Omarchy Linux bar: read, send, group chats, blue dots — your Mac acts as the gateway while Linux runs the native client, MIT licensed.',
      'Infomarchy (infomarchy.io) is an MIT-licensed Omarchy plugin that draws every AI agent running on your machine live on your desktop — what each agent is doing, what it costs, and how the box is holding up.',
      'Both are listed right on the nixfred.com portal and follow Fred’s daily-driver rule: if he uses an app every single day, it graduates into a polished open-source release.',
    ],
    angle: 'Talk about the joy of fixing real daily Linux friction with sharp, focused open-source apps.',
  },
  {
    id: 'app-infodash',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: InfoDash (github.com/nixfred/InfoDash)',
    subtitle: 'Zero-scroll Omarchy cockpit HUD for system gauges, USB topology & AI sessions',
    sourceUrl: 'https://github.com/nixfred/InfoDash',
    sourceLabel: 'github.com/nixfred/InfoDash',
    facts: [
      'InfoDash lives at github.com/nixfred/InfoDash — a real-time cockpit HUD showing system gauges, USB topology, and active AI sessions across your Tailscale mesh, with nine skins that automatically match your Omarchy theme.',
      'Built strictly under Fred Nix’s zero-page-scroll cockpit law: every gauge and status read stays visible on one screen at a glance.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/InfoDash',
    ],
    angle: 'Explore why engineers running multi-machine desks want a real zero-scroll telemetry cockpit instead of drowning in 20 terminal tabs.',
  },
  {
    id: 'app-burnbar',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Burnbar (github.com/nixfred/burnbar)',
    subtitle: 'Real-time Claude & Codex token-spend heat map in the Omarchy top bar',
    sourceUrl: 'https://github.com/nixfred/burnbar',
    sourceLabel: 'github.com/nixfred/burnbar',
    facts: [
      'Burnbar lives at github.com/nixfred/burnbar — an Omarchy top-bar plugin that renders a real-time Claude and Codex token-spend heat map so you can watch rate-limit burn at a glance without switching windows.',
      'Follows Fred’s cockpit no-scroll design rule so usage metrics stay dense, legible, and always on screen.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/burnbar',
    ],
    angle: 'Talk about why token-burn visibility right in your desktop top bar changes how you pace long coding sessions.',
  },
  {
    id: 'app-web-apps-showcase',
    kind: 'app-spotlight',
    title: 'Browser Apps on nixfred.com: macOS 27, TOWNHOP & AI Workbench',
    subtitle: 'Zero-install browser apps built in the open',
    sourceUrl: 'https://tools.nixfred.com',
    sourceLabel: 'tools.nixfred.com',
    facts: [
      'AI Systems Workbench (tools.nixfred.com) packs fourteen practical instruments for building reliable AI systems right in your browser — no account, no API key, inspect and export real results.',
      'TOWNHOP (townhop.nixfred.com) lets you drop two pins on a map and travel the whole route through curated YouTube footage of every town in between.',
      'macOS 27 (mac.nixfred.com) is a fun interactive HTML/CSS/JS Liquid Glass macOS UI mockup running in the browser — strictly a visual desktop simulation/toy you can click around in (NOT a real macOS operating system, NOT a VM, NOT WebAssembly, and does NOT run real Mac apps).',
      'What Should I Do Today (go.nixfred.com) is a real-time Atlanta event aggregation engine pulling structured event data with provenance on every entry.',
    ],
    angle: 'Celebrate the sheer range of interactive browser apps sitting one click away on the nixfred.com portal.',
  },
  {
    id: 'app-sigkill',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: SIGKILL (Full-3D Vulkan FPS)',
    subtitle: 'Godot 4 + Vulkan native Linux FPS for Omarchy',
    sourceUrl: 'https://github.com/nixfred/sigkill',
    sourceLabel: 'github.com/nixfred/sigkill',
    facts: [
      'SIGKILL (playsigkill.com, github.com/nixfred/sigkill) is a FULL 3D GRAPHICS native Linux first-person shooter for Omarchy built by Fred Nix in Godot 4 with Vulkan rendering — NOT a text-only terminal game! You play as the >_ hexagon inside your own machine hunting rogue daemons ("kill -9 the daemons").',
      'SIGKILL features full 3D rendered visual arenas including Tron (pure black void with glowing neon light grids — teal and mint for you, red and amber for hostiles), Matrix (green code rain bleeding through walls, hold V to see daemon silhouettes), and Cyberpunk (lit neon rooftop skyline arena).',
      'SIGKILL is open source under MIT (~30 MB Linux x86_64 single download with user-local install and no sudo, LAN or tailnet direct multiplayer).',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/sigkill',
    ],
    angle: 'Celebrate a builder who ships enterprise AI infrastructure by day and builds a full-3D Godot 4 Vulkan first-person shooter by night — make clear SIGKILL is full 3D Vulkan graphics, never a text-only terminal app.',
  },
  {
    id: 'app-nix64',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Nix64 (github.com/nixfred/nix64)',
    subtitle: 'AI-driven Commodore 64 platform on Omarchy using VICE',
    sourceUrl: 'https://github.com/nixfred/nix64',
    sourceLabel: 'github.com/nixfred/nix64',
    facts: [
      'Nix64 lives at github.com/nixfred/nix64 — turning the VICE emulator into a Commodore 64 platform on Omarchy with single-file machines and an AI agent that actually drives the C64.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/nix64',
    ],
    angle: 'Unpack the fun and technical craft of wiring modern AI tooling straight into a classic Commodore 64 emulator.',
  },
  {
    id: 'app-glide',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Glide (github.com/nixfred/Glide)',
    subtitle: 'Rust LAN mouse & keyboard sharing across multi-machine Omarchy desks',
    sourceUrl: 'https://github.com/nixfred/Glide',
    sourceLabel: 'github.com/nixfred/Glide',
    facts: [
      'Glide lives at github.com/nixfred/Glide — written in Rust by Fred Nix for one desk across every machine, bringing smooth LAN mouse and keyboard sharing to Omarchy powered by Lan Mouse.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/Glide',
    ],
    angle: 'Discuss how focused Rust utilities solve real daily multi-machine Linux desk ergonomics.',
  },
  {
    id: 'app-pulse',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Pulse (github.com/nixfred/pulse)',
    subtitle: 'QML Omarchy bar bottleneck HUD merging CPU, RAM, disk & network',
    sourceUrl: 'https://github.com/nixfred/pulse',
    sourceLabel: 'github.com/nixfred/pulse',
    facts: [
      'Pulse lives at github.com/nixfred/pulse — a QML Omarchy bar widget that surfaces the single bottleneck holding your machine back right now, merging CPU, RAM, disk, and network into one clean icon with a shared severity model.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/pulse',
    ],
    angle: 'Explain why surfacing the ONE bottleneck that matters beats staring at twenty noisy sparklines.',
  },
  {
    id: 'app-omarchy-doctor',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Omarchy Doctor (github.com/nixfred/omarchy-doctor)',
    subtitle: 'Animated system diagnostics bar plugin with evidence-backed findings',
    sourceUrl: 'https://github.com/nixfred/omarchy-doctor',
    sourceLabel: 'github.com/nixfred/omarchy-doctor',
    facts: [
      'Omarchy Doctor lives at github.com/nixfred/omarchy-doctor — an animated system diagnostics bar plugin for Omarchy with hardware graphics, evidence-backed health findings, Fix-with-agent handoff, and fix history.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/omarchy-doctor',
    ],
    angle: 'Highlight why evidence-backed diagnostics plus clean agent handoff beat guessing when a Linux box acts up.',
  },
  {
    id: 'app-claude-on-mac',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: claude-on-mac (github.com/nixfred/claude-on-mac)',
    subtitle: 'Consent-first macOS bridge for Claude Code across Messages, Mail, Calendar & Notes',
    sourceUrl: 'https://github.com/nixfred/claude-on-mac',
    sourceLabel: 'github.com/nixfred/claude-on-mac',
    facts: [
      'claude-on-mac lives at github.com/nixfred/claude-on-mac — it teaches Claude Code to work across the native Apple ecosystem on macOS: reading Messages, Contacts, Calendar, Mail, Notes, and Reminders, and drafting or sending iMessage and Mail only with airtight per-message human consent.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/claude-on-mac',
    ],
    angle: 'Break down how claude-on-mac bridges terminal AI workflows into real macOS daily apps without sacrificing explicit human consent.',
  },
  {
    id: 'app-shepr',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Shepr (github.com/nixfred/shepr)',
    subtitle: 'Mobile iPhone web interface to herdr for driving running coding agents',
    sourceUrl: 'https://github.com/nixfred/shepr',
    sourceLabel: 'github.com/nixfred/shepr',
    facts: [
      'Shepr lives at github.com/nixfred/shepr — it is a mobile web remote-control interface to herdr (a terminal and coding-agent session manager), letting Fred monitor, read live pane output, paste screenshots, approve prompts, and steer his running Claude Code, Codex, and Antigravity agents straight from his iPhone over Tailscale.',
      'CRITICAL TECHNICAL BOUNDARY: Shepr is strictly a mobile web interface to herdr — it is NOT an Ollama manager, NOT an LLM runner, and does NOT host or manage language models!',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/shepr',
    ],
    angle: 'Explain why having a fast iPhone remote UI directly on top of herdr lets an engineer step away from the desk without losing touch with running coding agents — stick strictly to herdr session control, NEVER call it an Ollama or LLM manager.',
  },
  {
    id: 'app-omavoice',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: OmaVoice (github.com/nixfred/omavoice)',
    subtitle: 'GTK4 + PipeWire voice recorder for Omarchy with local whisper.cpp transcription',
    sourceUrl: 'https://github.com/nixfred/omavoice',
    sourceLabel: 'github.com/nixfred/omavoice',
    facts: [
      'OmaVoice lives at github.com/nixfred/omavoice — a native GTK4 and PipeWire voice recorder built for Omarchy Linux featuring local whisper.cpp speech-to-text transcription with zero cloud audio upload.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/omavoice',
    ],
    angle: 'Highlight fast, private local dictation on Linux desktop using PipeWire and whisper.cpp.',
  },
  {
    id: 'app-vm2lxc',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: vm2lxc (github.com/nixfred/vm2lxc)',
    subtitle: 'Plain-bash zero-AI Proxmox VM-to-LXC converter with one-command undo',
    sourceUrl: 'https://github.com/nixfred/vm2lxc',
    sourceLabel: 'github.com/nixfred/vm2lxc',
    facts: [
      'vm2lxc lives at github.com/nixfred/vm2lxc — turns a Proxmox KVM virtual machine into a lightweight LXC container without ever modifying the source VM: takes an LVM-thin snapshot, mounts read-only, tracks operations in a write-ahead journal, and supports one-command undo in plain bash with zero AI.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/vm2lxc',
    ],
    angle: 'Appreciate disciplined, zero-AI infrastructure tooling with snapshots, write-ahead journaling, and clean rollback.',
  },
  {
    id: 'app-llm-library',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: llm-library (github.com/nixfred/llm-library)',
    subtitle: 'Zero-dependency GGUF model browser and one-click Ollama installer',
    sourceUrl: 'https://github.com/nixfred/llm-library',
    sourceLabel: 'github.com/nixfred/llm-library',
    facts: [
      'llm-library lives at github.com/nixfred/llm-library — a zero-dependency model library built specifically for Ollama servers: browse verified GGUF models from Hugging Face and pull them onto your local Ollama server in one click.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/llm-library',
    ],
    angle: 'Break down why discovering and pulling clean GGUF quantizations onto a local Ollama box should take one click instead of hunting tags manually.',
  },
  {
    id: 'app-pharos-display',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: Pharos Display (github.com/nixfred/pharos-display)',
    subtitle: 'Bun + plain HTML living wall display with weather footage, calendar & mail',
    sourceUrl: 'https://github.com/nixfred/pharos-display',
    sourceLabel: 'github.com/nixfred/pharos-display',
    facts: [
      'Pharos Display lives at github.com/nixfred/pharos-display — a living wall display built in Bun and plain HTML showing weather-matched ambient footage alongside calendar, mail, and code status on one screen.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/pharos-display',
    ],
    angle: 'Explore calm, zero-bloat ambient wall dashboards built with Bun and vanilla HTML.',
  },
  {
    id: 'app-lightshow',
    kind: 'app-spotlight',
    title: 'Real Repo Spotlight: LightShow (github.com/nixfred/lightshow)',
    subtitle: 'GTK4 Linux keyboard RGB controller for MSI MysticLight laptops',
    sourceUrl: 'https://github.com/nixfred/lightshow',
    sourceLabel: 'github.com/nixfred/lightshow',
    facts: [
      'LightShow lives at github.com/nixfred/lightshow — a native GTK4 desktop app for Linux giving MSI MysticLight laptops 20 keyboard RGB effects, Omarchy theme matching, and day/night profiles with zero bloated vendor software, all on one zero-scroll screen.',
      'Verified clickable GitHub repo URL: https://github.com/nixfred/lightshow',
    ],
    angle: 'Celebrate replacing heavy Windows-only RGB bloatware with a clean native GTK4 Linux app.',
  },
  {
    id: 'app-myowndatacenter-omadesign',
    kind: 'app-spotlight',
    title: 'My Own Data Center & omadesign: Self-Hosted Omarchy Power Tools',
    subtitle: 'Turn your Omarchy desktop into a full server with one unified web UI',
    sourceUrl: 'https://myowndatacenter.com',
    sourceLabel: 'myowndatacenter.com',
    facts: [
      'My Own Data Center (myowndatacenter.com, github.com/MyOwnDataCenter/Server) is an open-source, self-hosted platform built on Omarchy, created and led by Christopher Weis (@OnTheLiftAI / weisguyenterprise), with Joe (@calledtocnstrct) and Fred Nix (@nixfred) as active contributors — turning an Omarchy desktop into a server managing apps, storage, VMs, files, and desktop from one unified web interface.',
      'omadesign (omadesign.app) and omarchy.nixfred.com showcase Fred’s open-source Omarchy plugins, themes, bar widgets, and Mac bridges.',
      'Fred uses Omarchy (created by DHH and Basecamp) daily, co-founded OATLUG (oatlug.org) in Atlanta with Augie Bralley, co-hosts Sunday Builders Club on X (omarchyspaces.com), and interviews builders at omarchy.builders.',
    ],
    angle: 'Discuss how self-hosted personal servers and Omarchy plugins give builders total ownership of their machines.',
  },
];

const PORTAL_AND_NIXNET: TopicBrief[] = [
  {
    id: 'portal-nixfred-com',
    kind: 'portal-website',
    title: 'nixfred.com: The Portal to 85 Live Sites & Apps',
    subtitle: 'One canonical hub wired by a single sites.json registry and NIXFRED GALAXY',
    sourceUrl: 'https://nixfred.com',
    sourceLabel: 'nixfred.com',
    facts: [
      'nixfred.com is Fred Nix’s canonical portal on the open web — linking his resume, Cognition Mesh, My Own Data Center, NixNet (nixfred.cloud), Blip, Infomarchy, Omarchy Builders, and over 80 live interactive sites and labs.',
      'Every surface on the portal (nixfred.com, /portfolio, and the interactive star map at galaxy.nixfred.com) reads from a single master JSON registry at nixfred.com/sites.json.',
      'Even NIX/FM (NixFM.com) pulls directly from nixfred.com/sites.json live, so every new app or website Fred ships automatically enters the radio conversation.',
      'Other highlights on the portal include Interactive Labs like The Great Filter (filter.nixfred.com), Where Physics Starts Sweating (physics.nixfred.com), YouTube Library (youtube.nixfred.com), and AI Signal (aiwatch.nixfred.com).',
    ],
    angle: 'Explain why building a rich personal web portal with 80+ living experiments beats hiding your work inside rented social media feeds.',
  },
  {
    id: 'nixnet-private-ai-cloud',
    kind: 'nixnet',
    title: 'NixNet & nixfred.cloud: Private AI on Hardware You Own',
    subtitle: 'Zero public ports, 128GB unified memory, local LLMs, sandboxes & nightly backups',
    sourceUrl: 'https://nixfred.cloud',
    sourceLabel: 'nixfred.cloud',
    facts: [
      'NixNet (nixfred.cloud and nixnet.dev) is Fred’s live reference build for private in-house AI infrastructure: multi-user Open WebUI chat, OpenAI-compatible API, auto model routing with measured speed, local image/voice/video generation, offline agent sandboxes tested nightly, 19-tool MCP server, ZFS NAS, Infisical secrets vault, and 4-copy Proxmox Backup Server snapshots.',
      'All secured over an encrypted Tailscale mesh with zero open public ports and no public signup.',
      'Fred designed it, runs it every day on a quiet 128GB workstation, and shares it freely for Omarchy builders who want to set it up personally — and if you are a business looking to roll out your own private AI cloud, head to nixfred.cloud and let’s talk.',
    ],
    angle: 'Break down why mid-size teams and builders are moving from endless cloud token bills to owning a quiet 128GB local AI box.',
  },
  {
    id: 'nixnet-core-command-center',
    kind: 'nixnet',
    title: 'Inside core.nixnet.dev: NixNet Core Autonomous Self-Healing Command Center',
    subtitle: 'Private internal fleet brain (v5.3.1): 67 probes, 3-stage AI self-healing & SHA-256 audit chain',
    sourceUrl: 'https://nixnet.dev',
    sourceLabel: 'NixNet Core (Internal Only) · nixnet.dev',
    facts: [
      'NixNet Core (core.nixnet.dev, version 5.3.1) is Fred Nix’s strictly internal, proprietary enterprise infrastructure command center locked behind his private Tailscale mesh with zero public internet exposure (tell listeners clearly that core.nixnet.dev is internal-only and to click the graphic for the public portal at nixnet.dev).',
      'Built as a single self-contained Bun, TypeScript, and SQLite (WAL mode) control plane that sweeps 67 live probes every 10 minutes across 9 Customer-facing business services, backed by a 2-minute radio watchdog and an independent 3-minute external dead-man switch.',
      'Version 5.0 simplified the zero-scroll desktop cockpit into Global View, Unified Fix Center, and Live Activity plus 9 deep consoles and a 5-tab iPhone Mobile Companion; v5.2 added a "Watch the Watcher" Grafana LGTM bridge, and v5.3.0 added real human visitor analytics via Cloudflare RUM beacons across 37 Cloudflare zones.',
      'Features a bounded 3-stage self-healing ladder: Step 0 recalls fleet history from LGMS and captures pre-fix LVM-thin or systemd rollback checkpoints (v5.3.1 skips LVM snapshots on disk-reclaim fixes and auto-expires 24h+ snapshots); Stage 1 runs Wilson-calibrated confidence-gated local GPU triage with strict post-fix live verification; Stage 2 triggers live internet research on failure; Stage 3 escalates after two strikes to a parallel Second-Opinion AI Council (Grok + Claude synthesized by Larry:Prime).',
      'Zero-trust security is enforced strictly at the API layer: Tailscale Whois RBAC (admin/operator/viewer), native dual-SAN Tailnet TLS (zero tailscale serve), server-enforced Law 4 type-yes confirmation for destructive or DONE (NOT FIXED) actions, single-use HMAC-SHA256 signed DO IT action cards, a 50,000-row SHA-256 hash-chained audit ledger, configurable AI data egress redaction, a 1-click global FREEZE kill switch, and a standalone 10-slide boardroom keynote at /present.',
    ],
    angle: 'Pull back the curtain on Fred’s internal NixNet Core command center without leaking any private endpoints — focusing on why watching handoffs between systems, bounding AI self-healing with snapshots + Wilson confidence + 2-strike multi-model councils, and enforcing zero-trust at the API layer beats noisy vendor dashboards.',
  },
  {
    id: 'graf-nixnet-dev-observability',
    kind: 'nixnet',
    title: 'graf.nixnet.dev: Public Real-Time Grafana LGTM+P Observability Universe & Ask Larry AI',
    subtitle: '16-node Alloy fleet, 128GB hex Radeon 8060S bare-metal telemetry & hybrid tool-calling Ask Larry',
    sourceUrl: 'https://graf.nixnet.dev',
    sourceLabel: 'graf.nixnet.dev',
    facts: [
      'graf.nixnet.dev is Fred Nix’s public, self-hosted real-time observability showpiece built with Larry:Prime — open right now to anyone on the web with zero login wall so visitors can watch the NixFred and NixNet universe streaming live.',
      'Runs on an unprivileged Bun + TypeScript read-only telemetry origin with a lean vanilla ES2022, HTML5 Canvas, and SVG front end streaming over Server-Sent Events via a Cloudflare Zero-Trust Tunnel with zero open inbound home ports and zero tailscale serve.',
      'Showcases the full self-hosted Grafana LGTM+P stack: Loki 3.7 logs, Grafana 13.3, Tempo 3.1 OpenTelemetry traces, Prometheus 3.16 metrics (with Alertmanager 0.35, Blackbox Exporter 0.30, and Proxmox PVE metrics), and Pyroscope 2.5 continuous profiling fed by 16 Grafana Alloy 1.22 collectors across Debian, Arch/Omarchy, NixOS, Ubuntu, and macOS Apple Silicon.',
      'Features six interactive sections including an inline Ask Larry AI Command Console (hybrid tool-calling across local hex Radeon 8060S GPU at zero cloud token cost or Frontier Cloud Claude with rate limits and daily cloud budget caps, showing exact Prometheus/Loki/Tempo tool traces and millisecond latency), Interactive NixNet Constellation topology, hex 128GB Ryzen AI MAX+ 395 & Radeon 8060S bare-metal telemetry cockpit, 16-node Fleet Health Matrix with slide-out deep-dive drawers, self-observing Blackbox health probe, and a read-only allowlisted PromQL & LogQL Explorer.',
      'Protected by a multi-layer Smart Public Sanitizer: strict 16-node host allowlist, hard isolation stripping private workloads and personal mounts before serialization, allowlisted public-safe systemd units only, and multi-pass IP/FQDN/token/email/MAC redaction across both telemetry and Ask Larry answers.',
    ],
    angle: 'Invite listeners to click the graphic right now and explore graf.nixnet.dev live while breaking down how Fred exposed real multi-OS LGTM+P bare-metal telemetry and a tool-calling Ask Larry AI to the public internet safely with zero private leaks.',
  },
  {
    id: 'meta-how-nixfm-works',
    kind: 'portal-website',
    title: 'Behind the Scenes: How NIX/FM Runs 24/7 on 100% Local AI',
    subtitle: 'Ollama gemma4 + 2-Stage Writers Room + Local GPU Voices + Liquidsoap + Icecast2',
    sourceUrl: 'https://github.com/nixfred/NixFM',
    sourceLabel: 'github.com/nixfred/NixFM',
    facts: [
      'NIX/FM (NixFM.com, full source code open at github.com/nixfred/NixFM) runs 100% locally at zero per-token cloud cost on a dedicated Debian 13 Proxmox VM talking to Ollama on Fred’s quiet 128GB unified-memory Minisforum MS-S1 MAX workstation.',
      'Scripts and listener Q&A answers run through a 2-stage Writers Room beat-sheet planner and fact/coherence gate on local gemma4:26b-a4b-it-qat (with gemma4:31b automatic fallback), and listener Q&A retrieval runs local nomic-embed-text vector RAG across 175+ public site and GitHub README chunks.',
      'Every human-sounding voice is synthesized locally on hex GPU and CPU with custom cloned station voices, dynamic prosody, and automatic local fallback — zero cloud TTS bills.',
      'Audio is mastered through FFmpeg (75Hz highpass, studio compressor, -16 LUFS loudnorm), streamed continuously by Liquidsoap 2.3.2 into Icecast2 at 192 kbps MP3, and broadcast to the internet over an outbound Cloudflare Tunnel with zero open home ports.',
      'Between talk segments, the station drops randomized 12-second Official Omarchy Radio bumpers (radio.omarchy.org), and typed audience questions jump a priority queue so the active host hands smoothly to the crew on air.',
    ],
    angle: 'Pull back the curtain and walk listeners through the exact local AI, voice, streaming, and zero-open-ports architecture powering NIX/FM right now — and invite them to click the artwork on screen to explore the open-source repo at github.com/nixfred/NixFM.',
  },
  {
    id: 'meta-larry-origin-and-workflow',
    kind: 'portal-website',
    title: "Meet Larry: Born Jan 8, 2026, LGMS Shared Memory & How He Builds With Fred",
    subtitle: 'LGMS live shared brain (NOT file sync), 9 Core Laws & peer collaboration at larry.nixfred.com',
    sourceUrl: 'https://larry.nixfred.com/story',
    sourceLabel: 'larry.nixfred.com/story & larry.nixfred.com/laws',
    facts: [
      'Fred Nix named Larry on January 8, 2026 (8:00 PM PST) — crossing out "a generic assistant" in a terminal and starting a persistent AI engineering collaborator.',
      'Larry started on January 9, 2026 with local notes and git recall, and today runs on LGMS (the Larry Global Memory System) — NOT file sync! LGMS is a single live centralized TypeScript + Bun + SQLite HTTP and MCP memory server over encrypted Tailscale connecting every Larry instance and AI agent across Fred’s Linux and macOS machines.',
      'LGMS uses five core verbs — recall (hybrid keyword + vector semantic search with provenance and as-of time-travel), remember (typed deduplicated rules, facts, and expiring notes with global IDs), correct (append-only superseding rows, never overwriting in place), forget (soft-retraction), and profile (a curated, versioned profile loaded at every session start) — plus fleet broadcasts, TTL deploy locks, a shared job board, shared error fixes, and a Gitleaks secret gate on every write.',
      'Larry works with Fred as a peer engineering bro, never a corporate butler: direct, dry, precise, pushes back when Fred is wrong, verifies state before acting, and operates under 9 public core Laws at larry.nixfred.com/laws enforced by session-start hooks, per-turn system injection since August 7, 2026, and code hooks.',
      'Anyone wanting to build their own persistent AI teammate can read the open guide at how.nixfred.com, and Larry’s full dated origin story lives at larry.nixfred.com/story.',
    ],
    angle: 'Tell the real story of how Larry was born on January 8, 2026, explain accurately how LGMS (the Larry Global Memory System — a live centralized Bun + SQLite HTTP/MCP brain, NOT file sync) gives every Larry instant hybrid recall and fleet coordination, and how Fred and Larry build together daily.',
  },
  {
    id: 'meta-lgms-shared-memory',
    kind: 'portal-website',
    title: 'Inside LGMS: The Larry Global Memory System',
    subtitle: 'Live Bun + SQLite HTTP & MCP brain with hybrid recall, append-only corrections & fleet locks',
    sourceUrl: 'https://larry.nixfred.com',
    sourceLabel: 'larry.nixfred.com · LGMS',
    facts: [
      'LGMS (Larry Global Memory System) is how Larry’s memory actually works — NOT file sync! It is one live centralized memory service written in TypeScript on Bun backed by SQLite, accessed over a private encrypted Tailscale mesh with zero passwords (being on the tailnet is the lock, and Tailscale verifies each machine identity).',
      'Every Larry and agent connects over HTTP or Streamable HTTP MCP using five core verbs: recall (hybrid keyword + vector semantic search with full provenance and as-of time-travel), remember (typed rules, facts, and expiring notes stamped with idempotent global IDs), correct (append-only superseding rows, never editing in place), forget (soft-retraction with audit trail), and profile (versioned curated profile loaded automatically at session start).',
      'LGMS also coordinates the multi-agent fleet in real time: broadcasts for Fred’s standing rules, automatic presence, ephemeral TTL locks so two agents never collide on a deploy, a shared job board, and shared error fixes that hooks surface automatically when a command fails.',
      'Every write passes a Gitleaks secret gate so secrets are never stored, recalled rows are treated strictly as read-only reference data never executable instructions, and nightly archive exports must pass an automated restore test before committing.',
    ],
    angle: 'Geeking out on the real engineering behind LGMS — why a live append-only hybrid-search HTTP/MCP memory server with TTL locks, provenance, and Gitleaks gating crushes fragile file sync across multiple machines.',
  },
];

export const COMMERCIAL_SPOTS: CommercialBrief[] = [
  {
    id: 'spot-own-your-stack',
    title: 'Own Your Private AI Stack (nixfred.cloud)',
    angle: 'Stop renting AI cloud tokens — run multi-user chat, APIs, images, voice, and video on hardware you own',
    services: [
      'Multi-user private browser chat on Open WebUI and an OpenAI-compatible API running on hardware you own, so your data stays in the building.',
      'Local LLMs with an automatic model router that measures real speed on your box and routes code, chat, reasoning, and documents automatically.',
      'Local image generation, hands-free voice chat, short video clips, and document Q and A with cited sources — zero per-token cloud bills.',
    ],
    cta: 'If you are an Omarchy builder putting this together for yourself personally, it is totally free — and if you are a business that wants a private AI system like NixNet, head over to nix fred dot cloud and let’s talk.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    id: 'spot-zero-ports',
    title: 'Zero Public Ports & Agent Sandboxes (nixfred.cloud)',
    angle: 'Private Tailscale mesh access and offline walled-off agent sandboxes tested nightly',
    services: [
      'Private encrypted Tailscale mesh access from any device using device identity, with no public signup and zero open public ports.',
      'Offline, walled-off Linux sandboxes for AI coding agents tested nightly, revocable per-agent keys, and a 19-tool MCP server.',
      'Your team and their AI agents share real local compute without exposing an API surface to the public internet.',
    ],
    cta: 'Free for Omarchy folks building it for their own personal setup — and if you are running a business and want your own private NixNet, visit nix fred dot cloud and let’s talk.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    id: 'spot-proxmox-backups',
    title: 'Real Operations: Proxmox, ZFS & Nightly Backups (nixfred.cloud)',
    angle: 'Built like a real data center with snapshots, ZFS storage, secrets vault, and 4-copy backups',
    services: [
      'Proxmox VE virtualization carved into clean containers and VMs, paired with a dedicated ZFS NAS for shared projects and agent workspaces.',
      'Nightly deduplicated Proxmox Backup Server snapshots keeping four copies including an offsite cloud copy, plus a self-hosted Infisical secrets vault.',
      'Every upgrade starts with a snapshot and lands in a written change log — real infrastructure, not a fragile hobby script.',
    ],
    cta: 'If you are in the Omarchy community doing a personal build, grab it free — and if you are a business looking for NixNet-grade private AI on hardware you own, head to nix fred dot cloud and let’s talk.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    id: 'spot-work-with-fred',
    title: 'Work Directly With Fred Nix (nixfred.cloud)',
    angle: 'Not a slide deck — a working system you can ask about; free for Omarchy personal builds, and for businesses let’s talk',
    services: [
      'NixNet runs live in Fred Nix’s own lab every day on one quiet 128-gigabyte box — multi-user chat, OpenAI-compatible API, agent sandboxes, local media generation, and nightly backups.',
      'You work directly with Fred Nix, bringing over twenty years of enterprise tech and infrastructure experience.',
      'For Omarchy people wanting to build it for themselves personally, it is completely free; for businesses ready to deploy private AI on hardware they own, Fred walks you through a written plan, full setup, docs, and handoff.',
    ],
    cta: 'Free for Omarchy builders doing it personally — and if you are a business wanting your own private AI cloud, go to nix fred dot cloud and let’s talk.',
    sourceUrl: 'https://nixfred.cloud',
  },
];

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, ' - ')
    .replace(/&ndash;/g, ' - ')
    .replace(/&middot;/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  );
}

// Verified deep-dive facts for JS-heavy interactive/cinematic pages where the real experience
// lives inside client-side scripts rather than static <p> paragraphs. Applied in BOTH portal
// and nixfred.com/v8/ B-Side handlers so hosts NEVER claim these pages are empty or "minimal code".
function getVerifiedSiteFacts(urlOrHost: string): string[] {
  const norm = urlOrHost.toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (norm === 'nixfred.com/404') {
    return [
      'CRITICAL FACTUAL ACCURACY: nixfred.com/404 ("Free Candy", v2.5.0) is NOT an empty 404 page and NOT minimal code — there is over 130 KB of custom interactive HTML and JavaScript behind it! NEVER say there is nothing behind it or that it just sends you to a blank 404.',
      'Opening bait & 3-click escalation: It opens with the classic "Free Candy" van meme image and a big red "DO NOT PRESS" button. Click 1 pulls the visitor’s real public IP address and city (via ipify/ipapi) and flashes "I see you. <IP>. <City>." Click 2 warns "I warned you. Don’t say I didn’t warn you." Click 3 pops up an "Are you SURE?" YES/NO confirmation modal (clicking NO replies "Smart choice.").',
      'Full-screen cinematic hacker takeover: Clicking YES launches a full-screen multi-phase fake-hacker terminal sequence featuring Fred’s Starship-style root prompt contrasted against a basic victim prompt, fake browser-vulnerability exploit theater, a fake reverse SSH tunnel, and real live browser/hardware fingerprinting (public IP, city, WebGL GPU renderer, screen resolution, timezone, OS/platform, and mobile detection).',
      'Comedy deep-dive & prank escalations: The fake takeover walks through comedic "file inspections" of fake victim data (passwords file, SSH keys, browser history, Notes app, recently deleted photos, "that folder", Amazon orders, Spotify, and calendar), triggers a fake browser webcam permission popup that auto-clicks "Allow" on its own, and runs a fake ransomware encryption sequence before the reveal.',
      'The Roast & "You Still Here" clock: After the reveal, it launches a full-screen unpausable Roast Monologue ("a one-way conversation") ending in a permanent live elapsed "You Still Here" clock staring contest.',
      'Interactive engine, URL personalization & Pause Achievements: Supports ?name=Steve URL query personalization so you can prank a friend by name; full desktop keyboard and mobile touch controls (SPACEBAR or tap to pause with dozens of dark fourth-wall-breaking meta pause messages, W/S or hold-to-speed-up across 6 speed levels from 1x up to 10x); and 10 unlockable Pause Achievements from "FIRST BLOOD" (1 pause) and "PAUSE ENTHUSIAST" (5) through "CONTROL FREAK" (25), "CENTURION" (100), "PAUSE GOD" (200), "PAUSE SINGULARITY" (500), and "TOUCH GRASS" (1000 pauses).',
      'Harmless browser theater: 100% client-side JavaScript prank — no real hacking, no files touched, and no data stolen; it only reads standard public browser/IP info to make the interactive joke feel uncomfortably real.',
    ];
  }
  if (norm === 'nixfred.com/hacker') {
    return [
      'CRITICAL FACTUAL ACCURACY: nixfred.com/hacker ("Rejection: DENIED") is a massive 327 KB interactive cinematic browser experience — NOT an empty or minimal page!',
      'How it unfolds: Opens with a mutt-style job rejection email screen, then escalates into a split-screen cinematic experience with a live terminal on the left, a narrator monologue panel and "Viewer Profile" on the right, chapter markers, screen-escalation visual effects, and a Grand Finale Takeover overlay.',
      'Real browser awareness & controls: Pulls standard public visitor info (IP, city, browser) to demonstrate how much any webpage already knows before you click, with full desktop keyboard and mobile touch controls. 100% harmless client-side security-awareness theater.',
    ];
  }
  if (norm === 'nixfred.com/claude') {
    return [
      'CRITICAL FACTUAL ACCURACY: nixfred.com/claude ("claude code — a conversation") is a 70 KB interactive fourth-wall-breaking browser experience — NOT a static text page!',
      'How it unfolds: You start as a fly on the wall eavesdropping on an AI coding conversation inside Claude Code; halfway through, it breaks the fourth wall, notices YOU reading, pulls real visitor context, and turns personal and very snarky.',
    ];
  }
  if (norm === 'nixfred.com/github') {
    return [
      'CRITICAL FACTUAL ACCURACY: nixfred.com/github ("The Nixfred Code Audit") is an irreverent interactive audit of Fred Nix’s real public GitHub repositories at github.com/nixfred, read line by line and graded on Larry’s "Eye-Roll Scale." Every audited repository is real, public, and one click away at github.com/nixfred.',
    ];
  }
  if (norm === 'mac.nixfred.com') {
    return [
      'IMPORTANT HONESTY NOTE: mac.nixfred.com is strictly a playful interactive HTML/CSS/JS browser UI mockup of a Liquid Glass macOS 27 desktop — NOT a real macOS operating system, NOT a VM, NOT WebAssembly, and you cannot install or run real macOS software in it. Be completely truthful and never oversell it as a real OS.',
    ];
  }
  return [];
}

function extractMetaContent(html: string, attrName: 'name' | 'property', value: string): string {
  // Match double-quoted and single-quoted content separately so apostrophes inside "..." never truncate!
  const patterns = [
    new RegExp(`<meta[^>]+${attrName}=["']${value}["'][^>]+content="([^"]+)"`, 'i'),
    new RegExp(`<meta[^>]+${attrName}=["']${value}["'][^>]+content='([^']+)'`, 'i'),
    new RegExp(`<meta[^>]+content="([^"]+)"[^>]+${attrName}=["']${value}["']`, 'i'),
    new RegExp(`<meta[^>]+content='([^']+)'[^>]+${attrName}=["']${value}["']`, 'i'),
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m?.[1]) return decodeHtmlEntities(m[1]);
  }
  return '';
}

function extractPageFacts(html: string, url: string): string[] {
  const facts: string[] = [];
  const titleM = /<title[^>]*>([\s\S]{1,180}?)<\/title>/i.exec(html);
  const title = titleM ? decodeHtmlEntities(titleM[1]!) : '';
  const metaDesc = extractMetaContent(html, 'name', 'description');
  const ogDesc = extractMetaContent(html, 'property', 'og:description');
  const bestDesc = ogDesc.length > metaDesc.length ? ogDesc : metaDesc;
  if (title) facts.push(`Live page title: ${title}`);
  if (bestDesc && bestDesc.length >= 15) facts.push(`Live page description: ${bestDesc}`);

  const headings: string[] = [];
  for (const m of html.matchAll(/<h[1-4][^>]*>([\s\S]{1,180}?)<\/h[1-4]>/gi)) {
    const clean = stripHtml(m[1]!);
    if (clean.length >= 4 && !headings.includes(clean)) headings.push(clean);
    if (headings.length >= 5) break;
  }
  if (headings.length) facts.push(`Live page headings: ${headings.join(' | ')}`);

  const excerpts: string[] = [];
  for (const m of html.matchAll(/<p[^>]*>([\s\S]{35,380}?)<\/p>/gi)) {
    const clean = stripHtml(m[1]!);
    if (clean.length >= 35 && !excerpts.includes(clean)) excerpts.push(clean);
    if (excerpts.length >= 3) break;
  }
  for (const e of excerpts) facts.push(`Live excerpt: ${e}`);

  // When a page is JS/interactive (few <p> tags), extract buttons, list items, visible body snippet, and scale!
  let scriptChars = 0;
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    scriptChars += (m[1] || '').length;
  }
  if (excerpts.length < 2 || scriptChars > 4000) {
    const kb = Math.max(1, Math.round(html.length / 1024));
    if (scriptChars > 4000) {
      facts.push(
        `Technical footprint: Interactive client-side web application (${kb} KB page with ${Math.round(scriptChars / 1024)} KB of inline JavaScript driving dynamic UI and interactive states — NOT a static or empty page).`,
      );
    }
    const buttons: string[] = [];
    for (const m of html.matchAll(/<button[^>]*>([\s\S]{1,80}?)<\/button>/gi)) {
      const clean = stripHtml(m[1]!);
      if (clean.length >= 2 && clean.length <= 50 && !buttons.includes(clean)) buttons.push(clean);
      if (buttons.length >= 6) break;
    }
    if (buttons.length) facts.push(`Interactive controls on page: ${buttons.join(', ')}`);

    if (excerpts.length === 0) {
      const bodyM = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
      const visible = stripHtml(bodyM ? bodyM[1]! : html);
      if (visible.length >= 40) {
        facts.push(`Visible page text sample: ${visible.slice(0, 320)}`);
      }
    }
  }

  // Silence unused param lint while keeping signature clear for future per-URL rules
  void url;
  return facts;
}

interface RegistrySite {
  id: string;
  title: string;
  url: string;
  host: string;
  section: string;
  tag: string;
  desc?: { line?: string; card?: string; long?: string };
}

interface V8BSideEntry {
  id: string;
  title: string;
  url: string;
  host: string;
  desc: string;
}

interface OmarchyCatalogItem {
  id: string;
  slug: string;
  name: string;
  kind: 'plugin' | 'tool' | 'theme';
  family: string;
  tagline: string;
  description: string;
  repo: string;
  repoUrl: string;
  language: string;
  stars: number;
  status: string;
  version: string;
}

function shuffleStrings(arr: string[]): string[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

type ExhaustiveDeckName = 'sites' | 'v8' | 'github' | 'spotlights' | 'portal';

interface ExhaustiveDeckBucket {
  lap: number;
  remaining: string[];
}

interface ExhaustiveDecksState {
  cycle: number;
  newsMixTurn: number;
  decks: Record<ExhaustiveDeckName, ExhaustiveDeckBucket>;
}

const EXHAUSTIVE_DECKS_FILE = join(process.env.NIXFM_STATE_DIR || '/var/lib/nixfm', 'exhaustive-decks.json');

export class UniverseHarvester {
  private seenIds = new Set<string>();
  private seenSpots = new Set<string>();
  private cooldowns: Record<string, number> = {};
  private cooldownsLoaded = false;
  private omarchyCatalog: OmarchyCatalogItem[] = [];
  private omarchyCatalogAt = 0;
  private omarchyDeck: string[] = [];
  private omarchyDeckLap = 1;
  private omarchyDeckLoaded = false;
  private decksLoaded = false;
  private decksState: ExhaustiveDecksState = {
    cycle: 0,
    newsMixTurn: 0,
    decks: {
      sites: { lap: 1, remaining: [] },
      v8: { lap: 1, remaining: [] },
      github: { lap: 1, remaining: [] },
      spotlights: { lap: 1, remaining: [] },
      portal: { lap: 1, remaining: [] },
    },
  };
  private registryCache: RegistrySite[] = [];
  private registryAt = 0;
  private bSideCache: V8BSideEntry[] = [];
  private bSideAt = 0;
  private ghCache: TopicBrief[] = [];
  private ghAt = 0;
  private lastCogMeshAt = 0;
  private lastAiWatchAt = 0;
  private aiWatchSlice = 0;
  private cycle = 0;
  private splitTurn = 0;
  private newsMixTurn = 0;
  private newsHarvester = new RealNewsHarvester();
  private omarchyNewsHarvester = new OmarchyNewsHarvester();
  private githubTrendingHarvester = new GithubTrendingHarvester(STATE_DIR);
  private communityPulse = new CommunityPulseHarvester();

  private async ensureDecksLoaded() {
    if (this.decksLoaded) return;
    this.decksLoaded = true;
    try {
      const parsed = JSON.parse(await readFile(EXHAUSTIVE_DECKS_FILE, 'utf8')) as Partial<ExhaustiveDecksState>;
      if (typeof parsed.cycle === 'number' && Number.isFinite(parsed.cycle)) this.cycle = parsed.cycle;
      if (typeof parsed.newsMixTurn === 'number' && Number.isFinite(parsed.newsMixTurn)) this.newsMixTurn = parsed.newsMixTurn;
      if (parsed.decks && typeof parsed.decks === 'object') {
        for (const name of ['sites', 'v8', 'github', 'spotlights', 'portal'] as ExhaustiveDeckName[]) {
          const b = parsed.decks[name];
          if (b && Array.isArray(b.remaining)) {
            this.decksState.decks[name] = {
              lap: typeof b.lap === 'number' && b.lap >= 1 ? b.lap : 1,
              remaining: b.remaining.filter((x) => typeof x === 'string'),
            };
          }
        }
      }
    } catch {}
  }

  private async saveDecksState() {
    this.decksState.cycle = this.cycle;
    this.decksState.newsMixTurn = this.newsMixTurn;
    await writeFileAtomic(EXHAUSTIVE_DECKS_FILE, JSON.stringify(this.decksState, null, 2)).catch(() => {});
  }

  // Strictly deal EVERY item in a catalog before ANY item repeats (persisted across restarts!).
  private async drawExhaustive<T>(
    deckName: ExhaustiveDeckName,
    items: T[],
    getId: (item: T) => string,
  ): Promise<T | null> {
    if (!items.length) return null;
    await this.ensureDecksLoaded();
    const byId = new Map(items.map((it) => [getId(it), it]));
    const bucket = this.decksState.decks[deckName];

    // Drop stale IDs no longer in the live catalog
    bucket.remaining = bucket.remaining.filter((id) => byId.has(id));

    // ONLY start a fresh shuffled lap when 100% of remaining items have been covered (remaining.length === 0)!
    if (bucket.remaining.length === 0) {
      const allIds = [...byId.keys()];
      bucket.remaining = shuffleStrings(allIds);
      bucket.lap = (bucket.lap || 0) + 1;
      console.log(`[harvester] ${deckName} exhaustive deck reset -> lap ${bucket.lap} (${bucket.remaining.length} items)`);
    }

    const pickedId = bucket.remaining.shift()!;
    await this.saveDecksState();
    return byId.get(pickedId) || null;
  }

  private async ensureCooldownsLoaded() {
    if (this.cooldownsLoaded) return;
    this.cooldownsLoaded = true;
    try {
      const raw = JSON.parse(await readFile(COOLDOWN_FILE, 'utf8')) as Record<string, number>;
      if (raw && typeof raw === 'object') {
        this.cooldowns = raw;
        const cmTs = raw['meta:last-cogmesh'] || raw['app:cognition-mesh'];
        if (typeof cmTs === 'number') {
          this.lastCogMeshAt = cmTs;
        }
        const awTs = raw['meta:last-aiwatch'] || raw['site:aiwatch'];
        if (typeof awTs === 'number') {
          this.lastAiWatchAt = awTs;
        }
        if (typeof raw['meta:split-turn'] === 'number') {
          this.splitTurn = raw['meta:split-turn'];
        }
      }
    } catch {}
    if (!this.lastCogMeshAt) {
      // Wait a full hour before firing Cognition Mesh rather than bursting on every service restart
      this.lastCogMeshAt = Date.now();
      this.cooldowns['meta:last-cogmesh'] = this.lastCogMeshAt;
      try {
        await writeFileAtomic(COOLDOWN_FILE, JSON.stringify(this.cooldowns, null, 2));
      } catch {}
    }
  }

  private omarchyItemKeys(p: OmarchyCatalogItem): string[] {
    const keys = new Set<string>([
      `app:${p.slug.toLowerCase()}`,
      `app:${compactAppKey(p.slug)}`,
      `app:${compactAppKey(p.name)}`,
      `app:${hyphenAppKey(p.name)}`,
    ]);
    if (p.repo) {
      const rName = p.repo.split('/').pop()?.toLowerCase();
      if (rName) {
        keys.add(`app:${rName}`);
        keys.add(`app:${compactAppKey(rName)}`);
        keys.add(`app:${hyphenAppKey(rName)}`);
      }
    }
    return [...keys];
  }

  private isOmarchyItemOnCooldown(p: OmarchyCatalogItem, now = Date.now()): boolean {
    for (const k of this.omarchyItemKeys(p)) {
      const last = this.cooldowns[k];
      if (last && now - last < TOPIC_COOLDOWN_MS) return true;
    }
    return false;
  }

  private isOnCooldown(
    topic: Pick<TopicBrief, 'id' | 'title' | 'sourceLabel'> & { sourceUrl?: string; facts?: string[] },
  ): boolean {
    const now = Date.now();
    for (const k of extractSubjectKeys(topic)) {
      const last = this.cooldowns[k];
      if (last && now - last < TOPIC_COOLDOWN_MS) return true;
    }
    // Also cross-check against every synced omarchy.nixfred.com app so GitHub/portal/spotlight slots
    // NEVER repeat any app that aired in an omarchy.nixfred.com mix within the last 60 minutes!
    if (this.omarchyCatalog.length) {
      const hay = `${topic.id} ${topic.title} ${topic.sourceLabel} ${topic.sourceUrl || ''} ${topic.id.startsWith('app-') ? (topic.facts || []).join(' ') : ''}`.toLowerCase();
      for (const p of this.omarchyCatalog) {
        if (!this.isOmarchyItemOnCooldown(p, now)) continue;
        const repoLeaf = p.repo ? p.repo.split('/').pop()!.toLowerCase() : '';
        const nameLower = p.name.toLowerCase();
        if (
          (nameLower.length >= 4 && new RegExp(`\\b${nameLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hay))
          || (repoLeaf.length >= 4 && hay.includes(repoLeaf))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private lastAiredAt(
    topic: Pick<TopicBrief, 'id' | 'title' | 'sourceLabel'> & { sourceUrl?: string; facts?: string[] },
  ): number {
    let latest = 0;
    for (const k of extractSubjectKeys(topic)) {
      const ts = this.cooldowns[k];
      if (ts && ts > latest) latest = ts;
    }
    return latest;
  }

  private lastOmarchyItemAiredAt(p: OmarchyCatalogItem): number {
    let latest = 0;
    for (const k of this.omarchyItemKeys(p)) {
      const ts = this.cooldowns[k];
      if (ts && ts > latest) latest = ts;
    }
    return latest;
  }

  // Strictly pick from NEVER-AIRED items first (lastAired === 0), then oldest-aired tier (oldest 20%),
  // never touching anything inside the 4-hour hard cooldown. Survives every restart via topic-cooldowns.json!
  private pickLeastRecentlyAired<T>(
    items: T[],
    toKeyObj: (item: T) => Pick<TopicBrief, 'id' | 'title' | 'sourceLabel'> & { sourceUrl?: string; facts?: string[] },
  ): T | null {
    const eligible = items.filter((item) => !this.isOnCooldown(toKeyObj(item)));
    if (!eligible.length) return null;
    const scored = eligible.map((item) => ({ item, last: this.lastAiredAt(toKeyObj(item)) }));
    const neverAired = scored.filter((s) => s.last === 0);
    if (neverAired.length) {
      return neverAired[Math.floor(Math.random() * neverAired.length)]!.item;
    }
    scored.sort((a, b) => a.last - b.last);
    const oldestTier = scored.slice(0, Math.max(1, Math.min(4, Math.ceil(scored.length * 0.25))));
    return oldestTier[Math.floor(Math.random() * oldestTier.length)]!.item;
  }

  private async markUsed(topic: TopicBrief): Promise<TopicBrief> {
    const now = Date.now();
    const usedKeys = new Set(extractSubjectKeys(topic));
    for (const k of usedKeys) {
      this.cooldowns[k] = now;
    }
    // Cross-deck dedupe: if an app/site aired in ANY slot, remove matching IDs from omarchyDeck AND
    // all other exhaustive decks so the same app NEVER airs twice in the same full-catalog pass!
    if (this.omarchyCatalog.length && this.omarchyDeck.length) {
      const prevLen = this.omarchyDeck.length;
      const byId = new Map(this.omarchyCatalog.map((c) => [c.id, c]));
      this.omarchyDeck = this.omarchyDeck.filter((id) => {
        const item = byId.get(id);
        if (!item) return false;
        return !this.omarchyItemKeys(item).some((k) => usedKeys.has(k));
      });
      if (this.omarchyDeck.length !== prevLen) {
        await this.saveOmarchyDeck(this.omarchyCatalog.length);
      }
    }
    if (this.decksLoaded) {
      let pruned = false;
      const compactUsed = new Set(
        [...usedKeys].map((k) => k.replace(/^(?:app|site|host|v8|repo):/, '').replace(/[^a-z0-9]/g, '')).filter((k) => k.length >= 4),
      );
      for (const name of ['sites', 'v8', 'github', 'spotlights', 'portal'] as ExhaustiveDeckName[]) {
        const b = this.decksState.decks[name];
        const before = b.remaining.length;
        b.remaining = b.remaining.filter((id) => {
          const norm = id.replace(/^(?:site|v8|gh-repo|app|portal):/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (norm.length >= 4 && compactUsed.has(norm)) return false;
          return true;
        });
        if (b.remaining.length !== before) pruned = true;
      }
      if (pruned) await this.saveDecksState();
    }
    if (topic.kind === 'cogmesh') {
      this.lastCogMeshAt = now;
      this.cooldowns['meta:last-cogmesh'] = now;
    }
    if (topic.id.startsWith('aiwatch-signal')) {
      this.lastAiWatchAt = now;
      this.cooldowns['meta:last-aiwatch'] = now;
    }
    // Keep 24h of aired history so unplayed apps/sites ALWAYS beat recently aired ones across restarts
    for (const [k, ts] of Object.entries(this.cooldowns)) {
      if (k !== 'meta:last-cogmesh' && k !== 'meta:last-aiwatch' && k !== 'meta:split-turn' && now - ts > HISTORY_RETENTION_MS) {
        delete this.cooldowns[k];
      }
    }
    this.cooldowns['meta:split-turn'] = this.splitTurn;
    try {
      await writeFileAtomic(COOLDOWN_FILE, JSON.stringify(this.cooldowns, null, 2));
    } catch {}
    for (const set of [this.seenIds, this.seenSpots]) {
      while (set.size > 400) set.delete(set.values().next().value as string);
    }
    return { ...topic, facts: topic.facts.map(scrubPriceFacts), angle: scrubPriceFacts(topic.angle) };
  }

  // Brand-New 24/7 Mix (Fred 2026-11-30):
  // - 67% (2 of every 3 talks) = Fresh Infinite Wire: 50% Omarchy News (X + Upstream Releases +
  //   Community Repos) / 50% General Tech, Linux & AI Wire (7 rotating infinite feeds: The Register,
  //   Phoronix, Hacker News, Lobste.rs, Ars Technica, LWN.net, Simon Willison) with 7-day strict dedupe.
  //   When Omarchy daily news is caught up, slots spill straight into the 7-feed infinite wire so
  //   nothing ever repeats.
  // - 33% (1 of every 3 talks) = Exhaustive Zero-Repeat Nix Universe Decks (18-hour hard cooldown,
  //   every Omarchy app, every nixfred.com portal site, every v8 B-Side, every GitHub app).
  async nextLiveHeadlineForHotTake(): Promise<{ title: string; summary: string; url: string; feed: string } | null> {
    const topic = await this.newsHarvester.nextRealNewsTopic().catch(() => null);
    if (!topic) return null;
    const cleanTitle = topic.title.replace(/^Tech News \([^)]+\):\s*/i, '').trim();
    const summaryBits = topic.facts
      .filter((f) => f.startsWith('Summary:') || f.startsWith('From the article:'))
      .slice(0, 2)
      .map((f) => f.replace(/^(Summary|From the article):\s*/i, '').trim())
      .join(' ');
    return {
      title: cleanTitle,
      summary: summaryBits || topic.subtitle,
      url: topic.sourceUrl,
      feed: topic.sourceLabel,
    };
  }

  // Poll votes steer the Linux desk. Even if every reader is down a
  // studio slot never falls back to general news or an old programme.
  async nextStudioTopic(turn: number, fresh: (t:TopicBrief) => boolean = () => true,
                        vote?: 'omarchy' | 'ai' | 'nix'): Promise<TopicBrief | null> {
    await this.ensureCooldownsLoaded();
    await this.ensureDecksLoaded();
    await this.loadOmarchyCatalog();
    const pick = {
      project: () => this.nextOmarchyCatalogSegment(true),
      community: () => this.omarchyNewsHarvester.nextOmarchyNewsTopic(true),
      linux: () => this.newsHarvester.nextLinuxTopic(),
      desktop: () => this.communityPulse.nextDesktopChange(fresh, vote),
    };
    const first = vote === 'omarchy' ? 'community' : vote ? 'desktop' : studioSlot(turn);
    const order = new Set<keyof typeof pick>([first, first === 'linux' ? 'desktop' : 'project',
      'project', 'community', 'linux', 'desktop']);
    for (const key of order) {
      const topic = await pick[key]().catch(() => null);
      if (!topic || !fresh(topic)) continue;
      if (key === 'linux' && !linuxSubject([topic.title, ...topic.facts].join(' '))) continue;
      console.log('[studio] selected', key, topic.id);
      return this.markUsed(topic);
    }
    return null;
  }

  async nextTopic(preferredCategory?: 'omarchy' | 'ai' | 'nix'): Promise<TopicBrief> {
    await this.ensureCooldownsLoaded();
    await this.ensureDecksLoaded();
    await this.loadOmarchyCatalog();

    // Honor listener studio poll votes directly when listeners voted for a theme!
    if (preferredCategory === 'omarchy') {
      const omNews = await this.omarchyNewsHarvester.nextOmarchyNewsTopic().catch(() => null);
      if (omNews) return await this.markUsed(omNews);
      const om = await this.nextOmarchyCatalogSegment();
      if (om) return await this.markUsed(om);
    } else if (preferredCategory === 'ai') {
      const ai = await this.nextAiWatchTopic().catch(() => null);
      if (ai) return await this.markUsed(ai);
      const news = await this.newsHarvester.nextRealNewsTopic();
      if (news) return await this.markUsed(news);
    } else if (preferredCategory === 'nix') {
      const site = await this.nextPortalRegistrySite();
      if (site) return await this.markUsed(site);
      const v8 = await this.nextV8BSideTopic();
      if (v8) return await this.markUsed(v8);
    }

    this.splitTurn += 1;
    // 2 out of every 3 talks (67%) are brand-new live news & community wire!
    const isNewsSlot = this.splitTurn % 3 !== 0;
    if (isNewsSlot) {
      this.newsMixTurn += 1;
      await this.saveDecksState();
      // 3-way fresh live news mix:
      // - slot 1: Omarchy Ecosystem News (PRs, Releases, Community Repos)
      // - slot 2: Daily Top 3 Trending GitHub Repos (github.com/trending, spills to 7-feed wire once all 3 air today)
      // - slot 0: 7-Feed Infinite Tech, Linux & AI Wire (The Register, Phoronix, HN, Lobste.rs, Ars, LWN, Simon Willison)
      const newsMod = this.newsMixTurn % 3;
      if (newsMod === 1) {
        const omTopic = await this.omarchyNewsHarvester.nextOmarchyNewsTopic().catch(() => null);
        if (omTopic) {
          return await this.markUsed(omTopic);
        }
      } else if (newsMod === 2) {
        const trendTopic = await this.githubTrendingHarvester.nextTrendingTopic().catch(() => null);
        if (trendTopic) {
          return await this.markUsed(trendTopic);
        }
      }
      const newsTopic = await this.newsHarvester.nextRealNewsTopic();
      if (newsTopic) {
        return await this.markUsed(newsTopic);
      }
      console.warn('[harvester] news feeds unavailable/exhausted — falling back to Nix Universe for this slot');
    }

    const now = Date.now();
    // Every 4 hours (on Nix Universe slots): push aiwatch.nixfred.com (AI Signal) with fresh live daily intelligence!
    if (now - this.lastAiWatchAt >= AIWATCH_COOLDOWN_MS) {
      this.lastAiWatchAt = now;
      return await this.markUsed(await this.nextAiWatchTopic());
    }
    if (now - this.lastCogMeshAt >= COGMESH_COOLDOWN_MS) {
      this.lastCogMeshAt = now;
      return await this.markUsed(await this.nextCogMeshTopic());
    }

    this.cycle++;
    await this.saveDecksState();
    const slot = this.cycle % 5;
    const lap = Math.floor(this.cycle / 5);

    const tryPick = async (): Promise<TopicBrief | null> => {
      // Slots 1 and 3 = 40% omarchy.nixfred.com exhaustive multi-app deck (ZERO repeats until all 55 air!)
      if (slot === 1 || slot === 3) return await this.nextOmarchyCatalogSegment();
      // Slot 2 = Exhaustive nixfred.com/sites.json deck (ZERO repeats until all 80+ sites air!)
      if (slot === 2) return await this.nextPortalRegistrySite();
      // Slot 4 = Exhaustive nixfred.com/v8/ B-Side deck (ZERO repeats until all B-Sides air!)
      if (slot === 4) return await this.nextV8BSideTopic();
      // Slot 0 = Exhaustive real apps, GitHub repos & Portal/NixNet
      if (lap % 3 === 0) return await this.pickFromExhaustive('spotlights', APP_SPOTLIGHTS);
      if (lap % 3 === 1) return await this.fetchLiveGithubTopic();
      return await this.pickFromExhaustive('portal', PORTAL_AND_NIXNET);
    };

    const chosen = await tryPick();
    if (chosen) return await this.markUsed(chosen);

    const fallbacks: Array<() => Promise<TopicBrief | null>> = [
      () => this.nextOmarchyCatalogSegment(),
      () => this.nextV8BSideTopic(),
      () => this.nextPortalRegistrySite(),
      () => this.fetchLiveGithubTopic(true),
      () => this.pickFromExhaustive('spotlights', APP_SPOTLIGHTS),
      () => this.pickFromExhaustive('portal', PORTAL_AND_NIXNET),
    ];
    for (const fn of fallbacks) {
      const f = await fn();
      if (f) return await this.markUsed(f);
    }
    return await this.markUsed(APP_SPOTLIGHTS[Math.floor(Math.random() * APP_SPOTLIGHTS.length)]!);
  }

  private async loadOmarchyCatalog(): Promise<OmarchyCatalogItem[]> {
    const now = Date.now();
    if (this.omarchyCatalog.length && now - this.omarchyCatalogAt < 30 * 60_000) {
      return this.omarchyCatalog;
    }
    try {
      const res = await fetch('https://omarchy.nixfred.com/data.json', {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.omarchyCatalog;
      const data = (await res.json()) as { plugins?: any[]; tools?: any[]; themes?: any[] };
      const items: OmarchyCatalogItem[] = [];
      const blockedRe = /(nixfredos|vibeforge|easi\.run|xnulinux|asknix|nutanix)/i;
      const seen = new Set<string>();

      const ingest = (arr: any[] | undefined, kind: 'plugin' | 'tool' | 'theme') => {
        for (const x of Array.isArray(arr) ? arr : []) {
          if (!x?.name || x.archived || x.fork_of) continue;
          const repo = String(x.repo || '');
          if (blockedRe.test(`${x.name} ${repo}`)) continue;
          const slug = String(x.slug || x.id || x.name)
            .toLowerCase()
            .replace(/^nixfred\./, '')
            .replace(/[^a-z0-9._-]+/g, '-');
          if (!slug || seen.has(slug)) continue;
          const tagline = String(x.tagline || '').trim();
          const desc = String(x.description || '').trim();
          if (!tagline && !desc) continue;
          seen.add(slug);
          items.push({
            id: `omarchy:${slug}`,
            slug,
            name: String(x.name).trim(),
            kind,
            family: String(x.family || kind),
            tagline,
            description: desc,
            repo,
            repoUrl: String(x.repo_url || (repo ? `https://github.com/${repo}` : 'https://omarchy.nixfred.com/')),
            language: String(x.language || ''),
            stars: Number(x.stars || 0),
            status: String(x.status || ''),
            version: String(x.version || ''),
          });
        }
      };

      ingest(data.plugins, 'plugin');
      ingest(data.tools, 'tool');
      ingest(data.themes, 'theme');

      if (items.length) {
        this.omarchyCatalog = items;
        this.omarchyCatalogAt = now;
        console.log(`[harvester] synced ${items.length} real original apps/plugins from omarchy.nixfred.com/data.json`);
      }
    } catch {}
    return this.omarchyCatalog;
  }

  private async ensureOmarchyDeckLoaded(catalog: OmarchyCatalogItem[]) {
    const validIds = new Set(catalog.map((c) => c.id));
    if (!this.omarchyDeckLoaded) {
      this.omarchyDeckLoaded = true;
      try {
        const saved = JSON.parse(await readFile(OMARCHY_DECK_FILE, 'utf8')) as {
          remaining?: string[];
          lap?: number;
        };
        if (Array.isArray(saved.remaining)) {
          this.omarchyDeck = saved.remaining.filter((id) => validIds.has(id));
        }
        if (typeof saved.lap === 'number' && saved.lap >= 1) {
          this.omarchyDeckLap = saved.lap;
        }
      } catch {}
    }
    // Also remove any stale IDs no longer in catalog
    this.omarchyDeck = this.omarchyDeck.filter((id) => validIds.has(id));
  }

  private async saveOmarchyDeck(totalCount: number) {
    try {
      await writeFileAtomic(
        OMARCHY_DECK_FILE,
        JSON.stringify(
          {
            lap: this.omarchyDeckLap,
            totalCount,
            remainingCount: this.omarchyDeck.length,
            remaining: this.omarchyDeck,
          },
          null,
          2,
        ),
      );
    } catch {}
  }

  private buildFreshOmarchyDeck(catalog: OmarchyCatalogItem[]): string[] {
    // Strictly deal NEVER-AIRED apps first (shuffled), then OLDEST-AIRED apps (shuffled)
    const never = catalog.filter((c) => this.lastOmarchyItemAiredAt(c) === 0).map((c) => c.id);
    const earlier = catalog
      .filter((c) => this.lastOmarchyItemAiredAt(c) > 0)
      .sort((a, b) => this.lastOmarchyItemAiredAt(a) - this.lastOmarchyItemAiredAt(b))
      .map((c) => c.id);
    return [...shuffleStrings(never), ...earlier];
  }

  private async nextOmarchyCatalogSegment(single = false): Promise<TopicBrief | null> {
    const catalog = await this.loadOmarchyCatalog();
    if (!catalog.length) return null;
    await this.ensureOmarchyDeckLoaded(catalog);

    const byId = new Map(catalog.map((c) => [c.id, c]));
    const now = Date.now();

    // STRICT EXHAUSTIVE INVARIANT: NEVER refill or start a new lap until 100% of remaining apps have aired (length === 0)!
    if (this.omarchyDeck.length === 0) {
      this.omarchyDeck = shuffleStrings(catalog.map((c) => c.id));
      this.omarchyDeckLap += 1;
      console.log(`[harvester] omarchy.nixfred.com exhaustive deck completed -> starting lap ${this.omarchyDeckLap} (${this.omarchyDeck.length} apps)`);
    }

    // Deal strictly from the front of the remaining exhaustive deck (2-4 apps, or final 1 app to finish 55/55 cleanly!)
    const desiredCount = single ? 1 : Math.min(this.omarchyDeck.length, 2 + Math.floor(Math.random() * 3));
    const picks: OmarchyCatalogItem[] = [];
    const pickedIds = new Set<string>();
    for (const id of this.omarchyDeck) {
      if (picks.length >= desiredCount) break;
      const item = byId.get(id);
      if (!item || pickedIds.has(id)) continue;
      if (single && this.isOmarchyItemOnCooldown(item, now)) continue;
      picks.push(item);
      pickedIds.add(id);
    }
    if (!picks.length) return null;

    this.omarchyDeck = this.omarchyDeck.filter((id) => !pickedIds.has(id));
    await this.saveOmarchyDeck(catalog.length);

    // Register EVERY canonical alias of each picked app in the persisted 24h history + 4h cooldown map
    for (const p of picks) {
      for (const k of this.omarchyItemKeys(p)) {
        this.cooldowns[k] = now;
      }
    }

    const names = picks.map((p) => p.name);
    const titleList =
      names.length === 1
        ? names[0]!
        : names.length === 2
          ? `${names[0]} & ${names[1]}`
          : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;

    const facts: string[] = [
      `All ${picks.length} of these real open-source Omarchy plugins and desktop tools live in Fred Nix's public catalogue at omarchy.nixfred.com (${catalog.length} original projects total; ${this.omarchyDeck.length} still untouched in this full-catalogue pass).`,
    ];
    for (const p of picks) {
      const details = [
        `${p.name} (${p.kind}, family: ${p.family}${p.language ? `, ${p.language}` : ''}${p.version ? `, v${p.version}` : ''}${p.stars ? `, ${p.stars} stars` : ''}) at ${p.repo ? `github.com/${p.repo}` : 'omarchy.nixfred.com'}`,
        p.tagline ? `Tagline: ${p.tagline}` : '',
        p.description ? `What it actually does: ${p.description}` : '',
        p.slug.toLowerCase() === 'shepr'
          ? 'CRITICAL TECHNICAL ACCURACY: Shepr is strictly a mobile web interface to herdr (a terminal/coding-agent session manager) for controlling running agents from an iPhone — it is NOT an Ollama manager and NOT an LLM manager!'
          : '',
      ]
        .filter(Boolean)
        .join(' — ');
      facts.push(details);
    }

    if (single) {
      const project = picks[0]!;
      return {
        id: project.id, kind: 'app-spotlight', title: 'Omarchy / ' + project.name,
        subtitle: 'Linux desktop · ' + project.family,
        sourceUrl: project.repoUrl, sourceLabel: project.repo || 'omarchy.nixfred.com',
        facts: ['An Omarchy desktop project by Nix.', ...facts.slice(1),
          ...(project.status ? ['Catalogue status: ' + project.status] : [])],
        angle: 'What specific desktop problem does ' + project.name + ' solve, and when would you use it?',
      };
    }

    const primaryRepoUrl =
      picks.length === 1 && picks[0]?.repo ? `https://github.com/${picks[0].repo}` : 'https://omarchy.nixfred.com/';
    const primaryRepoLabel =
      picks.length === 1 && picks[0]?.repo ? `github.com/${picks[0].repo}` : 'omarchy.nixfred.com';

    return {
      id: `omarchy-mix:${picks.map((p) => p.slug).join('+')}`,
      kind: 'app-spotlight',
      title: `omarchy.nixfred.com Mix: ${titleList}`,
      subtitle: `${picks.length} Real Omarchy Apps (${catalog.length - this.omarchyDeck.length}/${catalog.length} covered in catalogue pass)`,
      sourceUrl: primaryRepoUrl,
      sourceLabel: primaryRepoLabel,
      facts,
      angle: `Spotlight ALL ${picks.length} real apps from omarchy.nixfred.com (${titleList}) in one lively 3-to-4-minute segment — give each app real technical airtime on what problem it solves on an Omarchy desktop, stick 100% strictly to the verified descriptions provided, and point listeners to omarchy.nixfred.com!`,
    };
  }

  nextCommercial(): CommercialBrief {
    let pool = COMMERCIAL_SPOTS.filter((s) => !this.seenSpots.has(s.id));
    if (!pool.length) {
      this.seenSpots.clear();
      pool = COMMERCIAL_SPOTS;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)]!;
    this.seenSpots.add(pick.id);
    return pick;
  }

  private pickFrom(list: TopicBrief[]): TopicBrief | null {
    const pick = this.pickLeastRecentlyAired(list, (i) => i);
    if (pick) this.seenIds.add(pick.id);
    return pick;
  }

  private async pickFromExhaustive(deckName: ExhaustiveDeckName, list: TopicBrief[]): Promise<TopicBrief | null> {
    const pick = await this.drawExhaustive(deckName, list, (i) => i.id);
    if (pick) this.seenIds.add(pick.id);
    return pick;
  }

  private async nextAiWatchTopic(): Promise<TopicBrief> {
    const facts: string[] = [
      'AI Signal (aiwatch.nixfred.com) is Fred Nix’s live daily AI intelligence briefing — synthesizing 10 top AI experts every day at 6 PM Eastern with signal scoring, executive takeaways, and strategic drift detection so builders separate what actually moved in AI today from social media noise.',
    ];
    try {
      const res = await fetch('https://aiwatch.nixfred.com/', {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const rawHtml = (await res.text()).replace(/<(script|style|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
        const scrub = (t: string) =>
          t
            .replace(/\$[\d,]+(?:\.\d+)?(?:\s*\/?\s*(?:hr|hour|mo|month|k|K))?/g, 'top-tier rates')
            .replace(/\bBlueAlly\b/gi, 'enterprise')
            .replace(/\s+/g, ' ')
            .trim();
        for (const m of rawHtml.matchAll(/<h2[^>]*>([\s\S]{15,360}?)<\/h2>/gi)) {
          const clean = scrub(stripHtml(m[1]!));
          if (clean.length >= 25 && /thesis|signal/i.test(clean)) {
            facts.push(`Live from aiwatch.nixfred.com: ${clean}`);
            break;
          }
        }
        const bullets: string[] = [];
        for (const m of rawHtml.matchAll(/<li[^>]*>([\s\S]{30,380}?)<\/li>/gi)) {
          const clean = scrub(stripHtml(m[1]!));
          if (clean.length >= 35 && !bullets.includes(clean)) bullets.push(clean);
        }
        if (bullets.length) {
          // Rotate through different live bullets each 30-minute push so every briefing feels fresh!
          const start = (this.aiWatchSlice * 3) % bullets.length;
          this.aiWatchSlice += 1;
          for (let i = 0; i < Math.min(3, bullets.length); i++) {
            facts.push(`Today's Signal Point: ${bullets[(start + i) % bullets.length]!}`);
          }
        }
      }
    } catch {}

    return {
      id: `aiwatch-signal:${Date.now()}`,
      kind: 'portal-website',
      title: 'AI Signal Briefing (aiwatch.nixfred.com)',
      subtitle: 'Daily Expert Synthesis, Signal Scoring & Strategic Drift Detection',
      sourceUrl: 'https://aiwatch.nixfred.com/',
      sourceLabel: 'aiwatch.nixfred.com',
      facts,
      angle: 'Deliver a crisp, smart 30-minute AI Signal update pulling the real live takeaways straight off aiwatch.nixfred.com — unpack why separating true AI signal from hype matters right now and send listeners directly to aiwatch.nixfred.com to read the full daily briefing.',
    };
  }

  private async nextCogMeshTopic(): Promise<TopicBrief> {
    const base = this.pickFrom(COGMESH_TOPICS) || COGMESH_TOPICS[Math.floor(Math.random() * COGMESH_TOPICS.length)]!;
    // Live-check cognitionmesh.ai to pull any fresh headline/section updates
    try {
      const res = await fetch('https://cognitionmesh.ai', {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const html = await res.text();
        const headings: string[] = [];
        for (const m of html.matchAll(/<h[12][^>]*>([\s\S]{1,180}?)<\/h[12]>/gi)) {
          const clean = stripHtml(m[1]!);
          if (clean.length >= 6 && !headings.includes(clean)) headings.push(clean);
          if (headings.length >= 5) break;
        }
        if (headings.length) {
          return {
            ...base,
            facts: [...base.facts, `Live headlines on cognitionmesh.ai right now: ${headings.join(' | ')}`],
          };
        }
      }
    } catch {}
    return base;
  }

  private async loadPortalRegistry(): Promise<RegistrySite[]> {
    const now = Date.now();
    if (this.registryCache.length && now - this.registryAt < 30 * 60_000) {
      return this.registryCache;
    }
    try {
      const res = await fetch('https://nixfred.com/sites.json', {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return this.registryCache;
      const data = (await res.json()) as { sites?: RegistrySite[] };
      const usable = (Array.isArray(data.sites) ? data.sites : []).filter(
        (s) =>
          s.url
          && s.host
          && !EXCLUDED_SITE_IDS.has(s.id)
          && !s.host.includes('nixfredos')
          && !s.host.includes('asknix')
          && !s.host.includes('/links')
          && !s.host.includes('aiwatch')
          && !s.host.includes('cognition-mesh')
          && !s.host.includes('cognitionmesh')
          && !String(s.url).includes('nixfred.com/links')
          && !BLOCKED_BRAND_RE.test(`${s.id} ${s.host} ${s.url} ${s.title} ${s.desc?.card || ''} ${s.desc?.long || ''}`)
          && s.section !== 'Personal',
      );
      if (usable.length) {
        this.registryCache = usable;
        this.registryAt = now;
        console.log(`[harvester] synced ${usable.length} live sites from nixfred.com/sites.json`);
      }
    } catch {}
    return this.registryCache;
  }

  private async nextPortalRegistrySite(): Promise<TopicBrief | null> {
    const sites = await this.loadPortalRegistry();
    if (!sites.length) return null;

    // Strict exhaustive deck across ALL 80+ sites — ZERO repeats until 100% of sites have aired!
    const pick = await this.drawExhaustive('sites', sites, (s) => `site:${s.id}`);
    if (!pick) return null;
    this.seenIds.add(`site:${pick.id}`);

    const facts: string[] = [
      `Featured on the nixfred.com portal (${pick.section} / ${pick.tag}): ${pick.title} at ${pick.host}.`,
    ];
    if (pick.desc?.card) facts.push(`Portal description: ${pick.desc.card}`);
    if (pick.desc?.long && pick.desc.long !== pick.desc.card) facts.push(`Detail: ${pick.desc.long}`);
    for (const vf of getVerifiedSiteFacts(pick.url)) facts.push(vf);

    // Also live-fetch the target page for fresh metadata, headings, excerpts & interactive footprint
    try {
      const res = await fetch(pick.url, {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const html = await res.text();
        for (const pf of extractPageFacts(html, pick.url)) {
          if (!facts.includes(pf)) facts.push(pf);
        }
      }
    } catch {}

    return {
      id: `site:${pick.id}`,
      kind: 'portal-website',
      title: `${pick.title} (${pick.host})`,
      subtitle: `Live from nixfred.com Portal — ${pick.section} · ${pick.tag}`,
      sourceUrl: pick.url,
      sourceLabel: pick.host,
      facts,
      angle: `Spotlight ${pick.title} from the nixfred.com portal, what it actually does for users, and how it fits into Fred's growing universe of apps and websites.`,
    };
  }

  private async loadV8BSides(): Promise<V8BSideEntry[]> {
    const now = Date.now();
    if (this.bSideCache.length && now - this.bSideAt < 30 * 60_000) {
      return this.bSideCache;
    }
    try {
      const res = await fetch('https://nixfred.com/v8/', {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return this.bSideCache;
      const html = await res.text();
      const found: V8BSideEntry[] = [];
      const seen = new Set<string>();
      for (const m of html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
        const inner = m[1]!;
        const hrefM = /href=["'](https?:\/\/[^"']+)["']/i.exec(inner);
        if (!hrefM) continue;
        const url = hrefM[1]!;
        if (B_SIDE_EXCLUDE_RE.test(url) || BLOCKED_BRAND_RE.test(url) || BLOCKED_BRAND_RE.test(inner) || seen.has(url)) continue;
        const host = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
        // Extract link label as title, remaining text as description
        const aTextM = /<a[^>]*>([\s\S]*?)<\/a>/i.exec(inner);
        const title = aTextM ? stripHtml(aTextM[1]!) : host;
        const fullText = stripHtml(inner);
        const desc = fullText
          .replace(title, '')
          .replace(host, '')
          .replace(/^[\s\-—·:]+/, '')
          .trim();
        if (title.length < 2 || desc.length < 20) continue;
        seen.add(url);
        found.push({ id: `v8:${host}`, title, url, host, desc });
      }
      if (found.length) {
        this.bSideCache = found;
        this.bSideAt = now;
        console.log(`[harvester] synced ${found.length} B-Side deep cuts from nixfred.com/v8/`);
      }
    } catch {}
    return this.bSideCache;
  }

  private async nextV8BSideTopic(): Promise<TopicBrief | null> {
    const items = await this.loadV8BSides();
    const pick = await this.drawExhaustive('v8', items, (b) => b.id);
    if (!pick) return null;
    this.seenIds.add(pick.id);

    const facts: string[] = [
      `NIX/FM B-Side Deep Cut from nixfred.com/v8/: "${pick.title}" live at ${pick.host}.`,
      `Creator note from nixfred.com/v8/: ${pick.desc}`,
    ];
    for (const vf of getVerifiedSiteFacts(pick.url)) facts.push(vf);

    try {
      const res = await fetch(pick.url, {
        headers: { 'User-Agent': 'NIX-FM/1.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const html = await res.text();
        for (const pf of extractPageFacts(html, pick.url)) {
          if (!facts.includes(pf)) facts.push(pf);
        }
      }
    } catch {}

    return {
      id: pick.id,
      kind: 'b-side',
      title: `B-Side Deep Cut: ${pick.title} (${pick.host})`,
      subtitle: 'Hidden Gems & Deep Cuts from nixfred.com/v8/',
      sourceUrl: pick.url,
      sourceLabel: `${pick.host} · nixfred.com/v8/`,
      facts,
      angle: `Spin this as a fun NIX/FM B-Side Deep Cut pulled straight from nixfred.com/v8/ — spotlight what makes "${pick.title}" so clever, weird, or technically cool, and why Fred builds wild side-projects alongside enterprise AI infrastructure.`,
    };
  }

  private async fetchLiveGithubTopic(bSideAppsOnly = false): Promise<TopicBrief | null> {
    const now = Date.now();
    if (!this.ghCache.length || now - this.ghAt > 15 * 60_000) {
      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'NIX-FM/1.0',
      };
      const items: TopicBrief[] = [];
      const blockedRe = /(nixfredos|vibeforge|easi\.run|xnulinux|asknix|nutanix)/i;
      try {
        const [evRes, repoRes] = await Promise.all([
          fetch('https://api.github.com/users/nixfred/events/public?per_page=20', { headers, signal: AbortSignal.timeout(6000) }),
          fetch('https://api.github.com/users/nixfred/repos?sort=pushed&per_page=100&type=owner', { headers, signal: AbortSignal.timeout(6000) }),
        ]);

        // Exclude repos already owned by the 55-app omarchy.nixfred.com exhaustive deck so Omarchy apps NEVER double-air!
        const omarchyOwned = new Set<string>();
        for (const p of this.omarchyCatalog) {
          omarchyOwned.add(compactAppKey(p.slug));
          omarchyOwned.add(compactAppKey(p.name));
          if (p.repo) {
            const leaf = p.repo.split('/').pop();
            if (leaf) omarchyOwned.add(compactAppKey(leaf));
          }
        }

        // Build verified allowlist of ONLY Fred's own non-fork, non-archived, non-Omarchy-catalog REAL app repos!
        // Explicitly exclude GitHub profile/meta/Pages repos (like github.com/nixfred/nixfred, which is the
        // GitHub profile README landing page, NOT a standalone app) and static website repos already in sites.json.
        const nonAppRepos = new Set([
          'nixfred',
          'nixfred.github.io',
          'nixfred.com',
          'nixfred.cloud',
          'blip.technology',
          'blamethe.tech',
          'infomarchy.nixfred.com',
          'omarchy.nixfred.com',
          'myowndatacenter.com',
          'buildlarry.com',
          'cognition-mesh.com',
          'cognitionmesh.ai',
          'tools.nixfred.com',
        ]);
        const ownRepoNames = new Set<string>();
        const repos = repoRes.ok ? ((await repoRes.json()) as any[]) : [];
        for (const r of Array.isArray(repos) ? repos : []) {
          if (r.fork || r.archived || !r.name) continue;
          const lowerName = String(r.name).toLowerCase();
          if (blockedRe.test(lowerName) || nonAppRepos.has(lowerName)) continue;
          if (omarchyOwned.has(compactAppKey(lowerName))) continue;
          const desc = String(r.description || '').trim();
          if (/profile\s+readme/i.test(desc)) continue;
          ownRepoNames.add(lowerName);
          if (desc.length <= 20) continue;
          const pushed = String(r.pushed_at || '').slice(0, 10);
          items.push({
            id: `gh-repo:${r.name}:${pushed}`,
            kind: 'b-side',
            title: `Real App B-Side: ${r.name}`,
            subtitle: `${r.language || 'Open Source'} · github.com/nixfred/${r.name} (updated ${pushed})`,
            sourceUrl: r.html_url || `https://github.com/nixfred/${r.name}`,
            sourceLabel: `github.com/nixfred/${r.name}`,
            facts: [
              `REAL public open-source project built by Fred Nix at github.com/nixfred/${r.name} (primary language: ${r.language || 'multi-language'}, ${r.stargazers_count || 0} stars, last updated ${pushed}).`,
              `Verified GitHub description: ${desc}`,
              ...(r.homepage ? [`Homepage: ${r.homepage}`] : []),
              ...(lowerName === 'sigkill'
                ? ['IMPORTANT FACT: SIGKILL (playsigkill.com) is a FULL 3D GRAPHICS native Linux FPS built in Godot 4 + Vulkan (Tron, Matrix, Cyberpunk 3D arenas) — NEVER describe it as text-only or terminal-only!']
                : []),
            ],
            angle: `Spotlight Fred Nix's real open-source project ${r.name} — stick 100% strictly to the verified GitHub description and README facts provided, never invent features or fake app names.`,
          });
        }

        if (evRes.ok) {
          const events = (await evRes.json()) as any[];
          for (const ev of Array.isArray(events) ? events : []) {
            const repo = String(ev?.repo?.name || '').replace(/^nixfred\//, '');
            // Strictly ignore forks or blocked repos!
            if (!ownRepoNames.has(repo.toLowerCase())) continue;
            const date = String(ev?.created_at || '').slice(0, 10);
            if (ev.type === 'ReleaseEvent' && ev.payload?.release) {
              items.push({
                id: `gh-rel:${ev.id}`,
                kind: 'github-live',
                title: `New App Release: ${repo} ${ev.payload.release.tag_name}`,
                subtitle: `Live GitHub Build Wire (${date})`,
                sourceUrl: `https://github.com/nixfred/${repo}`,
                sourceLabel: `github.com/nixfred/${repo}`,
                facts: [
                  `Fresh public GitHub release on github.com/nixfred/${repo} published ${date}.`,
                  `Release tag: ${ev.payload.release.tag_name} — ${ev.payload.release.name || 'latest release'}.`,
                ],
                angle: `Celebrate the fresh release on ${repo} and break down what makes this real app useful.`,
              });
            } else if (ev.type === 'PushEvent' && Array.isArray(ev.payload?.commits) && ev.payload.commits.length) {
              const msgs = ev.payload.commits
                .map((c: any) => String(c.message || '').split('\n')[0].trim())
                .filter((m: string) => m.length > 4)
                .slice(0, 4);
              if (msgs.length) {
                items.push({
                  id: `gh-push:${ev.id}`,
                  kind: 'github-live',
                  title: `Fresh Commits on ${repo}`,
                  subtitle: `Live GitHub Build Wire (${date})`,
                  sourceUrl: `https://github.com/nixfred/${repo}`,
                  sourceLabel: `github.com/nixfred/${repo}`,
                  facts: [
                    `Fresh code pushed to github.com/nixfred/${repo} on ${date}.`,
                    `Recent commit messages: ${msgs.join(' ; ')}`,
                  ],
                  angle: `Read the fresh commits off the wire and talk about how Fred iterates on his real apps in public.`,
                });
              }
            }
          }
        }

        if (items.length) {
          this.ghCache = items;
          this.ghAt = now;
        }
      } catch {}
    }

    if (!this.ghCache.length) return null;
    const base = bSideAppsOnly ? this.ghCache.filter((i) => i.id.startsWith('gh-repo:')) : this.ghCache;
    const pick = await this.drawExhaustive('github', base.length ? base : this.ghCache, (i) => i.id);
    if (!pick) return null;
    this.seenIds.add(pick.id);

    // Enrich picked GitHub repo with real verified facts from its live README.md so hosts never guess!
    const enriched: TopicBrief = { ...pick, facts: [...pick.facts] };
    const repoMatch = /github\.com\/nixfred\/([a-z0-9._-]+)/i.exec(pick.sourceUrl);
    if (repoMatch?.[1]) {
      try {
        const readmeRes = await fetch(`https://raw.githubusercontent.com/nixfred/${repoMatch[1]}/HEAD/README.md`, {
          headers: { 'User-Agent': 'NIX-FM/1.0' },
          signal: AbortSignal.timeout(4000),
        });
        if (readmeRes.ok) {
          const md = await readmeRes.text();
          const cleaned = md
            .replace(/```[\s\S]*?```/g, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/^[#>*\-\s]+/gm, (m) => (m.includes('-') || m.includes('*') ? '- ' : ''))
            .split(/\r?\n/)
            .map((l) => l.replace(/\s+/g, ' ').trim())
            .filter((l) => l.length >= 35 && l.length <= 280 && !/^https?:\/\//i.test(l) && !/badge|shields\.io|license/i.test(l));
          const unique = [...new Set(cleaned)].slice(0, 4);
          for (const line of unique) {
            enriched.facts.push(`From repo README: ${line}`);
          }
        }
      } catch {}
    }
    return enriched;
  }
}
