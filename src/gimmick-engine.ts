// NIX/FM 2.0 Self-Regenerating 10-Gimmick Creative Show Engine
//
// Runs 10 fresh, hilarious, technically grounded station gimmicks per Wave (zero repeats).
// The moment all 10 gimmicks in Wave N have aired, it automatically calls local Ollama (hex)
// with the full retired history + live RGMS host beefs to invent Wave N+1 (10 brand-new,
// deduplicated gimmicks), with a curated reserve wave so regeneration NEVER stalls!

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildHostLorePromptBlock, type LoreMoment, type RetrievedHostMemory } from './cast-lore.ts';
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { pickFreshGraphicCallout, scrubOverusedCrutchesInTurns, type FreshnessEngine } from './freshness-engine.ts';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';
import { buildLiveCruiseUndertonePrompt } from './omarchy-cruise.ts';
import type { HostInfo, SegmentMeta, SpeakerSlot, TranscriptLine } from './producer.ts';
import { cleanDisplay, isPureStageDirection, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import { formatPromptSfxPalette, VALID_SFX_KINDS, type SfxKind } from './sfx-library.ts';

export interface StudioGimmick {
  id: string;
  wave: number;
  slot: number;
  title: string;
  tagline: string;
  format:
    | 'mystery-investigation'
    | 'mock-courtroom'
    | 'persona-swap'
    | 'disaster-roulette'
    | 'hot-seat-debate'
    | 'quiz-show'
    | 'speedrun-showdown'
    | 'studio-tribunal'
    | 'mythbusters'
    | 'comedy-bit';
  premise: string;
  twist: string;
  realTechAnchors: string;
  preferredPair?: [string, string];
  callbackSeed: string;
  artCue: string;
  airedAt?: string;
}

export interface RetiredGimmickRecord {
  wave: number;
  id: string;
  title: string;
  airedAt: string;
  hosts?: string[];
}

export interface GimmickDeckState {
  version: number;
  wave: number;
  talksSinceLast: number;
  everyNTalks: number;
  totalAired: number;
  activeDeck: StudioGimmick[];
  retiredHistory: RetiredGimmickRecord[];
  lastGeneratedAt: string;
  updatedAt: string;
}

export type GimmickLlmFn = (systemPrompt: string, userPrompt: string, maxTokens?: number) => Promise<string>;

export const WAVE_1_GIMMICKS: StudioGimmick[] = [
  {
    id: 'w1-mystery-cat6',
    wave: 1,
    slot: 1,
    title: 'The Mystery Unlabeled Cat6 Cable ("DO NOT UNPLUG - 2019")',
    tagline: 'Live Booth Forensics on Port 14',
    format: 'mystery-investigation',
    premise:
      'Someone spotted a blinking amber Cat6 patch cable taped behind Rack 2 with faded masking tape reading "DO NOT UNPLUG - 2019." Neither host remembers installing it, and they run live network forensics on air arguing whether unplugging it takes down the espresso machine, an ancient backup box, or the entire Atlanta stream.',
    twist:
      'Halfway through tracing it with real commands (lldpctl, arp -an, ethtool -p, tcpdump), they discover it is sending one tiny UDP packet every 60 seconds — and both hosts immediately accuse a third studio host of running a secret side hustle on it.',
    realTechAnchors: 'lldpctl, ethtool -p, tcpdump -i, ARP table lookup, PoE draw readings, managed switch port MAC tables',
    preferredPair: ['Nora', 'Devon'],
    callbackSeed: 'Hosts keep bringing up who actually owns the blinking mystery Cat6 cable on Port 14 behind Rack 2.',
    artCue: 'Glowing amber ethernet patch cable labeled DO NOT UNPLUG behind a dark server rack with glowing diagnostic LEDs',
  },
  {
    id: 'w1-patch-notes-courtroom',
    wave: 1,
    slot: 2,
    title: 'The Patch Notes Courtroom: Software Bloat on Trial',
    tagline: 'Guilty of Shipping 1.4 GB to Display a Text Box',
    format: 'mock-courtroom',
    premise:
      'NIX/FM convenes an emergency mock courtroom right in the studio booth to put real modern software bloat crimes on trial: a 1.4 GB Electron chat app, a printer driver demanding a mandatory cloud login to scan one receipt, and a 400 MB mouse RGB updater running three background daemons.',
    twist:
      'One host acts as ruthless prosecutor while the co-host gets stuck playing the sweating defense attorney trying to argue "shipping an entire Chromium browser inside a calculator builds character" before cracking up and switching sides.',
    realTechAnchors: 'Electron bundled Chromium overhead, RSS memory footprint, systemd background daemons, native Wayland/GTK vs web-wrapper startup latency',
    preferredPair: ['Claire', 'Marcus'],
    callbackSeed: 'Hosts cite the Patch Notes Courtroom verdict whenever a bloated app comes up in tech news.',
    artCue: 'Dramatic dark cyber courtroom gavel resting on a glowing server console with holographic RAM bar charts',
  },
  {
    id: 'w1-booth-body-swap',
    wave: 1,
    slot: 3,
    title: 'Booth Body-Swap Challenge: Walk a Mile in Your Rival\'s Boots',
    tagline: 'Two Feuding Hosts Forced to Argue Each Other\'s Side',
    format: 'persona-swap',
    premise:
      'For one chaotic segment, two rival studio hosts agree to a full personality swap: the grumpy bare-metal crank has to deliver sparkling hyper-optimistic hype for glossy UI animations and synthwave vibes, while the upbeat creative host has to rage about idle wattage, ZFS scrubs, and kernel flags.',
    twist:
      'By turn 8 both hosts are doing hilariously accurate impressions of each other\'s pet peeves until one snaps out of character mid-sentence because defending the other person\'s setup physically hurts.',
    realTechAnchors: 'ZFS scrub schedules, Hyprland compositor blur cost, Wayland frame pacing, local GPU idle watts vs boost clocks',
    preferredPair: ['Devon', 'Maya'],
    callbackSeed: 'Hosts tease whoever broke character first during the Booth Body-Swap Challenge.',
    artCue: 'Split neon studio booth mirror showing two mismatched glowing headphones swapping sides over a mixing desk',
  },
  {
    id: 'w1-prod-disaster-roulette',
    wave: 1,
    slot: 4,
    title: '60-Second Production Disaster Autopsy Roulette',
    tagline: 'Spin the Wheel of Classic Sysadmin Nightmares',
    format: 'disaster-roulette',
    premise:
      'The hosts spin a virtual roulette wheel of real classic production disasters: forgetting the WHERE clause on a live SQL UPDATE, running rsync with an inverted trailing slash, an expired wildcard TLS cert hitting Friday at 4:58 PM, and chmod -R 644 /etc.',
    twist:
      'For each disaster drawn, one host has 20 seconds to lay out the real, technically accurate recovery playbook (WAL point-in-time recovery, rescue shell, certbot/ACME reload) while the co-host grades their panic level and confesses their own worst real-world typo.',
    realTechAnchors: 'SQL transactions & WAL PITR, rsync --dry-run trailing slash semantics, TLS cert chain renewal, init=/bin/sh recovery',
    preferredPair: ['Stuart', 'Larry'],
    callbackSeed: 'Hosts joke about who failed the Production Disaster Roulette recovery timer.',
    artCue: 'Sleek futuristic dark broadcast console with a glowing red emergency wheel and terminal recovery logs',
  },
  {
    id: 'w1-espresso-pid-heist',
    wave: 1,
    slot: 5,
    title: 'The Breakroom Espresso Machine Heist & PID Sabotage',
    tagline: 'Serialized Studio Noir Investigation',
    format: 'mystery-investigation',
    premise:
      'Disaster in the NIX/FM breakroom: somebody reflashed Marcus\'s shiny Bluetooth smart espresso machine overnight so it prints serial debug logs instead of pulling a double shot, AND swapped the regular beans for decaf. The hosts open an official noir investigation live on air.',
    twist:
      'They cross-check journalctl timestamps, suspect motives across the whole 9-host crew (Stuart hated the Wi-Fi app, Claire hated the open BLE GATT characteristic, Larry denies everything with suspicious calm), and pin a prime suspect to the studio board.',
    realTechAnchors: 'ESP32 serial UART flashing, BLE GATT characteristics, PID boiler temperature loop tuning, local MQTT vs cloud IoT',
    preferredPair: ['Marcus', 'Stuart'],
    callbackSeed: 'Hosts keep dropping new suspects and alibis in the ongoing Breakroom Espresso Machine Sabotage.',
    artCue: 'Noir cyberpunk studio espresso machine hooked up to a glowing USB serial logic analyzer with rising steam',
  },
  {
    id: 'w1-unpopular-opinion-hotseat',
    wave: 1,
    slot: 6,
    title: 'Defend the Indefensible: Unpopular Engineering Opinion Hot Seat',
    tagline: '90 Seconds to Defend a Spicy Tech Take Under Fire',
    format: 'hot-seat-debate',
    premise:
      'One host draws a spicy, legitimately defensible contrarian engineering take from the studio hat — "SQLite in WAL mode destroys Postgres for 90% of startups" and "Plain HTML + 80 lines of vanilla JS embarrasses most modern 500 MB React SPAs" — and has to defend it under ruthless cross-examination.',
    twist:
      'The cross-examining host tries to break them with real scaling edge cases (write concurrency, multi-region replication, component state), only to accidentally talk themselves into half-agreeing by the end.',
    realTechAnchors: 'SQLite WAL mode & single-writer locks, Litestream, DOM diffing vs vanilla JS bundle size, HTTP/2 cold-load latency',
    preferredPair: ['Larry', 'Anna'],
    callbackSeed: 'Hosts quote whoever won (or got roasted on) the Unpopular Engineering Opinion Hot Seat.',
    artCue: 'Glowing neon spotlight over a single studio microphone surrounded by dramatic oscilloscope waveforms',
  },
  {
    id: 'w1-too-paranoid-quiz',
    wave: 1,
    slot: 7,
    title: 'Nora\'s "Too Paranoid to Be True" Tech Quiz Show',
    tagline: 'Three Real Documented Horrors and One Fake',
    format: 'quiz-show',
    premise:
      'Nora hosts a rapid-fire game show: she reads three real, 100% documented tech surveillance/DRM absurdities (color laser printers embedding invisible yellow Machine Identification Code tracking dots, smart TVs running Automatic Content Recognition over HDMI inputs, and cars gating heated seats behind recurring subscriptions) mixed with one fake story.',
    twist:
      'Her co-host confidently calls the realest, most documented one "total tinfoil nonsense" — and Nora hits the victory buzzer and reads the actual public technical facts proving she batted 1.000 again.',
    realTechAnchors: 'EFF printer MIC yellow dot grids, smart TV ACR pixel fingerprinting over HDMI, connected-vehicle subscription gating',
    preferredPair: ['Nora', 'Marcus'],
    callbackSeed: 'Hosts bring up Nora\'s quiz score whenever someone claims a corporate privacy practice sounds too crazy to be real.',
    artCue: 'Retro-futuristic dark quiz show podium with glowing emerald TRUE and amber FALSE indicator panels',
  },
  {
    id: 'w1-speedrun-2005-vs-2026',
    wave: 1,
    slot: 8,
    title: 'The 2005 Beige Box vs. 2026 Cloud Laptop Speedrun',
    tagline: 'Stopwatch Showdown on Everyday Tasks',
    format: 'speedrun-showdown',
    premise:
      'The hosts stage a hilarious stopwatch speedrun pitting a humble 2005 offline Linux/PC box against a brand-new 2026 cloud-encumbered laptop on four basic tasks: opening a plain text note, playing a local MP3, printing one page, and launching a calculator.',
    twist:
      'The 2026 laptop has 100x the CPU cores and NVMe throughput yet loses two rounds because of forced account sign-in prompts, telemetry handshakes, and a 380 MB mandatory update before it will open a note.',
    realTechAnchors: 'Cold-start syscall count, NVMe sequential reads vs cloud OAuth roundtrips, local binary startup latency vs web-app hydration',
    preferredPair: ['Vera', 'Devon'],
    callbackSeed: 'Hosts cite the 2005 Beige Box Speedrun whenever modern software takes 6 seconds to open a settings window.',
    artCue: 'Split neon racetrack comparing a classic beige desktop tower against a sleek glowing modern ultrabook with digital stopwatches',
  },
  {
    id: 'w1-thermostat-tribunal',
    wave: 1,
    slot: 9,
    title: 'The 58-Degree Booth Thermostat & Contraband Space Heater Tribunal',
    tagline: 'Emergency Studio Peace Treaty Hearing',
    format: 'studio-tribunal',
    premise:
      'Studio emergency: the server rack loves 58 degrees, Anna showed up in a winter ski parka running 70B LLM loops just for exhaust heat, and somebody smuggled in a contraband space heater that is injecting 60 Hz electrical hum straight into Stuart\'s pristine mic preamps.',
    twist:
      'The hosts try to hammer out a binding booth climate treaty (degrees Fahrenheit vs GPU fan RPM vs mic noise floor) — and the treaty collapses completely in under two minutes over who gets custody of the thermostat PIN.',
    realTechAnchors: '60 Hz AC mains hum & ground loops, thermal throttling thresholds, server intake delta-T, mic preamp noise floor',
    preferredPair: ['Devon', 'Anna'],
    callbackSeed: 'Hosts keep checking the booth temperature and accusing each other of touching the thermostat lockbox.',
    artCue: 'Frost-rimmed glowing digital studio thermostat reading 58F next to a glowing amber server exhaust fan and VU meter',
  },
  {
    id: 'w1-linux-ai-mythbusters',
    wave: 1,
    slot: 10,
    title: 'Late-Night Linux & Local-AI Urban Legend Mythbusters',
    tagline: 'Settling Classic Geek Myths With Real Receipts',
    format: 'mythbusters',
    premise:
      'The booth runs a fast, funny myth-busting gauntlet through five sacred geek legends: typing "sync; sync; sync" three times before rebooting, whether NVMe swap instantly murders your drive, whether Q4 quantization ruins every model, and whether Wayland still breaks screen sharing.',
    twist:
      'Both hosts bust the myths with crisp, dead-accurate engineering truth (origin of triple-sync on 1970s Unix tape/disk timing, TBW math on modern NVMe, GGUF Q4_K_M vs FP16 perplexity benchmarks, xdg-desktop-portal PipeWire capture) — and sheepishly admit which myth they STILL do out of muscle memory.',
    realTechAnchors: 'Unix sync(2) syscall history, NVMe TBW endurance math, GGUF Q4_K_M quantization perplexity, xdg-desktop-portal + PipeWire',
    preferredPair: ['Claire', 'Vera'],
    callbackSeed: 'Hosts bust each other for still typing sync three times out of superstitious habit.',
    artCue: 'Cyberpunk workshop bench with glowing neon CONFIRMED and BUSTED stamps over terminal waveforms and NVMe chips',
  },
];

// High-craft Wave 2 Reserve (10 totally distinct gimmicks used if local Ollama is busy at wave rollover)
export const WAVE_2_RESERVE_GIMMICKS: StudioGimmick[] = [
  {
    id: 'w2-git-blame-confessional',
    wave: 2,
    slot: 1,
    title: 'The Git Blame Confessional Booth',
    tagline: 'When You Run git blame to Roast an Idiot and See Your Own Name',
    format: 'comedy-bit',
    premise:
      'The hosts open a live confessional for the universal developer humiliation: swearing at a hideous piece of legacy code, running git blame to find the culprit, and staring at your own commit hash from eleven months ago labeled "quick temp fix."',
    twist:
      'Each host tries to blame another cast member for questionable studio scripts while trading real survival habits for atomic commits, bisecting regressions, and readable diffs.',
    realTechAnchors: 'git blame -w -C, git bisect run, atomic commit hygiene, diff archaeology',
    callbackSeed: 'Hosts threaten to run git blame live on air whenever anyone denies writing a sketchy script.',
    artCue: 'Glowing dark terminal showing git blame commit hashes illuminated like a noir confessional screen',
  },
  {
    id: 'w2-cable-drawer-archaeology',
    wave: 2,
    slot: 2,
    title: 'Cable Drawer Archaeology: The Museum of Dead Connectors',
    tagline: 'Why Every Engineer Hoards a 2007 Mini-USB Cord Forever',
    format: 'comedy-bit',
    premise:
      'Someone dumped the studio\'s ancient cardboard box of mystery adapters onto the broadcast table: S-Video, FireWire 400, Molex-to-SATA fire hazards, PS/2 purple plugs, and a proprietary 2008 phone charger nobody can identify.',
    twist:
      'They auction off the weirdest relic on air and debate USB-C cable labeling chaos (why two identical USB-C cords carry wildly different speeds and wattage).',
    realTechAnchors: 'USB-C e-marker chips, USB 2.0 vs USB4 pinout confusion, Molex-to-SATA molded connector failures, DisplayPort Alt Mode',
    callbackSeed: 'Hosts joke about digging through the studio cable box whenever an adapter goes missing.',
    artCue: 'Artistic neon-lit flat-lay of retro cables, adapters, and glowing USB-C connectors on a dark broadcast desk',
  },
  {
    id: 'w2-ai-jargon-buzzer',
    wave: 2,
    slot: 3,
    title: 'The Corporate AI Buzzword Shock-Collar Game',
    tagline: 'Say "Synergy" or "Agentic Paradigm" and Get Buzzed Immediately',
    format: 'quiz-show',
    premise:
      'The hosts try to explain real local-AI infrastructure for three straight minutes while a strict studio buzzer blasts them if they slip into Silicon Valley slide-deck buzzwords ("synergy", "disrupt", "game-changer", "agentic paradigm", "unlock value").',
    twist:
      'One host deliberately tries to bait the other into triggering the buzzer while breaking down real inference math in plain Atlanta English.',
    realTechAnchors: 'KV cache memory math, batching throughput, token streaming latency, plain-English architecture communication',
    callbackSeed: 'Hosts mock-buzz each other in later shows whenever someone drifts toward corporate slide-deck talk.',
    artCue: 'Glowing red studio game buzzer button over a dark radio console with digital warning waveforms',
  },
  {
    id: 'w2-dotfile-intervention',
    wave: 2,
    slot: 4,
    title: 'Dotfile Addiction Intervention',
    tagline: 'Spent 14 Hours Tuning a Prompt to Save 0.3 Seconds',
    format: 'studio-tribunal',
    premise:
      'The booth stages a loving intervention for every Linux user (and studio host) who spent an entire Sunday tweaking terminal prompt icons, window gaps, and Neovim plugins instead of finishing the 20-minute project they opened the laptop for.',
    twist:
      'The host leading the intervention gets caught mid-speech admitting they just spent four hours rewriting their own status bar padding.',
    realTechAnchors: 'Hyprland config reloads, Waybar CSS, Neovim lazy plugin profiling, shell startup time profiling',
    callbackSeed: 'Hosts call "dotfile intervention!" whenever someone brags about shaving 8ms off their shell prompt.',
    artCue: 'Sleek dark multi-pane tiling desktop glowing with clean code configs and a tiny stopwatch',
  },
  {
    id: 'w2-printer-exorcism',
    wave: 2,
    slot: 5,
    title: 'Live Network Printer Exorcism Hotline',
    tagline: 'Why It Is 2026 and Printers Still Refuse to Print Black Without Cyan',
    format: 'mock-courtroom',
    premise:
      'The hosts put the entire inkjet/printer industry on blast, dissecting why printers remain humanity\'s most cursed peripheral despite running Linux kernels inside them.',
    twist:
      'They share the real engineering escape hatch (CUPS + IPP Everywhere / driverless AirPrint + boring monochrome Brother laser printers that outlive civilizations).',
    realTechAnchors: 'CUPS, IPP Everywhere driverless printing, PostScript/PCL vs proprietary blobs, monochrome laser toner economics',
    callbackSeed: 'Hosts bring up the Printer Exorcism whenever anyone complains about stubborn hardware drivers.',
    artCue: 'Dark dramatic cyberpunk laser printer glowing with cyan warning lights beside a crisp terminal console',
  },
  {
    id: 'w2-naming-things-nightmare',
    wave: 2,
    slot: 6,
    title: 'The Hardest Problem in Computer Science: Naming Stuff',
    tagline: 'From final_v3_ACTUALLY_FINAL to 47-Character Service Names',
    format: 'hot-seat-debate',
    premise:
      'The hosts roast the real psychological breakdown of naming repos, systemd units, database columns, and branches — comparing cryptic 3-letter Unix names (grep, awk, sed) against absurd enterprise Java names.',
    twist:
      'They live-critique real Unix naming history and argue whether boring literal names beat clever mythic names when debugging an outage at midnight.',
    realTechAnchors: 'Unix tool etymology (g/re/p, awk authors, tty), systemd unit naming conventions, semantic versioning clarity',
    callbackSeed: 'Hosts roast bad repo or service names using the Naming Tribunal standard.',
    artCue: 'Glowing neon sticky notes with funny file names floating around a dark clean code editor screen',
  },
  {
    id: 'w2-backup-lie-detector',
    wave: 2,
    slot: 7,
    title: 'The Backup Lie Detector Test',
    tagline: 'An Untested Backup Is Just a Hope-Based Storage Strategy',
    format: 'mythbusters',
    premise:
      'The booth grills every engineer\'s favorite lie ("yeah, I totally have backups") and breaks down the real difference between RAID, snapshots, sync, and an actual tested 3-2-1 restore drill.',
    twist:
      'One host puts the other on the spot asking when they last ran an actual restore test — leading to a hilarious awkward silence and concrete ZFS/restic/borg restore tips.',
    realTechAnchors: 'RAID is availability not backup, ZFS send/recv snapshots, restic/borg check & restore drills, 3-2-1 backup rule',
    callbackSeed: 'Hosts ask "when was your last restore drill?" to instantly humble each other on air.',
    artCue: 'Glowing emerald vault shield and glowing ZFS snapshot timeline rings above a dark server bay',
  },
  {
    id: 'w2-localhost-works-trial',
    wave: 2,
    slot: 8,
    title: '"Works on My Machine" Hall of Shame',
    tagline: 'Top Excuses Engineers Give Right Before Production Melts',
    format: 'disaster-roulette',
    premise:
      'The hosts draft their all-time Mount Rushmore of classic engineering excuses ("works on my machine", "must be DNS", "it was working five minutes ago", "probably a caching issue") and break down the real technical root cause behind each one.',
    twist:
      'They prove that 80% of the time it really IS DNS, timezone mismatch, missing env vars, or a stale lockfile — and laugh at how often both hosts have used line #1.',
    realTechAnchors: 'DNS TTL propagation & split-horizon resolvers, TZ=UTC vs local time bugs, lockfile determinism, container env parity',
    callbackSeed: 'Hosts yell "Hall of Shame #2!" whenever a co-host blames caching or DNS.',
    artCue: 'Retro neon trophy shelf glowing with playful badges reading WORKS ON MY MACHINE and IT WAS DNS',
  },
  {
    id: 'w2-latency-snob-challenge',
    wave: 2,
    slot: 9,
    title: 'The 16-Millisecond Latency Snob Showdown',
    tagline: 'Can Humans Actually Feel 120Hz + Sub-10ms Input Latency?',
    format: 'speedrun-showdown',
    premise:
      'One host calls high-refresh, low-latency terminal obsession pure placebo; the other fires back with real human perception science, frame budgets (8.3ms at 120Hz vs 16.6ms at 60Hz), and local LAN ping vs cloud RTT.',
    twist:
      'They compare why a snappy local CLI feels instantaneous compared to a 350ms cloud web spinner — and turn the skeptic into a latency convert by the end.',
    realTechAnchors: '16.67ms vs 8.33ms frame pacing, terminal input-to-photon latency, local loopback vs WAN TLS handshake RTT',
    callbackSeed: 'Hosts tease whoever got exposed as a secret 120Hz latency snob.',
    artCue: 'Glowing emerald and cyan high-speed oscilloscope trace showing sub-10ms latency spikes on a dark glass panel',
  },
  {
    id: 'w2-studio-awards-night',
    wave: 2,
    slot: 10,
    title: 'The Unofficial NIX/FM Petty Studio Awards Ceremony',
    tagline: 'Handing Out Ridiculous Trophies to the 9-Host Crew',
    format: 'comedy-bit',
    premise:
      'The hosts roll out a fake red carpet inside the Atlanta booth to hand out petty, affectionate awards across the entire 9-host cast: Most Dramatic Pixel Panic, Fastest Firewall Revocation, Deepest Existential Detour, and Loudest Thermostat Meltdown.',
    twist:
      'Both hosts try to rig the final award in their own favor while dropping real callbacks to the funniest moments from earlier shows.',
    realTechAnchors: 'Self-referential station continuity, real RGMS callbacks, broadcast mixing desk comedy',
    callbackSeed: 'Hosts brag about (or demand a recount for) their Petty Studio Award trophy in future episodes.',
    artCue: 'Cyberpunk golden microphone trophy glowing under dramatic studio spotlights on a dark mixing board',
  },
];

function tokenizeTitle(t: string): Set<string> {
  return new Set(
    String(t || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

function titlesTooSimilar(a: string, b: string): boolean {
  const sa = tokenizeTitle(a);
  const sb = tokenizeTitle(b);
  if (sa.size === 0 || sb.size === 0) return false;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter += 1;
  return inter / (sa.size + sb.size - inter) >= 0.55;
}

function slugify(s: string): string {
  return (
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'gimmick'
  );
}

export class GimmickEngine {
  private readonly statePath: string;
  private readonly everyNTalks: number;
  private state: GimmickDeckState;
  private loaded = false;

  constructor(stateDir: string, everyNTalks = 3) {
    this.statePath = join(stateDir, 'gimmick-deck.json');
    this.everyNTalks = Math.max(1, everyNTalks);
    this.state = {
      version: 1,
      wave: 1,
      talksSinceLast: 0,
      everyNTalks: this.everyNTalks,
      totalAired: 0,
      activeDeck: WAVE_1_GIMMICKS.map((g) => ({ ...g })),
      retiredHistory: [],
      lastGeneratedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<GimmickDeckState>;
      if (raw && Array.isArray(raw.activeDeck) && typeof raw.wave === 'number') {
        this.state = {
          version: Number(raw.version) || 1,
          wave: Math.max(1, Number(raw.wave) || 1),
          talksSinceLast: Math.max(0, Number(raw.talksSinceLast) || 0),
          everyNTalks: this.everyNTalks,
          totalAired: Math.max(0, Number(raw.totalAired) || 0),
          activeDeck: raw.activeDeck,
          retiredHistory: Array.isArray(raw.retiredHistory) ? raw.retiredHistory : [],
          lastGeneratedAt: String(raw.lastGeneratedAt || new Date().toISOString()),
          updatedAt: String(raw.updatedAt || new Date().toISOString()),
        };
      }
    } catch {
      await this.save();
    }
  }

  private async save(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    const tmp = `${this.statePath}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(this.state, null, 2));
      await rename(tmp, this.statePath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  isDue(): boolean {
    return this.state.talksSinceLast >= this.everyNTalks;
  }

  async recordOtherTalk(): Promise<void> {
    await this.load();
    this.state.talksSinceLast += 1;
    await this.save();
  }

  async recordFailed(): Promise<void> {
    await this.load();
    this.state.talksSinceLast = 0;
    await this.save();
  }

  getStatus(): {
    wave: number;
    remainingInWave: number;
    totalInWave: number;
    totalAired: number;
    talksSinceLast: number;
    everyNTalks: number;
    nextUp: string[];
    recentRetired: RetiredGimmickRecord[];
  } {
    const unaired = this.state.activeDeck.filter((g) => !g.airedAt);
    return {
      wave: this.state.wave,
      remainingInWave: unaired.length,
      totalInWave: this.state.activeDeck.length,
      totalAired: this.state.totalAired,
      talksSinceLast: this.state.talksSinceLast,
      everyNTalks: this.everyNTalks,
      nextUp: unaired.map((g) => g.title),
      recentRetired: this.state.retiredHistory.slice(-12),
    };
  }

  /** Pick the next un-aired gimmick in the active wave; if all 10 ran, auto-generate Wave N+1 (10 fresh gimmicks)! */
  async nextGimmick(opts: { llmChat?: GimmickLlmFn; recentContext?: string } = {}): Promise<StudioGimmick> {
    await this.load();
    if (opts.llmChat) {
      await this.upgradeRematchDeckIfNeeded(opts.llmChat, opts.recentContext);
    }
    let unaired = this.state.activeDeck.filter((g) => !g.airedAt);
    if (unaired.length === 0) {
      await this.regenerateNextWave(opts.llmChat, opts.recentContext);
      unaired = this.state.activeDeck.filter((g) => !g.airedAt);
    }
    const idx = Math.floor(Math.random() * unaired.length);
    return unaired[idx]!;
  }

  /**
   * Self-heal an active wave that fell back to Reserve Rematches (e.g. due to a transient Ollama
   * timeout or malformed JSON quote during rollover) by replacing ONLY the remaining un-aired
   * rematch slots with freshly generated LLM originals while keeping already-aired slots intact.
   */
  async upgradeRematchDeckIfNeeded(llmChat: GimmickLlmFn, recentContext = ''): Promise<number> {
    await this.load();
    const unairedRematches = this.state.activeDeck.filter(
      (g) => !g.airedAt && /\(wave\s+\d+\s+rematch\)/i.test(g.title),
    );
    if (unairedRematches.length < 2) return 0;

    const wave = this.state.wave;
    const airedSlots = this.state.activeDeck.filter((g) => Boolean(g.airedAt));
    const nonRematchUnaired = this.state.activeDeck.filter(
      (g) => !g.airedAt && !/\(wave\s+\d+\s+rematch\)/i.test(g.title),
    );
    const needed = Math.max(0, 10 - airedSlots.length - nonRematchUnaired.length);
    if (needed === 0) return 0;

    const priorTitles = [
      ...this.state.retiredHistory.map((r) => r.title),
      ...this.state.activeDeck.map((g) => g.title),
    ];
    const fresh = await this.generateLlmCandidates(wave, needed, priorTitles, llmChat, recentContext);
    if (fresh.length === 0) return 0;

    const keptRematches = unairedRematches.slice(fresh.length);
    const merged = [...airedSlots, ...nonRematchUnaired, ...fresh, ...keptRematches].slice(0, 10);
    merged.forEach((item, i) => {
      item.slot = i + 1;
    });
    this.state.activeDeck = merged;
    this.state.lastGeneratedAt = new Date().toISOString();
    await this.save();
    console.log(`[gimmick] self-healed Wave ${wave}: replaced ${fresh.length} un-aired Reserve Rematch slot(s) with fresh LLM originals`);
    return fresh.length;
  }

  async markAired(
    gimmick: StudioGimmick,
    hosts: string[],
    opts: { llmChat?: GimmickLlmFn; recentContext?: string } = {},
  ): Promise<void> {
    await this.load();
    const nowIso = new Date().toISOString();
    const target = this.state.activeDeck.find((g) => g.id === gimmick.id);
    if (target) target.airedAt = nowIso;
    this.state.talksSinceLast = 0;
    this.state.totalAired += 1;
    this.state.retiredHistory.push({
      wave: gimmick.wave,
      id: gimmick.id,
      title: gimmick.title,
      airedAt: nowIso,
      hosts,
    });
    this.state.retiredHistory = this.state.retiredHistory.slice(-120);
    await this.save();

    // The instant the 10th gimmick of the wave airs, proactively mint the next 10 so Wave N+1 is ready!
    const remaining = this.state.activeDeck.filter((g) => !g.airedAt).length;
    if (remaining === 0) {
      console.log(`[gimmick] Wave ${this.state.wave} finished (10/10 aired)! Automatically generating Wave ${this.state.wave + 1} (10 brand-new gimmicks)...`);
      await this.regenerateNextWave(opts.llmChat, opts.recentContext);
    }
  }

  /** Automatically generate 10 brand-new, non-repeating gimmicks for Wave N+1 via local LLM (+ reserve fill). */
  async regenerateNextWave(llmChat?: GimmickLlmFn, recentContext = ''): Promise<StudioGimmick[]> {
    await this.load();
    const nextWave = this.state.wave + 1;
    const priorTitles = [
      ...this.state.retiredHistory.map((r) => r.title),
      ...this.state.activeDeck.map((g) => g.title),
    ];

    const collected: StudioGimmick[] = [];
    const acceptCandidate = (cand: Partial<StudioGimmick>): boolean => {
      return this.tryAcceptCandidate(cand, nextWave, priorTitles, collected);
    };

    if (llmChat) {
      const llmItems = await this.generateLlmCandidates(nextWave, 10, priorTitles, llmChat, recentContext);
      for (const item of llmItems) {
        if (collected.length >= 10) break;
        collected.push({ ...item, slot: collected.length + 1 });
      }
      console.log(`[gimmick] Local LLM generated ${collected.length}/10 unique Wave ${nextWave} gimmicks`);
    }

    // Top up to 10 from curated reserve pool (or remix fresh slots if > Wave 2 and LLM was offline)
    for (const reserve of [...WAVE_2_RESERVE_GIMMICKS, ...WAVE_1_GIMMICKS]) {
      if (collected.length >= 10) break;
      acceptCandidate({ ...reserve, wave: nextWave });
    }
    // Ultimate guarantee: if all curated titles are already in priorTitles and LLM was offline, rotate with fresh Wave suffix
    if (collected.length < 10) {
      const pool = [...WAVE_2_RESERVE_GIMMICKS, ...WAVE_1_GIMMICKS];
      for (const item of pool) {
        if (collected.length >= 10) break;
        const remixedTitle = `${item.title} (Wave ${nextWave} Rematch)`;
        if (collected.some((c) => c.title === remixedTitle)) continue;
        collected.push({
          ...item,
          id: `w${nextWave}-${collected.length + 1}-${slugify(remixedTitle)}`,
          wave: nextWave,
          slot: collected.length + 1,
          title: remixedTitle,
          airedAt: undefined,
        });
      }
    }

    this.state.wave = nextWave;
    this.state.activeDeck = collected.slice(0, 10);
    this.state.lastGeneratedAt = new Date().toISOString();
    await this.save();
    return this.state.activeDeck;
  }

  private tryAcceptCandidate(
    cand: Partial<StudioGimmick>,
    wave: number,
    priorTitles: string[],
    collected: StudioGimmick[],
  ): boolean {
    const title = String(cand.title || '').replace(/\s+/g, ' ').trim();
    const premise = String(cand.premise || '').replace(/\s+/g, ' ').trim();
    const twist = String(cand.twist || '').replace(/\s+/g, ' ').trim();
    if (title.length < 8 || premise.length < 35 || twist.length < 20) return false;
    // Ban sci-fi gibberish and retired clichés
    if (/\b(?:heat death|quantum|neural bus|star wars|death star|hyperdrive|laser|hologram|cyber-deck)\b/i.test(`${title} ${premise} ${twist}`)) {
      return false;
    }
    if (priorTitles.some((pt) => titlesTooSimilar(pt, title))) return false;
    if (collected.some((c) => titlesTooSimilar(c.title, title))) return false;

    const slot = collected.length + 1;
    const allowedFormats = new Set<StudioGimmick['format']>([
      'mystery-investigation',
      'mock-courtroom',
      'persona-swap',
      'disaster-roulette',
      'hot-seat-debate',
      'quiz-show',
      'speedrun-showdown',
      'studio-tribunal',
      'mythbusters',
      'comedy-bit',
    ]);
    const fmt = allowedFormats.has(cand.format as StudioGimmick['format'])
      ? (cand.format as StudioGimmick['format'])
      : 'comedy-bit';

    collected.push({
      id: `w${wave}-${slot}-${slugify(title)}`,
      wave,
      slot,
      title: title.slice(0, 88),
      tagline: String(cand.tagline || 'Fresh NIX/FM Studio Special').trim().slice(0, 80),
      format: fmt,
      premise: premise.slice(0, 360),
      twist: twist.slice(0, 260),
      realTechAnchors: String(cand.realTechAnchors || 'Linux, local AI, networking, homelab craft').trim().slice(0, 220),
      callbackSeed: String(cand.callbackSeed || `Hosts bring up "${title}" in later shows.`).trim().slice(0, 180),
      artCue: String(cand.artCue || `Sleek cyberpunk Atlanta radio studio themed around ${title}`).trim().slice(0, 180),
    });
    return true;
  }

  private async generateLlmCandidates(
    wave: number,
    targetCount: number,
    priorTitles: string[],
    llmChat: GimmickLlmFn,
    recentContext = '',
  ): Promise<StudioGimmick[]> {
    const collected: StudioGimmick[] = [];
    const sys = `You are the head comedy showrunner for NIX/FM (radio.nixfred.com), a 24/7 local-AI Linux/Omarchy/tech talk radio station out of Atlanta with 9 wild hosts (Larry the deadpan emerald lizard, Stuart, Anna, Devon, Vera, Claire, Maya, Marcus, Nora).
Generate EXACTLY ${targetCount} BRAND-NEW, laugh-out-loud funny, creative, technically grounded radio show gimmicks for Wave ${wave}!
RULES:
- Output STRICT VALID JSON array ONLY (no markdown fences, no commentary, double-quote every key and value, avoid unescaped double quotes inside string values): [{"title":"...","tagline":"...","format":"comedy-bit|mock-courtroom|quiz-show|hot-seat-debate|mystery-investigation|persona-swap|disaster-roulette|speedrun-showdown|studio-tribunal|mythbusters","premise":"...","twist":"...","realTechAnchors":"...","callbackSeed":"...","artCue":"..."}]
- Every gimmick MUST be genuinely funny, unpredictable, varied in format, and anchored in 100% REAL Linux, AI, homelab, developer, or Atlanta studio life.
- ZERO sci-fi clichés (no lasers, warp drives, neural nets, Star Wars, heat death). ZERO mean jokes at listeners (only playful chaos among the 9 hosts and tech absurdities).
- NEVER repeat or closely imitate ANY previously aired gimmick title listed by the user!`;

    for (let attempt = 1; attempt <= 2 && collected.length < targetCount; attempt++) {
      const remaining = targetCount - collected.length;
      const avoid = [...priorTitles, ...collected.map((c) => c.title)];
      const retryNote =
        attempt === 2
          ? '\nIMPORTANT: Your previous response had malformed JSON. Return ONLY a strictly valid RFC-8259 JSON array starting with [ and ending with ]. Use single quotes inside text instead of double quotes.'
          : '';
      const usr = `PREVIOUSLY AIRED GIMMICKS (STRICTLY DO NOT REPEAT OR REHASH ANY OF THESE):
${avoid.slice(-40).map((t) => `- ${t}`).join('\n')}
${recentContext ? `\nCURRENT STUDIO DRAMA & CONTEXT TO INSPIRE NEW BITS:\n${recentContext.slice(0, 1000)}\n` : ''}${retryNote}
Invent ${remaining} totally original, wildly funny, varied Wave ${wave} studio gimmicks as a strict JSON array now:`;

      try {
        const raw = await llmChat(sys, usr, 2800);
        const candidates = parseGimmickJsonCandidates(raw);
        for (const item of candidates) {
          if (collected.length >= targetCount) break;
          this.tryAcceptCandidate(item, wave, priorTitles, collected);
        }
        if (collected.length >= Math.min(targetCount, 6)) break;
      } catch (err) {
        console.warn(`[gimmick] LLM Wave ${wave} attempt ${attempt}/2 failed: ${(err as Error).message}`);
      }
    }
    return collected;
  }
}

/**
 * Resilient JSON candidate extractor for LLM wave generation.
 * First attempts full JSON array parsing; if one object inside the array has a minor syntax error,
 * salvages every individually valid {...} object via balanced-brace scanning instead of throwing
 * away the whole wave and falling back to Reserve Rematches.
 */
export function parseGimmickJsonCandidates(raw: string): Array<Partial<StudioGimmick>> {
  const cleaned = String(raw || '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  if (!cleaned) return [];

  const arrMatch = cleaned.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try {
      const parsed = JSON.parse(arrMatch[0]);
      if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === 'object');
    } catch {
      // Fall through to per-object balanced-brace salvage
    }
  }

  const out: Array<Partial<StudioGimmick>> = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === '\\') {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const slice = cleaned.slice(start, i + 1);
        try {
          const obj = JSON.parse(slice);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            out.push(obj as Partial<StudioGimmick>);
          }
        } catch {
          // Skip only the single malformed object; keep every valid sibling!
        }
        start = -1;
      }
    }
  }
  return out;
}

export type GimmickStitchItem =
  | { kind: 'turn'; speaker: SpeakerSlot; name: string; voice: string; text: string }
  | { kind: 'sfx'; sfx: SfxKind };

export interface GimmickRenderDeps {
  queueDir: string;
  tmpDir: string;
  stateDir: string;
  ollamaChat: FactCheckLlmFn;
  stitchSpokenMp3: (
    items: GimmickStitchItem[],
    workDir: string,
    outMp3: string,
  ) => Promise<{ durationSec: number; timeline: TranscriptLine[]; sfxCount: number }>;
  scrubPrices?: (text: string) => string;
  generateArt?: (req: SegmentArtRequest, workDir?: string) => Promise<SegmentArtResult | null>;
  freshness: FreshnessEngine;
  recentLore: LoreMoment[];
  liveCities: string[];
  longTermMemory?: RetrievedHostMemory | null;
  continuityContext?: string;
}

function parseGimmickSfxTag(line: string): SfxKind | null {
  const m = /^\s*\[?SFX\s*:\s*([A-Z0-9_]+)\]?\s*$/i.exec(line);
  if (!m?.[1]) return null;
  const tag = m[1].toUpperCase() as SfxKind;
  return VALID_SFX_KINDS.has(tag) ? tag : null;
}

export function parseGimmickDialogue(
  raw: string,
  h1: string,
  h2: string,
  scrubPrices?: (s: string) => string,
): Array<{ kind: 'speech'; speaker: 'host1' | 'host2'; name: string; text: string } | { kind: 'sfx'; sfx: SfxKind }> {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lead = `^(?:\\s*(?:[-*•]+|#{1,4}|(?:turn\\s*)?\\d+[.):-])\\s*)?(?:\\*\\*|__|\\[)?\\s*`;
  const trail = `(?:\\s*\\([^)]{1,45}\\))?\\s*(?:\\*\\*|__|\\])?\\s*:\\s*(?:\\*\\*|__|\\])?\\s*(.*)$`;
  const h1Re = new RegExp(`${lead}(?:${esc(h1)}|HOST\\s*1)${trail}`, 'i');
  const h2Re = new RegExp(`${lead}(?:${esc(h2)}|HOST\\s*2)${trail}`, 'i');
  const parsed: Array<
    { kind: 'speech'; speaker: 'host1' | 'host2'; name: string; text: string } | { kind: 'sfx'; sfx: SfxKind }
  > = [];
  let pending: { speaker: 'host1' | 'host2'; name: string } | null = null;

  const pushSpeech = (speaker: 'host1' | 'host2', name: string, rawText: string) => {
    const stripped = rawText.replace(/\[SFX\s*:\s*[A-Z0-9_]+\]/gi, ' ').replace(/^["']|["']$/g, '');
    const cleaned = mixUpOverusedAdjectives(cleanDisplay(scrubPrices ? scrubPrices(stripped) : stripped));
    if (cleaned.length >= 6 && !isPureStageDirection(cleaned)) {
      parsed.push({ kind: 'speech', speaker, name, text: cleaned });
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sfxTag = parseGimmickSfxTag(trimmed);
    if (sfxTag) {
      pending = null;
      parsed.push({ kind: 'sfx', sfx: sfxTag });
      continue;
    }
    const m1 = h1Re.exec(trimmed);
    if (m1) {
      if (m1[1] && m1[1].trim().length >= 4) {
        pushSpeech('host1', h1, m1[1]);
        pending = null;
      } else {
        pending = { speaker: 'host1', name: h1 };
      }
      continue;
    }
    const m2 = h2Re.exec(trimmed);
    if (m2) {
      if (m2[1] && m2[1].trim().length >= 4) {
        pushSpeech('host2', h2, m2[1]);
        pending = null;
      } else {
        pending = { speaker: 'host2', name: h2 };
      }
      continue;
    }
    if (pending) {
      pushSpeech(pending.speaker, pending.name, trimmed);
      pending = null;
    }
  }
  return parsed;
}

export type ParsedGimmickItem =
  | { kind: 'speech'; speaker: 'host1' | 'host2'; name: string; text: string }
  | { kind: 'sfx'; sfx: SfxKind };

/**
 * Cap runaway LLM gimmick scripts (e.g. 76-turn bursts) while preserving BOTH
 * the opening setup AND the final 2-turn closing punchline/outro!
 */
export function capGimmickDialogue(
  items: ParsedGimmickItem[],
  maxTurns = 18,
  maxWords = 580,
): ParsedGimmickItem[] {
  const speechIndices: number[] = [];
  let totalWords = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === 'speech') {
      speechIndices.push(i);
      totalWords += it.text.trim().split(/\s+/).filter(Boolean).length;
    }
  }
  if (speechIndices.length <= maxTurns && totalWords <= maxWords) return items;

  const tailCount = Math.min(2, Math.max(0, maxTurns - 2), speechIndices.length);
  const tailIndices = new Set(speechIndices.slice(speechIndices.length - tailCount));
  let tailWords = 0;
  for (const idx of tailIndices) {
    const it = items[idx]!;
    if (it.kind === 'speech') tailWords += it.text.trim().split(/\s+/).filter(Boolean).length;
  }

  const keepSpeech = new Set<number>(tailIndices);
  const maxHeadTurns = Math.max(1, maxTurns - tailCount);
  const headWordBudget = Math.max(180, maxWords - tailWords);
  let headTurns = 0;
  let headWords = 0;
  for (const idx of speechIndices) {
    if (tailIndices.has(idx)) break;
    const it = items[idx]!;
    if (it.kind !== 'speech') continue;
    const wc = it.text.trim().split(/\s+/).filter(Boolean).length;
    if (headTurns >= maxHeadTurns) break;
    if (headTurns >= 6 && headWords + wc > headWordBudget) break;
    keepSpeech.add(idx);
    headTurns += 1;
    headWords += wc;
  }

  const out: ParsedGimmickItem[] = [];
  let lastWasSfx = false;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === 'speech') {
      if (keepSpeech.has(i)) {
        out.push(it);
        lastWasSfx = false;
      }
    } else if (!lastWasSfx && out.length > 0) {
      // Keep SFX only if an adjacent kept speech line follows
      const hasKeptAfter = speechIndices.some((si) => si > i && keepSpeech.has(si));
      if (hasKeptAfter) {
        out.push(it);
        lastWasSfx = true;
      }
    }
  }
  return out;
}

export function scrubGimmickMetaAnnouncements(text: string): string {
  let out = String(text || '').trim();
  if (!out) return out;
  // Strip meta cold-open sentences that announce "here comes a gimmick" / "NIX/FM Gimmick Time" / "Fred's gimmicks"
  const leadPatterns = [
    /^(?:hold\s+everything(?:\s+atlanta)?[,!.\s-]+)?(?:it(?:'s|\s+is)\s+)?(?:nix\s*\/?\s*fm\s+)?(?:studio\s+)?gimmick\s+time[!.,?\s-]+/i,
    /^(?:alright|okay|hey|yo|folks|atlanta|everybody|welcome\s+back)?[,\s!-]*(?:here\s+comes\s+(?:a|another|our\s+next)\s+(?:nix\s*\/?\s*fm\s+)?(?:studio\s+)?gimmick(?:s|y)?[!.,?\s-]+)/i,
    /^(?:so\s+)?we(?:'re|\s+are)\s+(?:here\s+for|doing)\s+(?:another\s+one\s+of\s+)?(?:fred'?s\s+|nix\s*\/?\s*fm'?s\s+)?(?:studio\s+)?gimm(?:ick|e)s?(?:[,\s]+(?:right|huh|yeah|folks|everyone|atlanta))?[?!.,\s-]+/i,
    /^(?:welcome\s+to\s+)?(?:another\s+)?(?:nix\s*\/?\s*fm\s+)?(?:wave\s+\d+\s+)?(?:studio\s+)?gimmick(?:\s+special)?(?:\s*\(w\d+\s*#\d+\))?[:!.,\s-]+/i,
    /^nix\s*\/?\s*fm\s+gimmick\s*\(w\d+\s*#\d+\)\s*:\s*/i,
  ];
  for (let pass = 0; pass < 2; pass++) {
    for (const re of leadPatterns) {
      out = out.replace(re, '').trim();
    }
  }
  // Remove stray inline meta-announcements ("here comes a gimmick", "NIX/FM Gimmick Time", "Wave 3 Gimmick #10")
  out = out
    .replace(/\bhere\s+comes\s+(?:a|another|the\s+next)\s+(?:studio\s+)?gimmick\b[!.,]?\s*/gi, '')
    .replace(/\b(?:it(?:'s|\s+is)\s+)?(?:nix\s*\/?\s*fm\s+)?gimmick\s+time\b[!.,]?\s*/gi, '')
    .replace(/\bwave\s+\d+\s+gimmick\s*#?\d*\b[:\s-]*/gi, '')
    .replace(/\b(?:one\s+of\s+)?fred'?s\s+gimm(?:ick|e)s?\b/gi, 'our studio specials')
    .replace(/\bthis\s+(?:studio\s+)?gimmick\b/gi, 'this')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (out) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

export async function buildGimmickSegment(
  seq: number,
  gimmick: StudioGimmick,
  pair: { host1: HostInfo; host2: HostInfo },
  deps: GimmickRenderDeps,
  opts: { outDir?: string; priorityPrefix?: string } = {},
): Promise<{ meta: SegmentMeta; hosts: string[] }> {
  const prefix = opts.priorityPrefix || String(seq).padStart(6, '0');
  const id = `${prefix}-gimmick-w${gimmick.wave}-${Date.now()}`;
  const outDir = opts.outDir || deps.queueDir;
  const workDir = join(deps.tmpDir, id);
  await mkdir(workDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const h1 = pair.host1.name;
  const h2 = pair.host2.name;
  const sfxPalette = formatPromptSfxPalette('takeover', 12);
  const loreBlock = buildHostLorePromptBlock([h1, h2], deps.recentLore, deps.liveCities, undefined, deps.longTermMemory);
  const freshnessBlock = await deps.freshness.buildEpisodeFreshnessBlock([h1, h2]);
  const cruiseUndertone = await buildLiveCruiseUndertonePrompt(deps.stateDir, { segmentKind: 'gimmick' }).catch(() => '');

  const system = `You are writing a laugh-out-loud, razor-sharp, 100% TECHNICALLY GROUNDED NIX/FM Studio Comedy Bit (radio.nixfred.com) between ${h1} and ${h2}!

SHOW TITLE: "${gimmick.title}" — ${gimmick.tagline}
FORMAT: ${gimmick.format}
PREMISE: ${gimmick.premise}
MID-SHOW TWIST: ${gimmick.twist}
REAL TECHNICAL ANCHORS TO WEAVE IN ACCURATELY: ${gimmick.realTechAnchors}
CALLBACK SEED (LEAVE SOMETHING MEMORABLE FOR LATER SHOWS TO ROAST): ${gimmick.callbackSeed}

${cruiseUndertone ? `${cruiseUndertone}\n\n` : ''}${loreBlock}

${freshnessBlock}

${deps.continuityContext ? `${deps.continuityContext}\n` : ''}
SHOWRUNNER RULES (MANDATORY):
- JUMP STRAIGHT INTO THE BIT — ZERO META-ANNOUNCEMENTS! NEVER say "here comes a gimmick", "NIX/FM Gimmick Time", "studio gimmick", "Fred's gimmicks", "Wave", or "gimme" on the air! A real comedy host never tells the audience "here comes a gimmick" — start Turn 1 ALREADY IN CHARACTER inside the premise (slamming a gavel, reading Exhibit A aloud, grilling your co-host cold, or launching straight into the challenge)!
- STAY LOCKED ON THE BIT: Play the actual premise all the way through the mid-show twist and declare a hilarious winner or loser by the end — NEVER abandon the bit on turn 3!
- STRICT LENGTH: 12 to 16 lively alternating turns MAX (NEVER exceed 18 turns!), totaling 420 to 540 spoken words (~2.5 to 3.2 minutes of punchy comedic radio gold).
- EVERY spoken line MUST start with "${h1}: " or "${h2}: " (exact prefix, one turn per line, NO markdown, NO stage directions like [laughs], (sighs), *eyes narrowing*, or bare acting cues!).
- Place 3 to 5 standalone sound effect cues on their own lines between key beats using ONLY tags from:
  ${sfxPalette}
- BE GENUINELY FUNNY AND UNPREDICTABLE: Let the hosts tease each other, interrupt, escalate the studio beef, drop at least one natural callback to earlier shows or studio moments, and commit 100% to the bit! Natural Rated-R studio spice (damn, hell, bullshit, shit, pissed, fucking) is allowed strictly between feuding hosts — NEVER toward listeners.
- 100% REAL ENGINEERING ACCURACY: Every command, protocol, tool, and tech detail must be genuinely accurate! Current Omarchy Linux version is ${formatSpokenOmarchyVersion()}. ZERO sci-fi gibberish.
- Avoid "live" as an adjective (say "on the air" instead). NEVER say "wild", "crazy", "insane", "terrifying", "mind-blowing", or "heat death".
- CLICKABLE GRAPHIC RULE: Near the wrap-up, naturally remind listeners they can just click the graphic to open the link (or tap the Clip button to share this chaos on X!), then toss smoothly into an Official Omarchy Radio track.`;

  const user = `${buildCanonicalFactAnchor()}

Jump straight in character into "${gimmick.title}" with ${h1} and ${h2} right now! Zero meta-intro, zero saying the word "gimmick" — hit the premise cold on line 1 and make listeners laugh out loud!`;

  try {
    const raw = await deps.ollamaChat(system, user, 1350);
    const parsedRaw = parseGimmickDialogue(raw, h1, h2, deps.scrubPrices);
    const rawSpeechCount = parsedRaw.filter((i) => i.kind === 'speech').length;
    const parsedItems = capGimmickDialogue(parsedRaw, 18, 580);
    const cappedSpeechCount = parsedItems.filter((i) => i.kind === 'speech').length;
    if (cappedSpeechCount < rawSpeechCount) {
      console.log(
        `[gimmick] capped runaway script "${gimmick.title}" from ${rawSpeechCount} -> ${cappedSpeechCount} speech turns`,
      );
    }

    const speechOnly = parsedItems.filter(
      (i): i is { kind: 'speech'; speaker: 'host1' | 'host2'; name: string; text: string } => i.kind === 'speech',
    );
    if (speechOnly.length < 6) {
      console.warn(`[gimmick] parse sample (${raw.length}c): ${raw.slice(0, 260).replace(/\n/g, ' \\n ')}`);
      throw new Error(`Gimmick LLM returned too few dialogue turns (${speechOnly.length})`);
    }

    const fc = await factCheckScriptTurns({
      turns: speechOnly,
      segmentType: 'talk',
      title: gimmick.title,
      groundingContext: `STUDIO GIMMICK: ${gimmick.title}\nPREMISE: ${gimmick.premise}\nREAL TECH: ${gimmick.realTechAnchors}`,
      ollamaChat: deps.ollamaChat,
      stateDir: deps.stateDir,
    });
    const scrubbed = scrubOverusedCrutchesInTurns(fc.turns, seq).turns
      .map((t) => ({ ...t, text: scrubGimmickMetaAnnouncements(t.text) }))
      .filter((t) => t.text.length >= 6);

    const hasGraphicCallout = scrubbed.some((t) => /\bclick\s+(?:on\s+)?(?:the\s+)?(?:graphic|artwork|image)\b/i.test(t.text));
    if (!hasGraphicCallout && scrubbed.length > 0) {
      const target = scrubbed[scrubbed.length - 1]!;
      target.text = `${target.text.replace(/\s+$/, '')}${/[.!?]$/.test(target.text.trim()) ? '' : '.'} ${pickFreshGraphicCallout(seq)}`;
    }

    const artPromise = deps.generateArt
      ? deps
          .generateArt(
            {
              segmentId: id,
              title: gimmick.title,
              subtitle: `${gimmick.tagline} · ${h1} & ${h2}`,
              kind: 'special',
              hosts: [h1, h2],
              storyPrompt: `${gimmick.artCue} — ${gimmick.tagline}`,
              sourceUrl: 'https://radio.nixfred.com',
            },
            workDir,
          )
          .catch(() => null)
      : Promise.resolve(null);

    const stitchItems: GimmickStitchItem[] = [];
    // Always open every NIX/FM Studio Gimmick with an unmistakable FM stunt fanfare stinger!
    if (parsedItems[0]?.kind !== 'sfx') {
      stitchItems.push({ kind: 'sfx', sfx: 'BRASS_RADIO_STAB' });
    }
    let sIdx = 0;
    for (const item of parsedItems) {
      if (item.kind === 'sfx') {
        stitchItems.push(item);
      } else {
        const turn = scrubbed[sIdx++];
        if (!turn) continue;
        const voice = turn.speaker === 'host1' ? pair.host1.voice : pair.host2.voice;
        stitchItems.push({
          kind: 'turn',
          speaker: turn.speaker,
          name: turn.name,
          voice,
          text: turn.text,
        });
      }
    }

    const outMp3 = join(outDir, `${id}.mp3`);
    const outMeta = join(outDir, `${id}.json`);
    const [stitched, artRes] = await Promise.all([
      deps.stitchSpokenMp3(stitchItems, workDir, outMp3),
      artPromise,
    ]);

    const meta: SegmentMeta = {
      id,
      seq,
      type: 'talk',
      title: gimmick.title,
      subtitle: `${gimmick.tagline} · ${h1} & ${h2}`,
      sourceUrl: 'https://radio.nixfred.com',
      sourceLabel: 'NIX/FM Studio Special',
      durationSec: stitched.durationSec,
      audioPath: outMp3,
      createdAt: new Date().toISOString(),
      hosts: [pair.host1, pair.host2],
      lines: stitched.timeline,
      ...(artRes
        ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel }
        : {}),
    };
    const tmpMeta = `${outMeta}.${process.pid}.tmp`;
    await writeFile(tmpMeta, JSON.stringify(meta, null, 2));
    await rename(tmpMeta, outMeta);

    console.log(
      `[gimmick] built Wave ${gimmick.wave} #${gimmick.slot}/10 "${gimmick.title}" (${stitched.durationSec.toFixed(1)}s, ${scrubbed.length} turns, sfx=${stitched.sfxCount}, hosts=${h1}+${h2})`,
    );
    return { meta, hosts: [h1, h2] };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
