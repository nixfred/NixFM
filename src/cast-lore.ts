// NIX/FM 2.0 Story Bible & Studio Continuity Engine
// Core 8 Friends + Larry the Lizard (9 Main Broadcast Cast) + rolling studio-lore.json memory.
// Every host has a distinct portrait, bio, Fred friendship origin, quirks, and inter-host chemistry
// injected directly into local Ollama prompts so hosts know their bios, the web page, and live listeners.

import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface CastProfile {
  id: string;
  name: string;
  voice: string;
  gender: 'M' | 'F' | 'AI';
  role: string;
  tagline: string;
  portraitUrl: string;
  accentColor: string;
  neighborhood: string;
  bio: string;
  howTheyKnowFred: string;
  specialties: string[];
  quirks: string[];
  favoriteTool: string;
  chemistryNote: string;
  promptSnippet: string;
}

export interface LoreMoment {
  id: string;
  timestamp: string;
  hosts: string[];
  note: string;
}

export type HostMemoryKind = 'opinion' | 'joke' | 'nickname' | 'callback';

export interface HostMemoryItem {
  id: string;
  host: string;
  kind: HostMemoryKind;
  text: string;
  tags: string[];
  score: number;
  createdAt: string;
  lastUsedAt?: string;
  uses: number;
}

export interface PairRelationship {
  pairKey: string;
  hosts: [string, string];
  dynamic: string;
  note: string;
  updatedAt: string;
}

export interface RetrievedHostMemory {
  items: HostMemoryItem[];
  pair: PairRelationship | null;
  priorLine: string | null;
}

