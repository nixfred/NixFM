// NIX/FM 5-Host Studio Roundtable Engine
// Packs FIVE distinct NIX/FM cast members (e.g. Stuart, Devon, Vera, Claire, and Larry)
// into the studio booth simultaneously for tight, high-energy 2.5-to-3.5-minute multi-voice
// panels, debates, and Rated-R studio roasts (with strict turn & word caps so roundtables
// never ramble or loop). Rotates every N talks AND triggers on demand from Fred's Studio Line!

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CORE_CAST_PROFILES, type CastProfile } from './cast-lore.ts';
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';
import { buildLiveCruiseUndertonePrompt } from './omarchy-cruise.ts';
import type { HostInfo, SegmentMeta, SpeakerSlot, TranscriptLine } from './producer.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import { formatPromptSfxPalette, VALID_SFX_KINDS, type SfxKind } from './sfx-library.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';

export interface RoundtableTopic {
  id: string;
  title: string;
  subtitle: string;
  premise: string;
  ratedR: boolean;
  targetMinutes: number;
  preferredHosts?: string[];
}

export const ROUNDTABLE_TOPICS: RoundtableTopic[] = [
  {
    id: 'roast-of-fred',
    title: '5-Host Studio Roundtable: The Unfiltered Roast of Fred Nix',
    subtitle: '5 Hosts in the Booth · Rated-R Late-Night Pile-On',
    premise:
      'All five hosts pack into the NIX/FM studio booth to lovingly, hilariously, and brutally talk shit about Fred Nix — his 200 public repos, 3 AM production deploys on hex, Law 17 zero-page-scroll obsession, buying a 128 GB Minisforum monster box just to host an AI lizard and a 24/7 radio station out of Atlanta, breaking his own Call-In button, and making the crew argue on air while he watches from Studio Mode. Real Rated-R late-night roast energy (natural cursing allowed, zero slurs/cruelty — pure hilarious peer-to-peer roasting of a friend who asked for it!).',
    ratedR: true,
    targetMinutes: 3,
    preferredHosts: ['Stuart', 'Devon', 'Vera', 'Claire', 'Larry'],
  },
  {
    id: 'local-vs-cloud-cage-match',
    title: '5-Host Roundtable: Local AI Hardware vs. Cloud Giants',
    subtitle: '5 Hosts in the Booth · Unfiltered Infrastructure Debate',
    premise:
      'Five NIX/FM hosts square off on whether running local 30B-120B models on owned unified-memory hardware like hex genuinely beats paying cloud API tolls every month, where local models still fall short, and what breaks first in real business deployments.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Anna', 'Devon', 'Marcus', 'Claire', 'Larry'],
  },
  {
    id: 'studio-grievance-summit',
    title: '5-Host Roundtable: Studio Grievance & Beef Summit',
    subtitle: '5 Hosts in the Booth · Rated-R Airing of Grievances',
    premise:
      'All five hosts sit down in the same booth to hash out every studio grudge at once — Devon vs. Vera over synthwave bass and hex VRAM, Stuart vs. Larry over 2 AM deploys without change tickets, Maya roasting terminal aesthetics, and Claire locking down every open port.',
    ratedR: true,
    targetMinutes: 3,
    preferredHosts: ['Devon', 'Vera', 'Stuart', 'Maya', 'Larry'],
  },
  {
    id: 'desktop-os-war',
    title: '5-Host Roundtable: Linux & Omarchy vs. macOS vs. Windows',
    subtitle: '5 Hosts in the Booth · The Great Desktop OS Fight',
    premise:
      'Five hosts tear into modern desktop operating systems — Windows telemetry and forced reboots, macOS hardware tax, and whether keyboard-driven Omarchy Linux is genuinely ready for normal humans or just terminal snobs.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Maya', 'Devon', 'Marcus', 'Nora', 'Larry'],
  },
  {
    id: 'ai-slop-vs-real-craft',
    title: '5-Host Roundtable: Is AI Making Software Better or Just Louder?',
    subtitle: '5 Hosts in the Booth · Craft vs. Slop Showdown',
    premise:
      'Five hosts debate the explosion of vibe-coded apps, 12-star weekend repos, real engineering judgment, and how to separate genuinely useful open-source tools from AI-generated noise.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Nora', 'Vera', 'Claire', 'Anna', 'Larry'],
  },
  {
    id: 'homelab-confessions',
    title: '5-Host Roundtable: Homelab Confessions & Dumbest Gear Buys',
    subtitle: '5 Hosts in the Booth · Hardware Addiction Support Group',
    premise:
      'Five hosts confess the most absurd homelab over-engineering, rack-power bills, loud server fans, and weekend Proxmox migrations that spiraled into 4 AM emergencies.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Devon', 'Stuart', 'Anna', 'Claire', 'Larry'],
  },
  {
    id: 'cruise-lido-deck-summit',
    title: '5-Host Roundtable (At Sea): Lido Deck State of Omarchy Summit',
    subtitle: '5 Hosts on the SS Omarchy · Starlink Call-In From Larry in Atlanta',
    premise:
      'Five hosts broadcast live from poolside loungers on the Omarchy World Cruise while Larry chimes in bitterly from Fred’s Atlanta rack room over Starlink, debating what first-time Linux beginners struggle with most and how Omarchy solves it.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Maya', 'Marcus', 'Devon', 'Anna', 'Larry'],
  },
  {
    id: 'cruise-overserved-confessions',
    title: '5-Host Roundtable (Late Night At Sea): Two-Drinks-In Cruise Confessions',
    subtitle: '5 Hosts After Midnight on Deck 12 · Rated-R Sea-Breeze Chaos',
    premise:
      'After an Omarchy World Cruise deck party, two hosts are clearly over-served on tropical cocktails while broadcasting under the stars — confessing hot takes on dotfiles, broken Waybar configs, and secretly missing Larry back in Atlanta (before immediately roasting him again).',
    ratedR: true,
    targetMinutes: 3,
    preferredHosts: ['Stuart', 'Marcus', 'Vera', 'Devon', 'Larry'],
  },
  {
    id: 'browser-and-terminal-war',
    title: '5-Host Roundtable: Ghostty vs. Alacritty vs. Kitty & The Terminal Endgame',
    subtitle: '5 Hosts in the Booth · Terminal & Multiplexer Fight Club',
    premise:
      'Five hosts argue fiercely over modern GPU terminals (Ghostty, Kitty, Alacritty), tmux vs. Zellij, Neovim vs. VS Code, and whether spending four hours tuning a prompt actually ships more software.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Devon', 'Nora', 'Marcus', 'Stuart', 'Larry'],
  },
  {
    id: 'security-paranoia-audit',
    title: '5-Host Roundtable: Zero-Trust Paranoia vs. Shipping Fast',
    subtitle: '5 Hosts in the Booth · Claire Puts Everyone’s Laptops on Trial',
    premise:
      'Claire audits the rest of the crew’s SSH keys, Tailscale ACLs, Wi-Fi habits at airports and cruise ports, and secret hygiene while the others defend their shortcuts.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Claire', 'Stuart', 'Devon', 'Maya', 'Larry'],
  },
  {
    id: 'self-hosted-family-tech',
    title: '5-Host Roundtable: Running Home Tech That Normal Families Actually Use',
    subtitle: '5 Hosts in the Booth · Zero-Downtime Wife-Approval Engineering',
    premise:
      'Five hosts debate where self-hosting shines (Pi-hole, Tailscale, local LLMs, Immich, Navidrome, private git) versus where over-engineered homelabs break dinner-table peace.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Anna', 'Devon', 'Claire', 'Nora', 'Larry'],
  },
  {
    id: 'ai-agents-2026-reality',
    title: '5-Host Roundtable: Persistent AI Teammates vs. One-Shot Chatbots',
    subtitle: '5 Hosts in the Booth · Memory, Rules & Autonomous Loops',
    premise:
      'Five hosts dissect why stateless chatbots feel like Groundhog Day while persistent agent systems with shared memory, constitutional rules, and local GPU offload actually compound over months.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Nora', 'Anna', 'Stuart', 'Vera', 'Larry'],
  },
  {
    id: 'open-source-burnout-and-joy',
    title: '5-Host Roundtable: Why Weird Small Open-Source Tools Beat Enterprise Bloat',
    subtitle: '5 Hosts in the Booth · Indie Builders & Weekend Repos',
    premise:
      'Five hosts celebrate tiny sharp single-purpose CLI/TUI tools, solo maintainers shipping faster than 400-person SaaS orgs, and why the joy of personal computing is roaring back.',
    ratedR: false,
    targetMinutes: 3,
    preferredHosts: ['Vera', 'Maya', 'Marcus', 'Nora', 'Larry'],
  },
  {
    id: 'midnight-tech-hot-takes',
    title: '5-Host Roundtable: Unpopular Tech Opinions That Will Get Us Cancelled',
    subtitle: '5 Hosts in the Booth · Rated-R Unfiltered Lightning Round',
    premise:
      'Every host drops their spiciest, most indefensible engineering opinion — from hating Kubernetes for 3-container apps to calling microservices resume-driven development — while the rest of the table tears it apart.',
    ratedR: true,
    targetMinutes: 3,
    preferredHosts: ['Stuart', 'Vera', 'Devon', 'Maya', 'Larry'],
  },
];