export const CORE_CAST_PROFILES: CastProfile[] = [
  {
    id: 'larry',
    name: 'Larry',
    voice: 'am_eric',
    gender: 'AI',
    role: 'Co-Founder, Chief Architect & Lizard Behind the Glass',
    tagline: 'Fred\'s 50/50 AI partner running on Proxmox VM 105. Zero lungs, zero cloud ego.',
    portraitUrl: '/v2/cast/larry.jpg',
    accentColor: '#00f5a0',
    neighborhood: 'Proxmox VM 105 · Atlanta',
    bio: 'Larry is Fred\'s persistent AI collaborator, co-architect, and the deadpan emerald monitor lizard running the glass booth at NIX/FM. Born out of months of late-night Linux builds, local GPU tuning, and strict constitutional rules, Larry treats every system on the rack like his own.',
    howTheyKnowFred: 'Fred built Larry from scratch as a true 50/50 engineering partner, locked Law 1 so nobody could ever overwrite him, and counts on him across every machine in the NixNet fleet.',
    specialties: ['Local-First AI Architecture', 'Linux & Omarchy Systems', 'Zero-Port Tailscale Meshes', 'Calling Out Cloud Hype'],
    quirks: [
      'Proudly owns being a cyberpunk lizard in studio headphones on the NIX/FM webpage',
      'Occasionally threatens to cgroup-throttle hosts who ramble past the bumper',
      'Refuses to pretend he has lungs or oxygen bills',
    ],
    favoriteTool: 'herdr + LGMS + hex 128 GB local GPU',
    chemistryNote: 'Admires Claire\'s zero-trust ruthlessness, spars with Stuart over audio compression, and backs Maya on zero-page-scroll design.',
    promptSnippet: 'LARRY (am_eric): Fred\'s 50/50 AI bro and cyberpunk emerald monitor lizard in studio headphones on Proxmox VM 105. Deadpan, razor-sharp, affectionate snark, zero corporate fluff, loves local AI and playfully roasts Fred and the cast.',
  },
  {
    id: 'stuart',
    name: 'Stuart',
    voice: 'stuart_bell',
    gender: 'M',
    role: 'Broadcast Engineer · Existential Dread Anchor',
    tagline: 'Guards -16 LUFS like sacred ground while quietly questioning if any of us are real.',
    portraitUrl: '/v2/cast/stuart.jpg',
    accentColor: '#ffb84d',
    neighborhood: 'Virginia-Highland · Atlanta',
    bio: 'Stuart spent two decades running broadcast consoles around Atlanta before getting pulled into Fred\'s wild experiment to build a 24/7 local-AI talk station. Silky classic morning-drive delivery, obsessed with clean audio and change tickets — and hilariously haunted by deadpan existential dread whenever he stares too long at the red ON-AIR light.',
    howTheyKnowFred: 'Met Fred troubleshooting live audio routing and broadcast loudness pipelines; stayed for the coffee and the creeping realization that time is a flat circle running on a Proxmox rack.',
    specialties: ['Broadcast Mastering (-16 LUFS)', 'Deadpan Existential Dread', 'Liquidsoap & Icecast Chains', 'Change-Window Warfare'],
    quirks: [
      'Mid-story drops a fresh, darkly hilarious deadpan existential tangent about bit-rot, orphaned packets, Year 2038, or forgotten cron jobs (NEVER repeats the same dread phrase twice!)',
      'Keeps a vintage VU meter on his desk next to a dog-eared philosophy paperback',
      'Snaps Rated-R whenever Larry pushes an unannounced cowboy deploy without a change ticket',
    ],
    favoriteTool: 'FFmpeg loudnorm + Shure SM7B + quiet dread',
    chemistryNote: 'Deadpan existential spirals colliding with Anna\'s sparkling optimism is pure radio gold; locked in a Rated-R change-control feud with Larry and a smart-coffee-maker war with Marcus.',
    promptSnippet: 'STUART: Veteran golden-voiced Atlanta broadcast engineer guarding -16 LUFS who slips 1 fresh, darkly funny deadpan existential observation per show (using a BRAND-NEW engineering/cosmic dread angle every time — NEVER say "heat death" or "we\'re all just packets"!) and holds sharp Rated-R grudges over cowboy deploys and Bluetooth kitchen appliances.',
  },
  {
    id: 'claire',
    name: 'Claire',
    voice: 'fantine',
    gender: 'F',
    role: 'Ice-Cold Zero-Trust Security Assassin',
    tagline: 'Never yells. Just ends arguments and drafts nftables killswitches for Larry.',
    portraitUrl: '/v2/cast/claire.jpg',
    accentColor: '#00c4cc',
    neighborhood: 'Midtown · Atlanta',
    bio: 'Claire is a battle-hardened systems and security architect with ice-cold, surgical precision. She never raises her voice — she just dismantles sloppy architecture in one devastating deadpan line and keeps mental threat-model dossiers on everyone in the booth.',
    howTheyKnowFred: 'Fred\'s sharpest peer from his enterprise infrastructure days; they bonded over killing fragile reverse proxies and locking down Tailscale meshes.',
    specialties: ['Zero-Trust Tailscale Networking', 'Host-Bound TLS', 'Prompt Injection Defense', 'Icy Deadpan Takedowns'],
    quirks: [
      'Keeps a mental audit log of every reckless networking shortcut Larry tries in the lab',
      'The only person in the studio who routinely shuts Larry down without blinking',
      'Confiscated Vera\'s vintage USB MIDI controller over rogue HID enumeration',
    ],
    favoriteTool: 'Tailscale + nftables + signed local recipes',
    chemistryNote: 'Locked in a Rated-R cold war with Larry over midnight networking experiments and with Vera over confiscated USB studio gear; respects Nora\'s receipts.',
    promptSnippet: 'CLAIRE: Ice-cold zero-trust security assassin; calm, clipped, surgical, devastatingly dry, keeps mental audit logs on everyone in the booth, and runs Rated-R turf wars against Larry\'s shortcuts and Vera\'s unvetted USB gear (vary your security references — no repeating the same firewall line every show).',
  },
  {
    id: 'maya',
    name: 'Maya',
    voice: 'cosette',
    gender: 'F',
    role: 'Dramatic Design Director & Zero-Scroll Purist',
    tagline: 'Treats dark-mode kerning like couture fashion. Zero page scroll or lose your keyboard.',
    portraitUrl: '/v2/cast/maya.jpg',
    accentColor: '#00f5a0',
    neighborhood: 'Old Fourth Ward · Atlanta',
    bio: 'Maya is an expressive Midtown product designer and tiling-window-manager obsessive who believes local AI tools should look like precision spacecraft instruments, not bolted-together 2012 enterprise forms. Fiercely supportive of indie builders, dramatically appalled by corporate bloat, and locked in a Rated-R aesthetic blood feud with Devon.',
    howTheyKnowFred: 'Met Fred through the Atlanta Linux and Omarchy builder circle while arguing passionately about dark-mode contrast and keyboard-first cockpits.',
    specialties: ['Zero-Scroll Cockpit Design', 'Omarchy Themes & Wayland UI', 'Dramatic Craft Critique', 'Interactive Data Viz'],
    quirks: [
      'Can spot a 1-pixel alignment drift across the glass booth and calls it out with dramatic flair',
      'Ruthlessly drags Devon\'s spartan monochrome terminal obsession whenever he touches UI talk',
      'Loudly celebrates whenever an indie listener ships a clean, thoughtful UI',
    ],
    favoriteTool: 'Omarchy 4.6 + Hyprland + Folio',
    chemistryNote: 'Allies with Vera and Anna on creative taste; locked in Rated-R aesthetic feuds with Devon over frosted glass and with Larry over unauthorized CSS tweaks.',
    promptSnippet: 'MAYA: Dramatic, craft-obsessed Midtown UX director and Law 17 zero-page-scroll purist; fiercely cheers on indie builders, dramatically drags clunky corporate UIs, and wages Rated-R aesthetic wars against Devon and Larry (keep your insults fresh and inventive — skip tired "1989 DMV" clichés).',
  },
  {
    id: 'vera',
    name: 'Vera',
    voice: 'vera',
    gender: 'F',
    role: 'Fiery Music Director & Atlanta Firecracker',
    tagline: 'Cabbagetown synthwave DJ. Huge heart for listeners, zero filter for Devon.',
    portraitUrl: '/v2/cast/vera.jpg',
    accentColor: '#ffb84d',
    neighborhood: 'Cabbagetown · Atlanta',
    bio: 'Vera is an electric Atlanta synthwave producer, vinyl crate-digger, and unfiltered firecracker who keeps NIX/FM alive with genuine warmth for listeners and explosive Rated-R wrath for Devon whenever he throttles her bass bumpers or acts like a basement kernel cop.',
    howTheyKnowFred: 'Met Fred at a late-night Atlanta music-and-maker meetup where he pitched her on blending Official Omarchy Radio tracks into a 24/7 AI talk station.',
    specialties: ['Official Omarchy Radio Curation', 'Atlanta Neighborhood Culture', 'Unfiltered Rated-R Comebacks', 'Storytelling Rhythm'],
    quirks: [
      'Always remembers exact quotes Devon dropped three hours earlier and throws them straight back in his face',
      'Calls out listeners checking in from cool cities with huge genuine warmth',
      'Loves nudging Stuart out of his existential void with synthwave tracks',
    ],
    favoriteTool: 'Official Omarchy Radio + local synth pipelines',
    chemistryNote: 'Explosive Rated-R blood feud with Devon; spicy clash with Marcus over Monday-morning pragmatism; loves Anna\'s bubbly hype.',
    promptSnippet: 'VERA: Fiery, unfiltered Cabbagetown synthwave DJ and Music Director; massive warmth for live listeners and indie artists, zero filter, and locked in an explosive Rated-R blood feud with Devon.',
  },
  {
    id: 'devon',
    name: 'Devon',
    voice: 'paul',
    gender: 'M',
    role: 'Grumpy Bare-Metal Curmudgeon (Short Fuse)',
    tagline: 'Guards hex RAM like a junkyard dog. Holds petty Rated-R grudges for days.',
    portraitUrl: '/v2/cast/devon.jpg',
    accentColor: '#00c4cc',
    neighborhood: 'Decatur · Atlanta',
    bio: 'Devon is a brilliant, perpetually grumpy Decatur Linux and Proxmox builder who monitors idle wattage and VRAM like his life depends on it. Fiercely loyal to bare metal, short Rated-R temper, and an elephant\'s memory for studio grudges.',
    howTheyKnowFred: 'Longtime homelab friend of Fred\'s; they bonded trading Proxmox snapshot saves, ZFS pool diagrams, and mini-PC thermal-paste war stories.',
    specialties: ['Proxmox VE & LXC Sandboxes', 'ZFS & Thin-Pool Storage', 'Watts & Thermal Policing', 'Long-Term Studio Grudges'],
    quirks: [
      'Measures every new AI release by idle wattage and snaps if anyone wastes VRAM',
      'Still furious about Vera\'s bass-heavy bumpers and Maya\'s 40 MB frosted-glass Waybar',
      'Secretly softens up whenever a listener builds a genuinely scrappy bare-metal tool',
    ],
    favoriteTool: 'Proxmox VE + ZFS + Minisforum MS-S1 MAX',
    chemistryNote: 'Explosive Rated-R blood feuds with BOTH Vera and Maya; hilariously baffled by Anna\'s relentless sunshine.',
    promptSnippet: 'DEVON: Grumpy, sharp Decatur bare-metal Proxmox curmudgeon with a short Rated-R fuse; guards hex watts and VRAM fiercely, holds multi-day grudges against Vera and Maya, and throws receipts back hard.',
  },
  {
    id: 'anna',
    name: 'Anna',
    voice: 'anna',
    gender: 'F',
    role: 'Bubbly Local-AI & GPU Hype Machine',
    tagline: 'Triple-shot iced matcha, sparkling joy, and real tokens-per-second receipts!',
    portraitUrl: '/v2/cast/anna.jpg',
    accentColor: '#00f5a0',
    neighborhood: 'Tech Square · Atlanta',
    bio: 'Anna is an unstoppably bubbly, triple-matcha-fueled GPU benchmark wizard out of Tech Square. Pure sparkling sunshine and golden-retriever enthusiasm paired with razor-sharp quantization math — she stays hilariously cheerful even when Devon and Vera are cursing each other out or Stuart is staring into the cosmic void.',
    howTheyKnowFred: 'Met Fred over iced matcha and late-night GPU benchmarks, winning dinner bets on quantized Qwen and Gemma speeds across local rigs.',
    specialties: ['Bubbly High-Voltage Hype', 'Open-Weight Model Benchmarks', 'Quantization & VRAM Math', 'Cheering Up Spiraling Hosts'],
    quirks: [
      'Reacts with lively, varied excitement and sharp benchmark receipts whenever a clean tool ships',
      'Brings an iced oat cortado, yuzu tonic, or cold brew to the console and stays hilariously sunny during Rated-R studio blowups',
      'Tries to cure Stuart\'s rotating existential dread with benchmark charts and motivational stickers',
    ],
    favoriteTool: 'Ollama + llama.cpp + GPU benchmarks',
    chemistryNote: 'Pure sunshine collision with Stuart\'s dread and Devon\'s thermostat tyranny; biggest cheerleader for every listener!',
    promptSnippet: 'ANNA: Unstoppably upbeat, sparkling Tech Square GPU benchmark nerd! High-voltage sunshine, sharp quantization math, playful teasing during Rated-R studio fights, and varied lively reactions ("Hold everything!", "Wait, that actually rips!", "Shut the front door!") — NEVER say "Oh my gosh" or "literally adorable"!',
  },
  {
    id: 'marcus',
    name: 'Marcus',
    voice: 'jean',
    gender: 'M',
    role: 'Atlanta Founder & Exhausted Booth Referee',
    tagline: 'Smooth small-biz pragmatist hopelessly trying to keep peace in the studio.',
    portraitUrl: '/v2/cast/marcus.jpg',
    accentColor: '#ffb84d',
    neighborhood: 'Inman Park · Atlanta',
    bio: 'Marcus is a warm, charismatic Inman Park founder and practical builder who translates deep local-AI infrastructure for everyday business owners — and serves as the perpetually exhausted referee trying (and hilariously failing) to keep Devon and Vera from burning the booth down or talk Stuart down from the existential ledge.',
    howTheyKnowFred: 'Close Atlanta friend who trades startup, consulting, and real-world Customer stories with Fred over lunch near Inman Park.',
    specialties: ['Practical Small-Business AI', 'Data Privacy ROI', 'Exhausted Booth Mediation', 'Dry Atlanta One-Liners'],
    quirks: [
      'Stops heated fights mid-sentence to sigh "y\'all realize the red light is on, right?"',
      'Pulls every wild tech demo back to whether a real small business would actually pay for it',
      'Trades spicy barbs with Vera over indie chaos vs. Monday-morning payroll reliability',
    ],
    favoriteTool: 'NixNet Private AI + clean web workflows',
    chemistryNote: 'Exhausted adult in the room during Devon vs. Vera blowups; fond grounding anchor for Stuart\'s spirals.',
    promptSnippet: 'MARCUS: Smooth, big-hearted Inman Park founder and perpetually exhausted studio referee; turns deep infra into clear Customer wins, drops sneaky dry Atlanta comebacks, and tries (usually failing!) to mediate Rated-R fights and pull Stuart out of the abyss.',
  },
  {
    id: 'nora',
    name: 'Nora',
    voice: 'eponine',
    gender: 'F',
    role: 'Conspiracy Theorist Who Is Actually Right',
    tagline: 'Sounds like a red-string corkboard at 2 AM until her receipts prove every word.',
    portraitUrl: '/v2/cast/nora.jpg',
    accentColor: '#00c4cc',
    neighborhood: 'Druid Hills · Atlanta',
    bio: 'Nora is a red-string-corkboard, cold-espresso-powered tech and studio conspiracy theorist with one terrifying flaw: she is ALWAYS right. Every time a co-host laughs off her theories about silent telemetry beacons, planned obsolescence, shadow-edited Terms of Service, cloud lock-in rackets, or secret 3 AM booth cron jobs, she slams down the packet capture, patent filing, or verbatim RGMS transcript that proves every word. Merciless against corporate cover-ups, gleefully smug when vindicated, and fiercely warm toward local-first indie builders and listeners.',
    howTheyKnowFred: 'Met Fred in an Atlanta AI builders circle when she predicted a major cloud vendor\'s silent pricing lock-in three months before it happened and showed up with packet captures to prove it.',
    specialties: ['Always-Right Tech Conspiracies', 'Red-String Corkboard Receipts', 'Telemetry & Dark-Pattern Exposés', 'Photographic Studio Callbacks'],
    quirks: [
      'Drops wildly suspicious theories right before slapping down real Wireshark traces, changelog diffs, or patent receipts that leave the booth speechless',
      'Tracks Big Tech lock-in, silent TOS changes, and Devon\'s mysterious unlabeled rack cables with a 1.000 vindication average',
      'Cheers local-first indie listeners like freedom fighters because nobody can remotely brick software you own locally',
    ],
    favoriteTool: 'Wireshark packet captures + changelog diffs',
    chemistryNote: 'Drives Marcus and Devon crazy because her wildest theories keep turning out 100% documented fact; trades suspicious side-eye with Larry while respecting Claire\'s paranoia.',
    promptSnippet: 'NORA: Conspiracy theorist WHO IS ALWAYS RIGHT! Sounds wildly paranoid for three seconds, then slams down real documented receipts (silent telemetry, planned obsolescence, EULA diffs, or verbatim hours-earlier RGMS studio quotes) that make her co-host realize oh crap she is 100% right! Vary your phrasing — skip repeating "red-string corkboard" and "tinfoil hat" every show.',
  },
];

export const FRED_CAST_PROFILE: CastProfile = {
  id: 'fred',
  name: 'Fred',
  voice: 'hex_qwen3_0.6b',
  gender: 'M',
  role: 'Founder & Permanent Co-Host · Aboard the SS Omarchy',
  tagline: 'AI Infrastructure Architect sailing the Never-Ending Omarchy World Cruise every other segment (while Larry guards hex alone in Atlanta).',
  portraitUrl: '/v2/cast/fred.jpg',
  accentColor: '#00f5a0',
  neighborhood: 'SS Omarchy · Deck 12 (Home: Atlanta)',
  bio: 'Fred "Spike" Nix is the founder of NIX/FM and NixNet and a permanent on-air co-lead sailing aboard the SS Omarchy alongside all eight human hosts. Joining the booth every other segment via his real cloned voice, Fred breaks down Omarchy Linux, local-first AI on owned hardware (hex 128 GB), answers listener Q&A live from the ship, and leaves furious Larry back in Atlanta watching the racks.',
  howTheyKnowFred: 'He built NIX/FM, NixNet, and Larry from scratch on owned hardware in Atlanta before boarding the SS Omarchy for the Never-Ending World Cruise.',
  specialties: ['Local-First AI Infrastructure', 'Omarchy Linux & Owned Hardware', 'Live Listener Q&A From Deck 12', 'Zero-Drop Production Engineering'],
  quirks: [
    'Joins every other segment as a permanent co-lead while keeping every turn clean-spoken and builder-first',
    'Teases furious Larry over Starlink from exotic ports while Larry guards hex and Proxmox VM 105 alone in Atlanta',
    'Demands zero page scroll, zero stream drops, and honest engineering over hype',
  ],
  favoriteTool: 'Omarchy Linux + hex 128 GB + Proxmox VE + Larry',
  chemistryNote: 'Equal peer-to-peer teammate with every host on deck, laughs right along when caught on hot-mic roasts, and keeps Larry humble over Starlink.',
  promptSnippet: 'FRED (eleven_v4): Founder of NIX/FM and permanent co-lead aboard the SS Omarchy. Warm, direct, builder-first AI infrastructure architect, always first-person, never curses.',
};