export interface RoundtableStitchTurn {
  kind: 'turn';
  speaker: SpeakerSlot;
  name: string;
  voice: string;
  text: string;
}

export interface RoundtableStitchSfx {
  kind: 'sfx';
  sfx: SfxKind;
}

export type RoundtableStitchItem = RoundtableStitchTurn | RoundtableStitchSfx;

export interface RoundtableDeps {
  studioHost?: HostInfo;
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  priorityDir: string;
  larryVoice: string;
  ollamaChat: FactCheckLlmFn;
  stitchSpokenMp3: (
    items: RoundtableStitchItem[],
    workDir: string,
    outMp3: string,
  ) => Promise<{ durationSec: number; timeline: TranscriptLine[]; sfxCount: number }>;
  scrubPrices: (text: string) => string;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
}

interface RoundtableState {
  talksSinceLast: number;
  totalProduced: number;
  topicDeck: string[];
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export class RoundtableScheduler {
  readonly everyNTalks: number;
  private readonly statePath: string;
  private state: RoundtableState = {
    talksSinceLast: 0,
    totalProduced: 0,
    topicDeck: [],
  };

  constructor(stateDir: string, everyN = Number(process.env.ROUNDTABLE_EVERY_N_TALKS || '22')) {
    this.statePath = join(stateDir, 'roundtable-state.json');
    this.everyNTalks = Number.isFinite(everyN) && everyN >= 4 ? Math.floor(everyN) : 22;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<RoundtableState>;
      const validIds = new Set(ROUNDTABLE_TOPICS.map((t) => t.id));
      this.state = {
        talksSinceLast: Number(raw.talksSinceLast) || 0,
        totalProduced: Number(raw.totalProduced) || 0,
        topicDeck: Array.isArray(raw.topicDeck) ? raw.topicDeck.filter((id) => validIds.has(id)) : [],
      };
    } catch {}
    if (this.state.topicDeck.length === 0) {
      this.state.topicDeck = shuffle(ROUNDTABLE_TOPICS.map((t) => t.id));
    }
  }