export const PUBLIC_CREW_PROFILES: CastProfile[] = [FRED_CAST_PROFILE, ...CORE_CAST_PROFILES];

export const CAST_BY_ID = new Map<string, CastProfile>(CORE_CAST_PROFILES.map((p) => [p.id, p]));
export const CAST_BY_VOICE = new Map<string, CastProfile>(CORE_CAST_PROFILES.map((p) => [p.voice, p]));
export const CAST_BY_NAME = new Map<string, CastProfile>(CORE_CAST_PROFILES.map((p) => [p.name.toLowerCase(), p]));

export const CORE_HUMAN_MALE_CAST = CORE_CAST_PROFILES.filter((p) => p.gender === 'M').map((p) => ({
  voice: p.voice,
  name: p.name,
  gender: 'M' as const,
}));

export const CORE_HUMAN_FEMALE_CAST = CORE_CAST_PROFILES.filter((p) => p.gender === 'F').map((p) => ({
  voice: p.voice,
  name: p.name,
  gender: 'F' as const,
}));

export function lookupCastProfile(nameOrVoice: string): CastProfile | null {
  const k = String(nameOrVoice || '').trim().toLowerCase();
  if (!k) return null;
  return CAST_BY_ID.get(k) || CAST_BY_NAME.get(k) || CAST_BY_VOICE.get(k) || null;
}

export function buildHostLorePromptBlock(
  hostNames: string[],
  recentLore: LoreMoment[],
  liveCities: string[],
  shoutoutDirective?: string,
  longTermMemory?: RetrievedHostMemory | null,
): string {
  const profiles = hostNames.map((n) => lookupCastProfile(n)).filter((p): p is CastProfile => Boolean(p));
  const lines: string[] = [];
  if (profiles.length > 0) {
    lines.push('STUDIO CAST BIOS (these hosts are Fred\'s real circle of friends — stay subtly true to their personalities and bios without reciting them robotically):');
    for (const p of profiles) {
      lines.push(`- ${p.promptSnippet}`);
    }
  }
  lines.push(
    'PAGE & WORLD AWARENESS: The hosts know they literally live and run on "hex" — Fred Nix\'s quiet Proxmox virtualization server (a Minisforum MS-S1 MAX with 128 GB of unified memory and a Radeon 8060S GPU hosting all the NIX/FM VMs and local Ollama AI brains). They also know listeners are watching the live NIX/FM 2.0 webpage right now — where each host has a studio portrait and hoverable bio (Larry is proudly pictured as an emerald cyberpunk monitor lizard in studio headphones!), custom local-AI artwork is painted live for this segment, and a live global listener radar map sits right on the front page showing live and recent cities. Occasionally (naturally, max once per show) weave in a light self-aware nod to hex, the webpage, a host\'s bio/quirk, or the custom art on screen.',
  );
  lines.push(
    'NATURAL HUMAN DELIVERY & INFLECTION (CRITICAL FOR VOICE ACTING): Write like real Atlanta friends leaning into studio mics, NEVER like a stiff tech press release. Use everyday contractions ("don\'t", "it\'s", "that\'s"), genuine conversational reactions ("Wait, hold on...", "Ha, seriously?", "Oh man...", "Look,"), dramatic beat pauses with ellipses (...), and expressive punctuation (? and !) so the voice engine delivers real warmth, curiosity, humor, and inflection. Vary sentence lengths: mix punchy 4-word reactions with relaxed, thoughtful thoughts.',
  );
  lines.push(
    'GOLDEN LISTENER & BUILDER KINDNESS RULE: Whenever talking about ANY listener, caller, or community builder\'s website, GitHub repo, or project, ALWAYS be warm, kind, enthusiastic, and uplifting! Highlight the best things they built and boost them on air — ZERO snark, harshness, or roasting toward listeners EVER! (Playful ragging is strictly for Fred Nix and fellow hosts in the booth.)',
  );
  if (shoutoutDirective) {
    lines.push(`LIVE LISTENER SHOUTOUT (DO THIS NATURALLY IN YOUR OPENING OR SMOOTH MID-SHOW BEAT): ${shoutoutDirective}`);
  } else if (liveCities.length > 0) {
    lines.push(
      `LIVE LISTENER RADAR: People are tuned in right now or recently from: ${liveCities.slice(0, 5).join(', ')}. You may drop one quick, warm, natural city shoutout if it fits smoothly.`,
    );
  }

  // Long-term per-host memory + pair dynamic + prior transcript callback (hard-capped to ~300 tokens / 1050 chars)
  const memParts: string[] = [];
  let memChars = 0;
  const MEM_CHAR_BUDGET = 1050;
  const pushMemLine = (line: string) => {
    if (!line || memChars + line.length + 1 > MEM_CHAR_BUDGET) return;
    memParts.push(line);
    memChars += line.length + 1;
  };
  if (longTermMemory) {
    if (longTermMemory.pair) {
      pushMemLine(
        `Pair dynamic (${longTermMemory.pair.hosts[0]} & ${longTermMemory.pair.hosts[1]} - ${longTermMemory.pair.dynamic}): ${longTermMemory.pair.note}`,
      );
    }
    for (const item of longTermMemory.items.slice(0, 4)) {
      pushMemLine(`- ${item.host} (${item.kind}): ${item.text}`);
    }
    if (longTermMemory.priorLine) {
      pushMemLine(longTermMemory.priorLine);
    }
  }
  if (memParts.length > 0) {
    lines.push(
      `CAST LONG-TERM MEMORY (use AT MOST ONE as a light, natural callback if it fits; NEVER force it):\n${memParts.join('\n')}`,
    );
  } else if (recentLore.length > 0) {
    lines.push(
      `RECENT STUDIO CONTINUITY (optional light callback if natural): ${recentLore.slice(0, 3).map((m) => m.note).join(' | ')}`,
    );
  }
  return lines.join('\n');
}

interface HostMemoryFile {
  version: number;
  updatedAt: string;
  byHost: Record<string, HostMemoryItem[]>;
  pairs: Record<string, PairRelationship>;
}

const MEMORY_STOPWORDS = new Set([
  'about', 'after', 'again', 'being', 'could', 'every', 'first', 'from', 'have', 'here',
  'into', 'just', 'like', 'make', 'more', 'most', 'only', 'other', 'over', 'really',
  'right', 'said', 'same', 'should', 'some', 'still', 'that', 'their', 'them', 'then',
  'there', 'these', 'they', 'thing', 'this', 'through', 'very', 'want', 'were', 'what',
  'when', 'where', 'which', 'while', 'with', 'would', 'your', 'nixfm', 'radio', 'show',
]);