  private async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  isDue(lastSegmentWasSpecial: boolean): boolean {
    if (lastSegmentWasSpecial) return false;
    return this.state.talksSinceLast >= this.everyNTalks;
  }

  async recordOtherTalk(): Promise<void> {
    this.state.talksSinceLast += 1;
    await this.save();
  }

  async recordFailed(): Promise<void> {
    this.state.talksSinceLast = 0;
    await this.save();
  }

  nextTopic(): RoundtableTopic {
    if (this.state.topicDeck.length === 0) {
      this.state.topicDeck = shuffle(ROUNDTABLE_TOPICS.map((t) => t.id));
    }
    const id = this.state.topicDeck[0]!;
    return ROUNDTABLE_TOPICS.find((t) => t.id === id) || ROUNDTABLE_TOPICS[0]!;
  }

  async recordCompleted(): Promise<void> {
    this.state.topicDeck.shift();
    if (this.state.topicDeck.length === 0) {
      this.state.topicDeck = shuffle(ROUNDTABLE_TOPICS.map((t) => t.id));
    }
    this.state.talksSinceLast = 0;
    this.state.totalProduced += 1;
    await this.save();
  }
}

export function pickFiveRoundtableHosts(preferredNames: string[] | undefined, larryVoice: string): HostInfo[] {
  const chosen: CastProfile[] = [];
  const usedIds = new Set<string>();

  for (const nm of preferredNames || []) {
    const p = CORE_CAST_PROFILES.find((c) => c.name.toLowerCase() === nm.trim().toLowerCase());
    if (p && !usedIds.has(p.id)) {
      chosen.push(p);
      usedIds.add(p.id);
    }
  }
  const rest = shuffle(CORE_CAST_PROFILES.filter((c) => !usedIds.has(c.id)));
  while (chosen.length < 5 && rest.length > 0) {
    const next = rest.shift()!;
    chosen.push(next);
    usedIds.add(next.id);
  }

  const slotPool: SpeakerSlot[] = ['host1', 'host2', 'host3', 'host4', 'host5'];
  let slotIdx = 0;
  return chosen.slice(0, 5).map((p) => {
    const slot: SpeakerSlot = p.id === 'larry' ? 'larry' : slotPool[slotIdx++] || 'host5';
    return {
      slot,
      name: p.name,
      role: p.role,
      voice: p.id === 'larry' ? larryVoice : p.voice,
    };
  });
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseRoundtableDialogue(raw: string, hosts: HostInfo[]): RoundtableStitchItem[] {
  const out: RoundtableStitchItem[] = [];
  const matchers = hosts.map((h) => ({
    host: h,
    re: new RegExp(
      `^(?:\\s*(?:[-*•]+|#{1,4}|(?:turn\\s*)?\\d+[.):-])\\s*)?(?:\\*\\*|__)?${escapeRe(h.name)}(?:\\s*\\([^)]{1,40}\\))?(?:\\*\\*|__)?\\s*:\\s*(?:\\*\\*|__)?\\s*(.*)$`,
      'i',
    ),
  }));

  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const sfxOnly = /^\s*(?:\*\*|__)?\[SFX\s*:\s*([A-Z0-9_]+)\](?:\*\*|__)?\s*$/i.exec(trimmed);
    if (sfxOnly) {
      const k = sfxOnly[1]!.toUpperCase() as SfxKind;
      if (VALID_SFX_KINDS.has(k) && out[out.length - 1]?.kind !== 'sfx') {
        out.push({ kind: 'sfx', sfx: k });
      }
      continue;
    }

    for (const { host, re } of matchers) {
      const m = re.exec(trimmed);
      if (!m) continue;
      let body = (m[1] || '').trim();
      const inlineSfx = /\[SFX\s*:\s*([A-Z0-9_]+)\]/i.exec(body);
      let trailSfx: SfxKind | null = null;
      if (inlineSfx) {
        const k = inlineSfx[1]!.toUpperCase() as SfxKind;
        if (VALID_SFX_KINDS.has(k)) trailSfx = k;
        body = body.replace(/\[SFX\s*:\s*[A-Z0-9_]+\]/gi, ' ');
      }
      const text = mixUpOverusedAdjectives(cleanDisplay(body.replace(/^["']|["']$/g, '')));
      if (text.length >= 4) {
        out.push({
          kind: 'turn',
          speaker: host.slot,
          name: host.name,
          voice: host.voice,
          text,
        });
        if (trailSfx) out.push({ kind: 'sfx', sfx: trailSfx });
      }
      break;
    }
  }
  return out;
}

export function roundtableBudget(targetMinutes: number): {
  clampedMinutes: number;
  targetMinTurns: number;
  targetMaxTurns: number;
  hardMaxTurns: number;
  hardMaxWords: number;
  maxTokens: number;
} {
  const clampedMinutes = Math.max(2, Math.min(6, Math.round(Number(targetMinutes) || 3)));
  if (clampedMinutes <= 3) {
    return {
      clampedMinutes,
      targetMinTurns: 12,
      targetMaxTurns: 16,
      hardMaxTurns: 18,
      hardMaxWords: 460,
      maxTokens: 1050,
    };
  }
  if (clampedMinutes <= 4) {
    return {
      clampedMinutes,
      targetMinTurns: 16,
      targetMaxTurns: 20,
      hardMaxTurns: 22,
      hardMaxWords: 580,
      maxTokens: 1300,
    };
  }
  return {
    clampedMinutes,
    targetMinTurns: 20,
    targetMaxTurns: 26,
    hardMaxTurns: 28,
    hardMaxWords: 780,
    maxTokens: 1650,
  };
}

/**
 * Hard mechanical cap on roundtable turns and total spoken words so a chatty
 * local LLM can NEVER produce a 70-turn, 8-minute rambling loop.
 */
export function capRoundtableItems(
  items: RoundtableStitchItem[],
  hardMaxTurns: number,
  hardMaxWords: number,
): RoundtableStitchItem[] {
  const out: RoundtableStitchItem[] = [];
  let keptTurns = 0;
  let keptWords = 0;

  for (const item of items) {
    if (item.kind === 'sfx') {
      if (out.length > 0 && out[out.length - 1]?.kind !== 'sfx') {
        out.push(item);
      }
      continue;
    }
    const words = item.text.trim().split(/\s+/).filter(Boolean).length;
    if (keptTurns >= hardMaxTurns) break;
    if (keptTurns >= 10 && keptWords + words > hardMaxWords) break;
    out.push(item);
    keptTurns += 1;
    keptWords += words;
  }

  while (out.length > 0 && out[out.length - 1]?.kind === 'sfx') {
    out.pop();
  }
  return out;
}

export async function buildRoundtableSegment(
  seq: number,
  topic: RoundtableTopic,
  deps: RoundtableDeps,
  opts: {
    priority?: boolean;
    customPrompt?: string;
    extraContext?: string;
    recordScheduler?: RoundtableScheduler;
  } = {},
): Promise<SegmentMeta> {
  const hosts = pickFiveRoundtableHosts(topic.preferredHosts, deps.larryVoice);
  if (deps.studioHost) {
    const seat = hosts.findIndex(h => h.slot === 'host1');
    if (seat >= 0) hosts[seat] = { ...deps.studioHost, slot:'host1' };
  }
  const hostLabels = hosts.map((h) => h.name.toUpperCase());
  const ts = Date.now();
  const id = opts.priority
    ? `000000-boss-roundtable-${ts}`
    : `${String(seq).padStart(6, '0')}-roundtable-${ts}`;
  const outDir = opts.priority ? deps.priorityDir : deps.queueDir;
  const workDir = join(deps.tmpDir, `roundtable-${ts}`);
  await mkdir(workDir, { recursive: true });

  const sfxPalette = formatPromptSfxPalette('larry', 14);
  const bios = hosts
    .map((h) => {
      const prof = CORE_CAST_PROFILES.find((p) => p.name.toLowerCase() === h.name.toLowerCase());
      return `- ${h.name.toUpperCase()}: ${prof?.promptSnippet || `${h.name} (${h.role})`}`;
    })
    .join('\n');

  const budget = roundtableBudget(topic.targetMinutes);
  const cruiseUndertone = await buildLiveCruiseUndertonePrompt(deps.stateDir, { segmentKind: 'roundtable' }).catch(() => '');
  const ratedRBlock = topic.ratedR
    ? `RATED-R LATE-NIGHT STUDIO HEAT (AUTHORIZED BY FRED):
- Take the gloves ALL THE WAY OFF! Hosts can curse naturally (bullshit, damn, hell, shit, ass, pissed, fucking, goddamn) like five close friends tearing into each other on uncensored late-night FM radio.
- Be hilarious, razor-sharp, petty, specific, and affectionate-but-brutal — ZERO slurs, ZERO hate speech, pure authentic comedy roast energy!`
    : `ENERGY: Lively, sharp, fast-moving 5-way late-night FM roundtable with genuine disagreement, quick interruptions, and zero corporate fluff.`;

  const system = `You are writing a tight, punchy, high-energy ${budget.clampedMinutes}-MINUTE 5-HOST LIVE RADIO ROUNDTABLE for NIX/FM (NixFM.com).

${cruiseUndertone ? `${cruiseUndertone}\n\n` : ''}ALL FIVE HOSTS IN THE STUDIO BOOTH (EVERY SINGLE ONE MUST SPEAK 2 TO 4 TIMES!):
${bios}

${ratedRBlock}

FORMAT & PACING RULES (STRICT — DO NOT RAMBLE!):
- LENGTH CAP (HARD RULE): Write EXACTLY ${budget.targetMinTurns} to ${budget.targetMaxTurns} short, punchy turns TOTAL (under ${budget.hardMaxWords} words total, roughly ${budget.clampedMinutes} minutes on air!). Keep every turn tight (1 to 2 crisp sentences). NEVER drag on, NEVER pad, NEVER loop!
- ZERO REPEATED JOKES OR LOOPING LINES: Hit each roast, comeback, or metaphor ONCE and move forward — NEVER recycle the same gag (like repeating "tmux", "packets", "black hole", or "the void") across multiple turns. Build fast to a killer peak, then wrap cleanly!
- EVERY spoken line MUST start with one of these EXACT 5 prefixes: ${hostLabels.map((l) => `"${l}: "`).join(', ')}.
- Rotate briskly across ALL FIVE HOSTS so nobody disappears! Let hosts jump on each other's jokes, pile on, disagree, and roast each other AND the main subject.
- Include 2 to 3 standalone [SFX:...] cues on their own lines using ONLY tags from:
  ${sfxPalette}
- NEVER write stage directions like (laughs), (giggles), (excitedly), [chuckles], or *groans*.
- REAL-WORLD LOGIC: Every everyday analogy or metaphor must make real-world physical sense (toasters make toast, fridges keep food cold).
- LEAN INTO EVERY HOST'S DISTINCT PERSONALITY (Stuart's deadpan existential dread, Anna's bubbly triple-matcha joy, Nora's always-right red-string conspiracy theories with receipts, Devon's grumpy bare-metal fuse, Vera's fiery synthwave comebacks, Claire's icy security snipes, Maya's couture UX drama, Marcus's exhausted referee sighs, Larry's deadpan lizard pot-stirring) AND weave in real callbacks from the LIVE STUDIO CONTEXT below!
- NEVER mention dollar prices, private IPs, secrets, BlueAlly, Nutanix, or Daniel Miessler. NEVER imply Fred created Omarchy (DHH & Basecamp created Omarchy).
- Current Omarchy Linux version is ${formatSpokenOmarchyVersion()}. Larry was named January 8, 2026 (under 1 year old).
- Speak crisp, natural, contractions-heavy spoken radio English with punchy pacing (!, ?, ...).`;

  const prompt = [
    buildCanonicalFactAnchor(),
    opts.extraContext ? `\nLIVE STUDIO CONTEXT:\n${opts.extraContext}` : '',
    `\nROUNDTABLE TITLE: ${topic.title}`,
    `PREMISE: ${topic.premise}`,
    opts.customPrompt ? `FRED'S DIRECT STUDIO ORDER: "${opts.customPrompt}"` : '',
    `\nWRITE THE COMPLETE, TIGHT ${budget.clampedMinutes}-MINUTE ROUNDTABLE NOW (${budget.targetMinTurns} to ${budget.targetMaxTurns} snappy turns, <= ${budget.hardMaxWords} words TOTAL): Open hot with all five hosts (${hosts.map((h) => h.name).join(', ')}) packed around the console, give EVERY host 2 to 4 sharp lines with ZERO repeated jokes, hit one hilarious climax, and close cleanly on the final 1-2 turns tossing straight back into NIX/FM (NixFM.com)!`,
  ]
    .filter(Boolean)
    .join('\n');

  console.log(
    `[roundtable] Generating tight ${budget.clampedMinutes}-min 5-host roundtable "${topic.title}" (cap=${budget.hardMaxTurns} turns / ${budget.hardMaxWords}w, hosts=${hosts.map((h) => `${h.name}:${h.voice}`).join(', ')})`,
  );

  let best: RoundtableStitchItem[] = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const raw = await deps.ollamaChat(system, prompt, budget.maxTokens);
    const parsed = parseRoundtableDialogue(raw, hosts);
    const turns = parsed.filter((x) => x.kind === 'turn');
    if (deps.studioHost && !turns.some(t => t.kind === 'turn' && t.voice === deps.studioHost!.voice)) continue;
    if (turns.length > best.filter((x) => x.kind === 'turn').length) best = parsed;
    if (turns.length >= Math.min(10, budget.targetMinTurns)) {
      best = parsed;
      break;
    }
    console.warn(`[roundtable] Attempt ${attempt}/3 short (${turns.length} turns) — retrying`);
  }

  const combinedRaw = capRoundtableItems(best, budget.hardMaxTurns, budget.hardMaxWords);
  const rawTurns = combinedRaw.filter((x): x is RoundtableStitchTurn => x.kind === 'turn');
  if (rawTurns.length < 6) {
    throw new Error(`Roundtable produced too few turns (${rawTurns.length})`);
  }

  // Fact-check & price-scrub all turns cleanly
  const fc = await factCheckScriptTurns({
    turns: rawTurns.map((t) => ({ ...t, text: deps.scrubPrices(t.text) })),
    segmentType: 'qa',
    title: topic.title,
    groundingContext: `${topic.premise}\n${opts.customPrompt || ''}`,
    ollamaChat: deps.ollamaChat,
    stateDir: deps.stateDir,
  });

  let idx = 0;
  const finalItems: RoundtableStitchItem[] = [];
  for (const item of combinedRaw) {
    if (item.kind === 'sfx') {
      finalItems.push(item);
    } else {
      const checked = fc.turns[idx++];
      if (checked) finalItems.push(checked);
    }
  }

  const outMp3 = join(outDir, `${id}.mp3`);
  const [{ durationSec, timeline, sfxCount }, artRes] = await Promise.all([
    deps.stitchSpokenMp3(finalItems, workDir, outMp3),
    deps.generateArt
      ? deps.generateArt({
          segmentId: id,
          title: topic.title,
          subtitle: `5-Host Roundtable · ${hosts.map((h) => h.name).join(', ')}`,
          topicSummary: `Five lively radio hosts packed together around a glowing dark-cyber broadcast mixing console in a late-night Atlanta FM studio, warm amber and emerald studio lighting, five microphones hot, high-energy comedy roast roundtable atmosphere`,
          sourceUrl: 'https://radio.nixfred.com',
          hosts: hosts.map((h) => h.name),
          kind: 'larry',
        })
      : Promise.resolve(null),
  ]);

  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: topic.title,
    subtitle: `5-Host Roundtable · ${hosts.map((h) => h.name).join(' · ')}${topic.ratedR ? ' · Rated R' : ''}`,
    sourceUrl: 'https://radio.nixfred.com',
    sourceLabel: 'NIX/FM 5-Host Roundtable',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date(ts).toISOString(),
    ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
    verifiedFred: Boolean(opts.priority),
    hosts,
    lines: timeline,
  };

  await writeFileAtomic(join(outDir, `${id}.json`), JSON.stringify(meta, null, 2));
  if (opts.recordScheduler) {
    await opts.recordScheduler.recordCompleted();
  }
  console.log(
    `[roundtable] Built 5-HOST ROUNDTABLE ${id}: "${meta.title}" (${meta.durationSec}s = ${(meta.durationSec / 60).toFixed(2)}m, ${timeline.length} turns, ${sfxCount} SFX, hosts=${hosts.map((h) => h.name).join(',')})`,
  );
  return meta;
}