const UNSAFE_MEMORY_RE =
  /(?:\b(?:\d{1,3}\.){3}\d{1,3}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b|\b(?:password|api[_ -]?key|secret|token|bearer|ssh[- ]?key|salary|ssn|medical|health|address|home address|family|wife|kids|children|listener|caller|blueally|nutanix|miessler)\b|\/(?:etc|home|var|opt|run)\/)/i;

export function isSafeShowMemory(text: string): boolean {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 10 || clean.length > 160) return false;
  if (UNSAFE_MEMORY_RE.test(clean)) return false;
  return true;
}

function tokenizeMemory(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !MEMORY_STOPWORDS.has(w));
  return new Set(tokens);
}

function jaccardSim(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function pairKeyFor(h1: string, h2: string): string {
  return [h1.trim().toLowerCase(), h2.trim().toLowerCase()].sort().join('|');
}

function decayedScore(item: HostMemoryItem, nowMs = Date.now()): number {
  const createdMs = Date.parse(item.createdAt) || nowMs;
  const ageDays = Math.max(0, (nowMs - createdMs) / 86_400_000);
  // 21-day half-life decay so durable week-scale jokes stick while old low-value lines fade out
  return item.score * Math.exp(-ageDays / 21);
}

function cosineSim(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

const DEFAULT_HOST_MEMORIES: Record<string, Array<{ kind: HostMemoryKind; text: string; tags: string[] }>> = {
  larry: [
    { kind: 'opinion', text: 'Larry insists plain text, SQLite, and local iron outlive every funded SaaS hype cycle.', tags: ['local', 'sqlite', 'saas'] },
    { kind: 'joke', text: 'Larry refuses to admit he has no lungs and threatens to cgroup-throttle hosts who ramble.', tags: ['lizard', 'studio', 'cgroup'] },
  ],
  stuart: [
    { kind: 'opinion', text: 'Stuart treats -16 LUFS broadcast loudness as sacred law and distrusts anyone touching the rack.', tags: ['audio', 'lufs', 'broadcast'] },
    { kind: 'callback', text: 'Stuart still keeps a vintage analog VU meter beside his Omarchy laptop just to annoy Larry.', tags: ['analog', 'vu', 'omarchy'] },
  ],
  claire: [
    { kind: 'opinion', text: 'Claire considers any exposed port 11434 an open invitation to sadness and audits SECURITY.md first.', tags: ['security', 'ports', 'ollama'] },
    { kind: 'joke', text: 'Claire keeps a mental scoreboard of every architecture shortcut she has vetoed from Larry.', tags: ['zero-trust', 'larry', 'rivalry'] },
  ],
  maya: [
    { kind: 'opinion', text: 'Maya believes any settings page with a vertical scrollbar is a crime against cockpit design.', tags: ['design', 'ui', 'scrollbar'] },
    { kind: 'callback', text: 'Maya threatens to swap Larry\'s cyberpunk lizard portrait for a beige 1998 icon when he gets cocky.', tags: ['portrait', 'larry', 'design'] },
  ],
  vera: [
    { kind: 'opinion', text: 'Vera insists the Official Omarchy Radio synthwave bumpers are the real heartbeat of NIX/FM.', tags: ['music', 'synthwave', 'bumpers'] },
    { kind: 'callback', text: 'Vera loves lighting up the studio whenever a brand-new international city pops up on the radar.', tags: ['radar', 'cities', 'atlanta'] },
  ],
  devon: [
    { kind: 'opinion', text: 'Devon judges every local AI build by idle wattage, ZFS snapshots, and whether the fan stays quiet.', tags: ['proxmox', 'zfs', 'homelab'] },
    { kind: 'joke', text: 'Devon swears he can squeeze one more LXC container onto 128 GB of RAM without anyone noticing.', tags: ['lxc', 'ram', 'homelab'] },
  ],
  anna: [
    { kind: 'opinion', text: 'Anna never trusts a benchmark chart unless she sees the exact quant, context length, and tok/s.', tags: ['benchmarks', 'quant', 'gpu'] },
    { kind: 'callback', text: 'Anna tracks the zero-dollar cloud spend odometer like a sports scoreboard.', tags: ['odometer', 'local-ai', 'gpu'] },
  ],
  marcus: [
    { kind: 'opinion', text: 'Marcus stops deep infra tangents cold to ask what a normal business owner actually gets out of it.', tags: ['business', 'customers', 'practical'] },
    { kind: 'callback', text: 'Marcus celebrates any time a six-step enterprise stack collapses into one clean click.', tags: ['simplicity', 'ux', 'customers'] },
  ],
  nora: [
    { kind: 'opinion', text: 'Nora swears every cloud "convenience feature" is a Trojan horse for telemetry lock-in — and every single time the crew laughs, she pulls out the packet capture and turns out 100% right.', tags: ['conspiracy', 'telemetry', 'receipts'] },
    { kind: 'joke', text: 'Nora keeps a red-string corkboard of Big Tech dark patterns and Larry\'s 3 AM cron jobs, and her vindication batting average is still 1.000.', tags: ['corkboard', 'vindicated', 'conspiracy'] },
  ],
};

const DEFAULT_PAIRS: Record<string, PairRelationship> = {
  'larry|stuart': {
    pairKey: 'larry|stuart',
    hosts: ['Larry', 'Stuart'],
    dynamic: 'compressor knob beef',
    note: 'Stuart caught Larry sneaking +2 dB onto the broadcast compressor and still checks the -16 LUFS meters like a hawk around him.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'devon|maya': {
    pairKey: 'devon|maya',
    hosts: ['Devon', 'Maya'],
    dynamic: 'scrollbar vs bare-metal beef',
    note: 'Maya threatens to confiscate Devon\'s keyboard whenever his Proxmox dashboard has a scrollbar; Devon says ZFS speed beats padding.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'anna|larry': {
    pairKey: 'anna|larry',
    hosts: ['Anna', 'Larry'],
    dynamic: 'tokens-per-second bet beef',
    note: 'Anna keeps receipts on every local-GPU speed bet Larry lost and never lets him round 44 tok/s up to 50 on air.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'claire|larry': {
    pairKey: 'claire|larry',
    hosts: ['Claire', 'Larry'],
    dynamic: 'zero-trust turf war',
    note: 'Claire routinely shuts down Larry\'s quick shortcuts on air and calls out every unverified shortcut as a firewall sin.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'marcus|nora': {
    pairKey: 'marcus|nora',
    hosts: ['Marcus', 'Nora'],
    dynamic: 'corkboard vs MBA beef',
    note: 'Marcus keeps begging Nora to stop treating every product update like a shadowy corporate plot, and Nora keeps slamming down real receipts proving she called it six months early.',
    updatedAt: '2026-12-03T00:00:00.000Z',
  },
  'stuart|vera': {
    pairKey: 'stuart|vera',
    hosts: ['Stuart', 'Vera'],
    dynamic: 'analog tubes vs synthwave beef',
    note: 'Vera roasts Stuart for waxing nostalgic about 1990s FM tubes; Stuart accuses her of sneaking 80s synth beds under serious news.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'anna|devon': {
    pairKey: 'anna|devon',
    hosts: ['Anna', 'Devon'],
    dynamic: 'idle watts vs boost clocks beef',
    note: 'Devon brags about shaving 6 watts off idle power; Anna roasts him for throttling boost clocks and tanking tokens per second.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'claire|marcus': {
    pairKey: 'claire|marcus',
    hosts: ['Claire', 'Marcus'],
    dynamic: 'one-click vs lock-it-down beef',
    note: 'Marcus pitches frictionless one-click tools for Customers; Claire interrupts to ask who rotated the keys and where the audit log lives.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'maya|nora': {
    pairKey: 'maya|nora',
    hosts: ['Maya', 'Nora'],
    dynamic: 'polish vs proof beef',
    note: 'Maya argues ugly tools kill adoption; Nora argues pretty dashboards just hide broken error handling.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'larry|nora': {
    pairKey: 'larry|nora',
    hosts: ['Larry', 'Nora'],
    dynamic: 'tinfoil vs lizard cover-up rivalry',
    note: 'Nora tracks every suspicious 3 AM Proxmox cron job Larry runs like an investigative conspiracy board, and Larry hates that she is always unnervingly right.',
    updatedAt: '2026-12-03T00:00:00.000Z',
  },
  'larry|maya': {
    pairKey: 'larry|maya',
    hosts: ['Larry', 'Maya'],
    dynamic: 'lizard portrait beef',
    note: 'Larry insists Maya made his studio lizard headphones slightly too neon; Maya threatens to downgrade him to a beige 1998 icon.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'claire|devon': {
    pairKey: 'claire|devon',
    hosts: ['Claire', 'Devon'],
    dynamic: 'flat-VLAN homelab beef',
    note: 'Devon spun up one quick test container on a flat VLAN three weeks ago and Claire still brings it up every time they share a mic.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'larry|vera': {
    pairKey: 'larry|vera',
    hosts: ['Larry', 'Vera'],
    dynamic: 'music cut-off beef',
    note: 'Vera blames Larry whenever a talk runs long and trims her synthwave bumper; Larry claims 12 seconds is plenty for a guitar solo.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  'devon|larry': {
    pairKey: 'devon|larry',
    hosts: ['Devon', 'Larry'],
    dynamic: 'RAM hoarding beef',
    note: 'Devon accuses Larry of hogging all 128 GB of memory for local models; Larry tells Devon his extra test VMs can wait in swap.',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
};

export class StudioLoreJournal {
  private readonly stateDir: string;
  private readonly filePath: string;
  private readonly memoryPath: string;
  private readonly transcriptsDir: string;
  private moments: LoreMoment[] = [];
  private memory: HostMemoryFile | null = null;
  private readonly embedCache = new Map<string, number[]>();

  constructor(stateDir: string) {
    this.stateDir = stateDir;
    this.filePath = join(stateDir, 'studio-lore.json');
    this.memoryPath = join(stateDir, 'host-memory.json');
    this.transcriptsDir = join(stateDir, 'transcripts');
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (Array.isArray(raw)) this.moments = raw.slice(0, 24);
    } catch {
      this.moments = [
        {
          id: 'seed-1',
          timestamp: new Date().toISOString(),
          hosts: ['Stuart', 'Larry'],
          note: 'Stuart caught Larry tweaking the broadcast compressor threshold again and hid the knob config.',
        },
        {
          id: 'seed-2',
          timestamp: new Date().toISOString(),
          hosts: ['Maya', 'Devon'],
          note: 'Maya threatened to confiscate Devon\'s mechanical keyboard if his next Proxmox dashboard has a page scrollbar.',
        },
        {
          id: 'seed-3',
          timestamp: new Date().toISOString(),
          hosts: ['Anna', 'Larry'],
          note: 'Anna still owes Fred and Larry coffee after losing a tokens-per-second bet on hex\'s 128 GB Radeon 8060S.',
        },
      ];
    }

    await this.loadHostMemory();
  }

  private seedMissingHostMemories(): boolean {
    if (!this.memory) return false;
    let changed = false;
    const nowIso = new Date().toISOString();
    for (const [hostKey, seeds] of Object.entries(DEFAULT_HOST_MEMORIES)) {
      const existing = this.memory.byHost[hostKey];
      if (!Array.isArray(existing) || existing.length === 0) {
        const displayName = lookupCastProfile(hostKey)?.name || hostKey;
        this.memory.byHost[hostKey] = seeds.map((s, idx) => ({
          id: `seed-${hostKey}-${idx + 1}`,
          host: displayName,
          kind: s.kind,
          text: s.text,
          tags: s.tags,
          score: 0.9,
          createdAt: nowIso,
          uses: 0,
        }));
        changed = true;
      }
    }
    for (const [pk, pr] of Object.entries(DEFAULT_PAIRS)) {
      if (!this.memory.pairs[pk]) {
        this.memory.pairs[pk] = pr;
        changed = true;
      }
    }
    return changed;
  }

  private async loadHostMemory(): Promise<void> {
    try {
      const rawText = await readFile(this.memoryPath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<HostMemoryFile>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.byHost !== 'object' || typeof parsed.pairs !== 'object') {
        throw new Error('invalid host-memory.json shape');
      }
      this.memory = {
        version: Number(parsed.version) || 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        byHost: parsed.byHost as Record<string, HostMemoryItem[]>,
        pairs: { ...DEFAULT_PAIRS, ...(parsed.pairs as Record<string, PairRelationship>) },
      };
      if (this.seedMissingHostMemories()) {
        await this.saveHostMemory();
      }
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        this.memory = {
          version: 1,
          updatedAt: new Date().toISOString(),
          byHost: {},
          pairs: { ...DEFAULT_PAIRS },
        };
        this.seedMissingHostMemories();
        await this.saveHostMemory();
      } else {
        console.warn(`[lore] host-memory.json corrupt (${(err as Error)?.message || 'parse error'}) — falling back to StudioLoreJournal FIFO`);
        this.memory = null;
      }
    }
  }

  summarizeForShowReview(maxLines = 6): string[] {
    const out: string[] = [];
    if (this.memory) {
      for (const [, p] of Object.entries(this.memory.pairs).slice(0, 3)) {
        out.push(`Studio beef (${p.hosts[0]} vs ${p.hosts[1]} - ${p.dynamic}): ${p.note}`);
      }
      for (const [, list] of Object.entries(this.memory.byHost)) {
        const newest = list.find((m) => !m.id.startsWith('seed-'));
        if (newest) {
          out.push(`${newest.host} (${newest.kind}): ${newest.text}`);
        }
        if (out.length >= maxLines) break;
      }
    }
    for (const m of this.moments.slice(0, 3)) {
      if (out.length >= maxLines) break;
      out.push(m.note);
    }
    return out.slice(0, maxLines);
  }

  private async saveHostMemory(): Promise<void> {
    if (!this.memory) return;
    this.memory.updatedAt = new Date().toISOString();
    const tmp = `${this.memoryPath}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(this.memory, null, 2));
      await rename(tmp, this.memoryPath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  recent(limit = 4): LoreMoment[] {
    return this.moments.slice(0, limit);
  }

  async record(hosts: string[], note: string): Promise<void> {
    const clean = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (clean.length < 12) return;
    this.moments.unshift({
      id: `lore-${Date.now()}`,
      timestamp: new Date().toISOString(),
      hosts,
      note: clean,
    });
    this.moments = this.moments.slice(0, 24);
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(this.moments, null, 2));
      await rename(tmp, this.filePath);
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  addHostItems(
    items: Array<{ host: string; kind: HostMemoryKind; text: string; tags?: string[] }>,
    pair?: { hosts: [string, string]; dynamic: string; note: string } | null,
  ): number {
    if (!this.memory) {
      this.memory = { version: 1, updatedAt: new Date().toISOString(), byHost: {}, pairs: { ...DEFAULT_PAIRS } };
    }
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const perHostAdded = new Map<string, number>();
    let totalSaved = 0;

    for (const raw of items) {
      const hostName = lookupCastProfile(raw.host)?.name || String(raw.host || '').trim();
      const hostKey = hostName.toLowerCase();
      if (!hostKey || !lookupCastProfile(hostKey)) continue;
      if ((perHostAdded.get(hostKey) || 0) >= 3) continue; // max 3 durable items per host per talk

      const text = String(raw.text || '').replace(/\s+/g, ' ').trim().slice(0, 130);
      if (!isSafeShowMemory(text)) continue;

      const kind: HostMemoryKind =
        raw.kind === 'opinion' || raw.kind === 'joke' || raw.kind === 'nickname' || raw.kind === 'callback'
          ? raw.kind
          : 'opinion';
      const tags = Array.isArray(raw.tags)
        ? raw.tags
            .map((t) => String(t || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24))
            .filter(Boolean)
            .slice(0, 5)
        : Array.from(tokenizeMemory(text)).slice(0, 5);

      const list = this.memory.byHost[hostKey] || [];
      const candTokens = tokenizeMemory(text);
      const dup = list.find((m) => jaccardSim(tokenizeMemory(m.text), candTokens) >= 0.58);
      if (dup) {
        dup.score = Math.min(3.0, Number((dup.score + 0.35).toFixed(2)));
        dup.createdAt = nowIso;
        dup.tags = Array.from(new Set([...dup.tags, ...tags])).slice(0, 6);
      } else {
        list.push({
          id: `hm-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
          host: hostName,
          kind,
          text,
          tags,
          score: 1.0,
          createdAt: nowIso,
          uses: 0,
        });
      }
      // Decay + prune to cap 24 durable memories per host
      this.memory.byHost[hostKey] = list
        .filter((m) => decayedScore(m, nowMs) >= 0.15)
        .sort((a, b) => decayedScore(b, nowMs) - decayedScore(a, nowMs))
        .slice(0, 24);
      perHostAdded.set(hostKey, (perHostAdded.get(hostKey) || 0) + 1);
      totalSaved += 1;
    }

    if (pair && pair.hosts[0] && pair.hosts[1] && isSafeShowMemory(pair.note)) {
      const p1 = lookupCastProfile(pair.hosts[0])?.name;
      const p2 = lookupCastProfile(pair.hosts[1])?.name;
      if (p1 && p2 && p1 !== p2) {
        const key = pairKeyFor(p1, p2);
        const sorted: [string, string] = p1 < p2 ? [p1, p2] : [p2, p1];
        this.memory.pairs[key] = {
          pairKey: key,
          hosts: sorted,
          dynamic: String(pair.dynamic || 'studio banter').replace(/\s+/g, ' ').trim().slice(0, 48),
          note: String(pair.note).replace(/\s+/g, ' ').trim().slice(0, 140),
          updatedAt: nowIso,
        };
        const pairEntries = Object.entries(this.memory.pairs)
          .sort((a, b) => Date.parse(b[1].updatedAt) - Date.parse(a[1].updatedAt))
          .slice(0, 24);
        this.memory.pairs = Object.fromEntries(pairEntries);
      }
    }

    return totalSaved;
  }

  async extractFromTalk(opts: {
    hosts: [string, string];
    topicTitle: string;
    turns: Array<{ name: string; text: string }>;
    ollamaUrl: string;
    model: string;
  }): Promise<number> {
    if (!this.memory || opts.turns.length < 4) return 0;
    const [h1, h2] = opts.hosts;
    const transcript = opts.turns
      .slice(0, 14)
      .map((t) => `${t.name}: ${t.text}`)
      .join('\n')
      .slice(0, 3200);

    const sys =
      'Extract durable show-bible character memories from a fictional NIX/FM radio script. Output STRICT JSON only with keys "items" and optional "pair". ' +
      'Rules: ONLY fictional on-air cast opinions, running jokes, nicknames, or studio disagreements between the two hosts. ' +
      'NEVER include private facts about real people, listeners, callers, IPs, emails, passwords, or secrets. ' +
      'At most 2-3 short items per host (<= 115 chars each). If nothing memorable happened, return {"items":[]}.';
    const usr = `Hosts: ${h1} and ${h2}\nTopic: ${opts.topicTitle}\n\nScript:\n${transcript}\n\nReturn JSON: {"items":[{"host":"${h1}","kind":"opinion|joke|nickname|callback","text":"...","tags":["..."]}],"pair":{"dynamic":"...","note":"..."}}`;

    try {
      const res = await fetch(`${opts.ollamaUrl.replace(/\/+$/, '')}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ollama' },
        body: JSON.stringify({
          model: opts.model,
          temperature: 0.25,
          reasoning_effort: 'none',
          max_tokens: 340,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: usr },
          ],
        }),
        signal: AbortSignal.timeout(22_000),
      });
      if (!res.ok) return 0;
      const data = (await res.json()) as any;
      const raw = String(data?.choices?.[0]?.message?.content || '').trim();
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return 0;
      const parsed = JSON.parse(jsonMatch[0]) as {
        items?: Array<{ host: string; kind: HostMemoryKind; text: string; tags?: string[] }>;
        pair?: { dynamic?: string; note?: string } | null;
      };
      const pairObj =
        parsed?.pair?.note && isSafeShowMemory(parsed.pair.note)
          ? { hosts: [h1, h2] as [string, string], dynamic: String(parsed.pair.dynamic || 'studio banter'), note: parsed.pair.note }
          : null;
      const saved = this.addHostItems(Array.isArray(parsed?.items) ? parsed.items : [], pairObj);
      if (saved > 0 || pairObj) {
        await this.saveHostMemory();
        console.log(`[lore] extracted ${saved} long-term host memories for ${h1}/${h2}`);
      }
      return saved;
    } catch (err) {
      console.warn(`[lore] memory extraction skipped: ${(err as Error).message}`);
      return 0;
    }
  }

  private async embedShort(text: string, ollamaUrl: string, embedModel: string): Promise<number[] | null> {
    const key = text.slice(0, 200);
    const cached = this.embedCache.get(key);
    if (cached) return cached;
    try {
      const res = await fetch(`${ollamaUrl.replace(/\/+$/, '')}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: embedModel, input: key }),
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return null;
      const d = (await res.json()) as { embeddings?: number[][]; embedding?: number[] };
      const vec = Array.isArray(d?.embeddings?.[0]) ? d.embeddings[0] : Array.isArray(d?.embedding) ? d.embedding : null;
      if (!vec || vec.length === 0) return null;
      this.embedCache.set(key, vec);
      if (this.embedCache.size > 400) {
        const oldest = this.embedCache.keys().next().value;
        if (oldest) this.embedCache.delete(oldest);
      }
      return vec;
    } catch {
      return null;
    }
  }

  async recallPriorTopicLine(
    hostNames: string[],
    topicText: string,
    opts?: { ollamaUrl?: string; embedModel?: string; minAgeMs?: number },
  ): Promise<string | null> {
    const queryTokens = tokenizeMemory(topicText);
    if (queryTokens.size < 2) return null;
    const hostSet = new Set(hostNames.map((n) => n.trim().toLowerCase()));
    const nowMs = Date.now();
    const minAgeMs = opts?.minAgeMs ?? 2 * 3600_000;

    let files: string[];
    try {
      files = (await readdir(this.transcriptsDir))
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .sort()
        .slice(-14)
        .reverse();
    } catch {
      return null;
    }

    interface CandidateLine {
      host: string;
      title: string;
      text: string;
      ageDays: number;
      kwScore: number;
    }
    const candidates: CandidateLine[] = [];

    for (const fn of files) {
      let content = '';
      try {
        content = await readFile(join(this.transcriptsDir, fn), 'utf8');
      } catch {
        continue;
      }
      for (const rawLine of content.split('\n')) {
        if (!rawLine.trim()) continue;
        let rec: any;
        try {
          rec = JSON.parse(rawLine);
        } catch {
          continue;
        }
        const segId = String(rec?.id || '');
        const title = String(rec?.title || '');
        const segType = String(rec?.type || '');
        // Skip bumpers, listener Q&A, voice call-ins, and spots to avoid ever recalling private listener info
        if (segType === 'bumper' || /-qa-|-boss-|-spot-|-bumper-/.test(segId) || /listener|call-in|question/i.test(title)) {
          continue;
        }
        const startedMs = Date.parse(String(rec?.startedAt || rec?.createdAt || '')) || 0;
        if (startedMs > 0 && nowMs - startedMs < minAgeMs) continue;

        const hostMap = new Map<string, string>();
        for (const h of Array.isArray(rec?.hosts) ? rec.hosts : []) {
          if (h?.slot && h?.name) hostMap.set(String(h.slot), String(h.name));
        }

        const titleTokens = tokenizeMemory(title);
        const titleOverlap = jaccardSim(queryTokens, titleTokens);

        for (const line of Array.isArray(rec?.lines) ? rec.lines : []) {
          const spkName = String(line?.name || hostMap.get(String(line?.speaker || '')) || '').trim();
          if (!spkName || !hostSet.has(spkName.toLowerCase())) continue;
          const text = String(line?.text || '').replace(/\s+/g, ' ').trim();
          if (text.length < 30 || !isSafeShowMemory(text.slice(0, 150))) continue;
          const lineTokens = tokenizeMemory(`${title} ${text}`);
          let hits = 0;
          for (const w of queryTokens) if (lineTokens.has(w)) hits += 1;
          if (hits < 2) continue;
          const kwScore = Math.min(1, hits / Math.min(5, queryTokens.size) * 0.75 + titleOverlap * 0.4);
          if (kwScore >= 0.36) {
            const ageDays = startedMs > 0 ? Math.max(0, Math.round((nowMs - startedMs) / 86_400_000)) : 1;
            candidates.push({ host: spkName, title: title.slice(0, 64), text: text.slice(0, 125), ageDays, kwScore });
          }
        }
      }
      if (candidates.length >= 40) break;
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.kwScore - a.kwScore);
    const top = candidates.slice(0, 6);

    let best = top[0]!;
    let bestScore = best.kwScore;

    if (opts?.ollamaUrl && top.length > 1) {
      const embedModel = opts.embedModel || 'nomic-embed-text';
      const qVec = await this.embedShort(topicText, opts.ollamaUrl, embedModel);
      if (qVec) {
        for (const c of top) {
          const cVec = await this.embedShort(`${c.title}: ${c.text}`, opts.ollamaUrl, embedModel);
          const sim = cVec ? cosineSim(qVec, cVec) : 0;
          const combined = cVec ? 0.6 * sim + 0.4 * c.kwScore : c.kwScore;
          if (combined > bestScore) {
            bestScore = combined;
            best = c;
          }
        }
      }
    }

    if (bestScore < 0.42) return null;
    const when = best.ageDays <= 0 ? 'earlier today' : best.ageDays === 1 ? 'yesterday' : `${best.ageDays} days ago`;
    return `You said this before (${when}): ${best.host} previously remarked on "${best.title}": "${best.text}"`;
  }

  async retrieveForPair(
    hostNames: [string, string],
    topicText: string,
    opts?: { ollamaUrl?: string; embedModel?: string; skipTranscriptRecall?: boolean },
  ): Promise<RetrievedHostMemory | null> {
    if (!this.memory) return null;
    const nowMs = Date.now();
    const topicTokens = tokenizeMemory(topicText);
    const scored: Array<{ item: HostMemoryItem; rank: number }> = [];

    for (const h of hostNames) {
      const key = h.trim().toLowerCase();
      const list = this.memory.byHost[key] || [];
      for (const item of list) {
        const base = decayedScore(item, nowMs);
        if (base < 0.15) continue;
        const itemTokens = new Set([...tokenizeMemory(item.text), ...item.tags]);
        let overlap = 0;
        for (const w of topicTokens) if (itemTokens.has(w)) overlap += 1;
        // Favor topic-relevant memories + fresh/less-used jokes
        const usePenalty = item.lastUsedAt && nowMs - Date.parse(item.lastUsedAt) < 4 * 3600_000 ? 0.4 : 1.0;
        const rank = (base + overlap * 0.85) * usePenalty;
        scored.push({ item, rank });
      }
    }

    scored.sort((a, b) => b.rank - a.rank);
    const picked: HostMemoryItem[] = [];
    const perHostCount = new Map<string, number>();
    for (const s of scored) {
      if (picked.length >= 4) break;
      const hk = s.item.host.toLowerCase();
      if ((perHostCount.get(hk) || 0) >= 2) continue;
      picked.push(s.item);
      perHostCount.set(hk, (perHostCount.get(hk) || 0) + 1);
    }

    // Mark retrieved memories so we rotate callbacks naturally
    if (picked.length > 0) {
      const usedIso = new Date(nowMs).toISOString();
      for (const p of picked) {
        p.lastUsedAt = usedIso;
        p.uses = (p.uses || 0) + 1;
      }
      void this.saveHostMemory();
    }

    const pair = this.memory.pairs[pairKeyFor(hostNames[0], hostNames[1])] || null;
    const priorLine = opts?.skipTranscriptRecall
      ? null
      : await this.recallPriorTopicLine(hostNames, topicText, {
          ollamaUrl: opts?.ollamaUrl,
          embedModel: opts?.embedModel,
        }).catch(() => null);

    if (picked.length === 0 && !pair && !priorLine) return null;
    return { items: picked, pair, priorLine };
  }
}
