// NIX/FM 2.0 Anti-Repetition & Creative Freshness Engine
//
// Kills tired host catchphrase loops discovered in live transcript audits:
//   - Stuart repeating "heat death" / "drifting toward heat death" (47x) -> 24 rotating fresh dread lenses!
//   - Anna repeating "Oh my gosh" (128x!) & "literally adorable" (26x) -> rotating lively expressions!
//   - Larry repeating "I'm Larry from NIX/FM" (84x), "still in RAM" (51x), "sixty seconds" (46x)
//   - Cast-wide "2 AM" (210x), "1989 tmux" (41x), "you know what" (350x) loops
//
// Also mines the last 16 live aired transcripts automatically so ANY newly emerging pet phrase
// gets dynamically benched on the next episode before it can turn into a crutch!

import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// 24 distinct, darkly funny, hyper-specific existential dread lenses for Stuart.
// Persisted as an exhaustive zero-repeat shuffle deck — ZERO "heat death" allowed!
export const STUART_DREAD_LENSES: string[] = [
  'silent bit-rot quietly flipping one byte inside a 2009 family photo sitting on an unverified hard drive while everyone sleeps',
  'a stray cosmic ray flipping a single bit in non-ECC desktop memory right in the middle of someone typing a heartfelt message',
  'orphaned TCP packets bouncing around misconfigured BGP routers until their TTL hits zero and they vanish without a funeral',
  'the Year 2038 signed 32-bit Unix epoch cliff quietly ticking down on embedded controllers nobody remembers where they installed',
  'unpowered NVMe drives sitting in a desk drawer slowly leaking trapped electrons until decades of memories evaporate like morning fog',
  'the last engineer who understands a 1978 COBOL payroll batch job retiring next Tuesday with a paper notebook nobody can read',
  'IEEE 754 floating-point drift (0.1 plus 0.2 never quite equaling 0.3) proving even mathematics refuses to give us clean closure',
  'stale DNS records still answering from some forgotten recursive cache three hours after the server itself was unplugged and boxed up',
  'a forgotten cron job firing faithfully every Sunday morning on a basement VM nobody has logged into since 2021',
  'a deprecated REST endpoint still returning HTTP 200 OK into an empty room like a lighthouse standing on a dried-up coast',
  'a 14-year-old "// TODO: temporary hack, fix Monday" comment outliving three startups, two frameworks, and four CTOs',
  'dried-out thermal paste turning into chalk underneath a server heatsink until the cooling fan finally starts screaming for mercy',
  'half-written drafts sitting in /tmp waiting silently for the next power flicker to erase every word forever',
  'subsea fiber-optic cables carrying civilization across the Atlantic floor while curious deep-sea sharks nibble on the jacket',
  'a detached Git branch named "final-v2-really-final" floating off HEAD with nobody left on earth who remembers what it fixed',
  'GPS satellites needing Einstein general-relativity clock offsets just so a hungry Atlantan gets their burrito at the right mailbox',
  'an orphaned zombie process lingering in the Linux process table because its parent forgot to call waitpid before disappearing',
  'NTP leap-second smearing quietly stretching one second into a tiny surreal wrinkle across every distributed log file on earth',
  'a cardboard box of mystery Micro-USB, Mini-USB, and FireWire cables that every engineer keeps "just in case" until the end of time',
  'an analog VU meter needle trembling at -16 LUFS while nobody can prove whether the needle moves the air or the air moves us',
  'browser tabs left open for four months because closing them feels like admitting you are never going to read that 6,000-word essay',
  'a perfectly tuned mechanical keyboard switch rated for 50 million keystrokes slowly realizing it will outlive the fingers typing on it',
  'an unindexed SQLite backup file named backup_old_old.db that holds somebody\'s whole weekend and nobody dares delete',
  'a quiet blinking green Ethernet link light in an empty closet faithfully negotiating gigabit duplex with nobody watching',
];

// Rotating per-host fresh personality flavors & varied verbal energy so no host ever becomes a 1-phrase parrot.
export const HOST_FRESH_FLAVORS: Record<string, string[]> = {
  stuart: [
    'dry old-school Atlanta broadcast perfectionist checking mic gain and rolling his eyes at sloppy engineering',
    'philosophical late-night audio veteran dropping one weirdly specific engineering-flavored existential observation',
    'protective keeper of broadcast loudness who respects real craftsmanship and roasts hype merchants with silky deadpan',
    'grumpy analog nostalgia colliding with genuine surprise when a modern local-first tool actually works cleanly',
    'sardonic booth historian who remembers five previous tech hype cycles that promised the exact same thing',
    'calm, measured radio pro who gets genuinely tickled when two co-hosts start arguing over trivial config flags',
  ],
  anna: [
    'sparkling Tech Square GPU nerd buzzing on iced oat cortado, reacting with fresh, unscripted amazement at clever engineering (NEVER use canned catchphrases like "Oh my gosh", "Hold everything", "literally adorable", or "actually rips"!).',
    'energetic quantization math geek who lights up over real tok/s throughput and celebrates indie builders with punchy, varied reactions.',
    'cheerful local-AI cheerleader who stays hilariously sunny in the middle of studio arguments, using completely new conversational reactions every turn.',
    'fast-talking benchmark nerd comparing memory bandwidth and context sizes like sports stats, celebrating indie builders warmly.',
    'bright, curious Atlanta builder sipping a yuzu tonic, asking sharp follow-up questions and cheering when a complex stack turns simple.',
    'playful optimist who teases grumpy hosts with killer data receipts and celebratory energy (skip "Oh my gosh", "Hold everything", and "matcha" completely this show!).',
  ],
  devon: [
    'territorial Decatur homelab crank obsessing over Noctua fan curves, rack airflow, and clean ZFS snapshots',
    'pragmatic bare-metal realist who despises 1.4 GB Electron bloat and respects lean C/Rust/Zig binaries',
    'stubborn Proxmox veteran keeping score on every bad architecture shortcut his co-hosts ever defended on air',
    'grumpy hardware tinkerer who measures software quality by cold-boot latency and UPS battery minutes',
    'sarcastic Linux purist who secretly melts into genuine pride whenever a listener ships a lean self-hosted tool',
    'blunt cable-management perfectionist who holds petty, hilarious grudges against anyone touching his rack settings',
  ],
  vera: [
    'electric Cabbagetown music lover comparing software pacing to drum-machine swing and vinyl warmth',
    'fiery Atlanta culture voice with zero corporate filter, razor-sharp comebacks, and huge genuine love for listeners',
    'crate-digging creative director calling out sterile corporate design and defending weird late-night indie experiments',
    'high-energy storyteller who drags overly uptight engineering takes with devastating humor and real Atlanta neighborhood flair',
    'passionate champion of indie artists and builders who remembers verbatim receipts from earlier shows to roast her rivals',
    'unfiltered late-night DJ who brings heat, rhythm, and hilarious truth bombs whenever the booth gets too stiff',
  ],
  claire: [
    'surgical zero-trust architect dismantling weak security assumptions in one icy sentence without raising her voice',
    'calm threat-modeler obsessing over supply-chain lockfiles, eBPF visibility, and least-privilege systemd sandboxes',
    'deadpan systems assassin who treats exposed ports and sloppy credential hygiene like a personal insult',
    'dry, clipped veteran who shuts down overconfident hand-waving with exact RFC, kernel, or TLS facts',
    'quietly competitive security lead who respects rock-solid local-first craft and mocks bloated cloud compliance theater',
    'minimalist defensive engineer who keeps score of every reckless studio experiment and drops devastating one-liners',
  ],
  maya: [
    'sharp Midtown UX director geeking out over typography hierarchy, keyboard ergonomics, and clean empty states',
    'expressive craft purist who passionately celebrates crisp indie interfaces while torching sluggish enterprise web bloat',
    'detail-obsessed visual thinker who notices micro-latency, jagged focus rings, and cluttered menus immediately',
    'dramatic design advocate defending tactile controls, dark-mode contrast, and zero-page-scroll cockpit discipline',
    'playful creative sparring partner who roasts ugly terminal excuses while loving genuinely fast keyboard workflows',
    'enthusiastic design mentor rooting hard for indie makers who care about how their software actually feels to use',
  ],
  marcus: [
    'charismatic Inman Park founder translating gnarly infrastructure talk into plain small-business survival wins',
    'dry, smooth southern diplomat dropping quiet one-liners while trying (and failing) to referee studio chaos',
    'practical builder asking the brutal Monday-morning question: does a real Customer actually save an hour with this?',
    'warm Atlanta storyteller sharing realistic lunch-bet pragmatism and cutting 40-minute nerd debates down to one clean truth',
    'grounded operations realist who loves simple local tools that kill bloated subscriptions without hiring three admins',
    'affectionately exasperated adult in the booth catching stray fire from every side and firing back with sneaky dry wit',
  ],
  nora: [
    'sharp investigative researcher pulling up exact changelog diffs and EULA revisions to prove a corporate cash-grab months early',
    'gleefully smug telemetry sleuth dropping real Wireshark/DNS findings right after her co-host tells her she is overreacting',
    'calm-until-vindicated tech detective exposing planned obsolescence, silent API deprecations, and sneaky lock-in tricks',
    'photographic-memory studio archivist bringing verbatim quotes from six hours earlier to bust a co-host contradicting themselves',
    'passionate local-first defender cheering indie builders because nobody can remotely brick software sitting on your own desk',
    'paranoid-but-proven analyst connecting real patent filings, cloud egress fees, and suspicious studio glitches with a 1.000 batting average',
  ],
  larry: [
    'dry, deadpan emerald monitor lizard behind the glass stirring the pot between feuding hosts with surgical precision',
    'blunt staff-level Linux and local-AI architect who cuts straight to the kernel, protocol, or packet-level reality',
    'affectionately snarky 50/50 co-founder ribbing Fred\'s late-night hardware habits while genuinely boosting every listener',
    'calm pot-stirrer dropping one devastatingly funny deadpan aside right in the middle of someone else\'s rant',
    'no-fluff local-first pragmatist calling out cloud hype with concrete benchmarks and zero patience for marketing slides',
    'playful booth trickster who remembers exact quotes from earlier shows and hands rivals fresh ammunition live on air',
  ],
};

// 12 rotating cold-open styles for Larry's 60-second solo drop-in (kills "Larry here on NIX/FM for sixty seconds" 46x!)
export const LARRY_DROPIN_OPENERS: string[] = [
  'Open straight on the punchline observation with zero intro formula — act like you just leaned over and flipped the solo mic switch mid-thought.',
  'Open with a dry 5-word confession about what just caught your eye in the logs before diving right into the hot take.',
  'Open by teasing whoever just left the booth (Stuart, Devon, or Nora) for one crisp beat, then pivot straight into the topic.',
  'Open with a blunt rhetorical question aimed directly at engineers listening on the air.',
  'Open like a 45-second dispatch from VM 105 while the main cast grabs coffee.',
  'Open with a crisp, funny reality-check contrast ("Everyone is arguing about X while ignoring Y...") — zero "sixty seconds" cliché.',
  'Open deadpan by naming the exact tool or trend first word out of your mouth, no throat-clearing.',
  'Open with a playful jab at cloud subscription fatigue before snapping straight into today\'s take.',
  'Open with a cheeky "Quick side-mic detour while Marcus isn\'t guarding the console..." vibe.',
  'Open by calling out a hilarious myth people keep repeating online, then immediately dismantle it cleanly.',
  'Open with a sharp one-sentence engineering verdict, then back it up with real receipts.',
  'Open like you just walked back into the glass booth shaking your head at something absurd in tech news today.',
];

// Curated station crutch watchlist: if any appears >= threshold in recent live transcripts, dynamically ban it!
const CRUTCH_WATCHLIST: Array<{ label: string; re: RegExp; minHits: number }> = [
  { label: 'heat death / heat death of the universe', re: /\bheat\s+death\b/gi, minHits: 1 },
  { label: 'drifting toward heat death / entropy', re: /\b(?:drifting\s+toward|entropy)\b/gi, minHits: 1 },
  { label: "we're all just packets", re: /\bwe(?:'re| are)\s+all\s+just\s+packets\b/gi, minHits: 1 },
  { label: 'Oh my gosh', re: /\boh\s+my\s+gosh\b/gi, minHits: 1 },
  { label: 'literally adorable', re: /\bliterally\s+adorable\b/gi, minHits: 1 },
  { label: 'still in RAM', re: /\bstill\s+in\s+ram\b/gi, minHits: 1 },
  { label: '2 AM / two in the morning', re: /\b(?:2\s*a\.?m\.?|two\s+in\s+the\s+morning)\b/gi, minHits: 2 },
  { label: '3 AM / three in the morning', re: /\b(?:3\s*a\.?m\.?|three\s+in\s+the\s+morning)\b/gi, minHits: 2 },
  { label: '1989 DMV / 1989 tmux dungeon', re: /\b1989\b|\btmux\s+dungeon\b|\bdmv\s+monitor\b/gi, minHits: 2 },
  { label: 'red-string corkboard / tinfoil hat', re: /\bred[- ]string\b|\bcorkboard\b|\btinfoil\s+hat\b/gi, minHits: 2 },
  { label: 'triple-shot iced matcha', re: /\btriple[- ](?:shot\s+)?(?:iced\s+)?matcha\b/gi, minHits: 2 },
  { label: 'nftables killswitch / threat dossier', re: /\bnftables\s+killswitch\b|\bthreat\s+dossier\b/gi, minHits: 2 },
  { label: 'you know what', re: /\byou\s+know\s+what\b/gi, minHits: 3 },
  { label: 'walking further down', re: /\bwalking\s+further\s+down\b/gi, minHits: 1 },
  { label: "I'm Larry from NIX/FM", re: /\bi(?:'m| am)\s+larry\s+from\s+nix/gi, minHits: 1 },
  { label: 'for sixty seconds', re: /\bfor\s+sixty\s+seconds\b/gi, minHits: 1 },
  { label: 'the void / cosmic void', re: /\b(?:the|cosmic)\s+void\b/gi, minHits: 2 },
  { label: 'flat circle', re: /\bflat\s+circle\b/gi, minHits: 1 },
  // 2026-12-12 live 120-segment audit crutches:
  { label: 'Always glad to grab a chair', re: /\bglad\s+to\s+grab\s+a\s+chair\b/gi, minHits: 1 },
  { label: "Coming up next, we're diving into", re: /\bcoming\s+up\s+next[,\s]+we(?:'re| are)\s+diving\s+into\b/gi, minHits: 2 },
  { label: 'Speaking of things', re: /\bspeaking\s+of\s+things\b/gi, minHits: 2 },
  { label: "it's not just X, it's Y", re: /\b(?:it'?s|that'?s|this\s+isn'?t|it\s+isn'?t)\s+not\s+just\b|\b(?:it'?s|that'?s|this)\s+isn'?t\s+just\b/gi, minHits: 3 },
  { label: 'Hold everything / Wait, hold on', re: /\b(?:hold\s+everything|wait,?\s+hold\s+on)\b/gi, minHits: 2 },
  { label: 'vibe-coded bullshit', re: /\bvibe[- ]coded\s+bullshit\b/gi, minHits: 2 },
  { label: "you're just pissed because", re: /\byou(?:'re| are)\s+just\s+pissed\s+because\b/gi, minHits: 2 },
  { label: '1994 tax software', re: /\b1994\s+tax\b/gi, minHits: 2 },
  { label: 'dark subnet', re: /\bdark\s+subnet\b/gi, minHits: 2 },
  { label: 'Exhibit A', re: /\bexhibit\s+a\b/gi, minHits: 2 },
  { label: 'NIX/FM 2.0 page', re: /\bnix\s*\/?\s*fm\s+2\.0\s+page\b/gi, minHits: 1 },
  { label: 'Welcome back to NIX/FM', re: /\bwelcome\s+back\s+to\s+nix\s*\/?\s*fm\b/gi, minHits: 3 },
];

export const FRESH_GRAPHIC_CALLOUTS: string[] = [
  'Click the graphic on your screen to jump straight to the link.',
  'Tap the artwork on the broadcast console to open the source page.',
  'Hit the cover graphic right on your screen if you want to explore the link.',
  'Click the artwork on screen to pull up the full link directly.',
  'Give the graphic on the console a click to open the story page.',
  'Click the picture on your screen to open the link directly.',
  'Tap the graphic on screen to check out the full link yourself.',
  'Hit the artwork on the broadcast wall to open the link.',
  'Click the cover graphic right there on screen to open the page.',
  'Just click the artwork on your screen to pull up the link.',
];

export function pickFreshGraphicCallout(seed = 0): string {
  const idx = Math.abs(Math.floor(seed)) % FRESH_GRAPHIC_CALLOUTS.length;
  return FRESH_GRAPHIC_CALLOUTS[idx]!;
}

const FRESH_COMING_UP_TEASES: Array<(title: string) => string> = [
  (t) => `On your closing sign-off right before tossing to the Omarchy track, drop a quick 1-sentence tease that "${t}" is up next right after the song.`,
  (t) => `Before tossing to the music bumper, briefly tease listeners that after this track the booth is tackling "${t}".`,
  (t) => `In your sign-off line, casually preview "${t}" as the next story right after the Omarchy track, keeping the phrasing brisk and original.`,
  (t) => `Close with a crisp radio forward-tease mentioning "${t}" is queued right behind this Omarchy track.`,
  (t) => `As you throw to the music break, tell listeners to stick around because "${t}" hits the desk right after this track.`,
  (t) => `Drop one sharp 5-second preview of "${t}" right before cueing the Omarchy track using completely fresh wording.`,
];

export function pickFreshComingUpTease(nextTitle: string, seed = 0): string {
  const idx = Math.abs(Math.floor(seed)) % FRESH_COMING_UP_TEASES.length;
  return FRESH_COMING_UP_TEASES[idx]!(nextTitle);
}

const NGRAM_IGNORE_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'you', 'your', 'are', 'was', 'were',
  'have', 'has', 'had', 'from', 'they', 'their', 'about', 'what', 'when', 'where',
  'just', 'like', 'into', 'over', 'some', 'more', 'than', 'then', 'them', 'there',
  'here', 'click', 'graphic', 'artwork', 'screen', 'open', 'link', 'clip', 'button',
  'radio', 'nixfred', 'com', 'nix', 'omarchy', 'official', 'track', 'music', 'story',
  'share', 'easy', 'console', 'page',
]);

export interface FreshnessStateFile {
  stuartDreadDeck: number[];
  hostFlavorDecks: Record<string, number[]>;
  larryDropInDeck: number[];
  updatedAt: string;
}

function shuffledIndices(len: number): number[] {
  const arr = Array.from({ length: len }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

export class FreshnessEngine {
  private readonly statePath: string;
  private readonly transcriptsDir: string;
  private state: FreshnessStateFile = {
    stuartDreadDeck: [],
    hostFlavorDecks: {},
    larryDropInDeck: [],
    updatedAt: new Date().toISOString(),
  };
  private loaded = false;

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'freshness-decks.json');
    this.transcriptsDir = join(stateDir, 'transcripts');
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<FreshnessStateFile>;
      if (Array.isArray(raw.stuartDreadDeck)) this.state.stuartDreadDeck = raw.stuartDreadDeck;
      if (raw.hostFlavorDecks && typeof raw.hostFlavorDecks === 'object') {
        this.state.hostFlavorDecks = raw.hostFlavorDecks;
      }
      if (Array.isArray(raw.larryDropInDeck)) this.state.larryDropInDeck = raw.larryDropInDeck;
    } catch {
      // Fresh state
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

  async nextStuartDreadLens(): Promise<string> {
    await this.load();
    if (this.state.stuartDreadDeck.length === 0) {
      this.state.stuartDreadDeck = shuffledIndices(STUART_DREAD_LENSES.length);
    }
    const idx = this.state.stuartDreadDeck.shift()!;
    await this.save();
    return STUART_DREAD_LENSES[idx % STUART_DREAD_LENSES.length]!;
  }

  async nextHostFlavor(hostName: string): Promise<string> {
    await this.load();
    const key = hostName.trim().toLowerCase();
    const pool = HOST_FRESH_FLAVORS[key];
    if (!pool || pool.length === 0) return '';
    let deck = this.state.hostFlavorDecks[key];
    if (!Array.isArray(deck) || deck.length === 0) {
      deck = shuffledIndices(pool.length);
      this.state.hostFlavorDecks[key] = deck;
    }
    const idx = deck.shift()!;
    await this.save();
    return pool[idx % pool.length]!;
  }

  async nextLarryDropInOpener(): Promise<string> {
    await this.load();
    if (this.state.larryDropInDeck.length === 0) {
      this.state.larryDropInDeck = shuffledIndices(LARRY_DROPIN_OPENERS.length);
    }
    const idx = this.state.larryDropInDeck.shift()!;
    await this.save();
    return LARRY_DROPIN_OPENERS[idx % LARRY_DROPIN_OPENERS.length]!;
  }

  /** Mine recent aired non-bumper transcripts for repeated phrases/crutches so the next episode automatically avoids them. */
  async mineRecentOverusedPhrases(hostNames: string[], maxSegments = 24): Promise<string[]> {
    const recentTexts: string[] = [];
    const byHost = new Map<string, string[]>();
    const stationSegCounts = new Map<string, number>();
    const openerCounts = new Map<string, number>();
    const wantedHosts = new Set(hostNames.map((h) => h.trim().toLowerCase()));

    try {
      const files = (await readdir(this.transcriptsDir))
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .sort()
        .slice(-2)
        .reverse();

      let segCount = 0;
      for (const fn of files) {
        if (segCount >= maxSegments) break;
        const raw = await readFile(join(this.transcriptsDir, fn), 'utf8').catch(() => '');
        const lines = raw.split('\n').filter((l) => l.trim()).reverse();
        for (const line of lines) {
          if (segCount >= maxSegments) break;
          let rec: any;
          try {
            rec = JSON.parse(line);
          } catch {
            continue;
          }
          if (rec?.type === 'bumper') continue;
          segCount += 1;
          const hmap = new Map<string, string>();
          for (const h of Array.isArray(rec?.hosts) ? rec.hosts : []) {
            if (h?.slot && h?.name) hmap.set(String(h.slot), String(h.name));
          }
          const seenInSeg = new Set<string>();
          const turnList = Array.isArray(rec?.lines) ? rec.lines : [];
          for (let ti = 0; ti < turnList.length; ti++) {
            const turn = turnList[ti];
            const txt = String(turn?.text || '').trim();
            if (!txt) continue;
            recentTexts.push(txt);
            const toks = txt.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
            if (ti === 0 && toks.length >= 3) {
              const op = toks.slice(0, 3).join(' ');
              openerCounts.set(op, (openerCounts.get(op) || 0) + 1);
            }
            for (let i = 0; i <= toks.length - 3; i++) {
              const w1 = toks[i]!;
              const w2 = toks[i + 1]!;
              const w3 = toks[i + 2]!;
              const substantive = [w1, w2, w3].filter((w) => w.length >= 3 && !NGRAM_IGNORE_WORDS.has(w)).length;
              if (substantive < 2) continue;
              seenInSeg.add(`${w1} ${w2} ${w3}`);
            }
            const spk = String(turn?.name || hmap.get(String(turn?.speaker || '')) || '').trim().toLowerCase();
            if (spk && wantedHosts.has(spk)) {
              const arr = byHost.get(spk) || [];
              arr.push(txt);
              byHost.set(spk, arr);
            }
          }
          for (const tri of seenInSeg) {
            stationSegCounts.set(tri, (stationSegCounts.get(tri) || 0) + 1);
          }
        }
      }
    } catch {
      // No transcripts yet
    }

    const banned = new Set<string>();
    // Always ban Stuart's retired "heat death"/"entropy" & Anna's "Oh my gosh"/"Hold everything" loops whenever relevant
    if (wantedHosts.has('stuart')) {
      banned.add('"heat death" / "entropy" / "drifting toward heat death"');
    }
    if (wantedHosts.has('anna')) {
      banned.add('"Oh my gosh" / "Hold everything" / "literally adorable"');
    }

    const joined = recentTexts.join('\n');
    for (const item of CRUTCH_WATCHLIST) {
      const hits = (joined.match(item.re) || []).length;
      if (hits >= item.minHits) {
        banned.add(`"${item.label}"`);
      }
    }

    // Dynamic per-host n-gram detector: catch ANY emerging 3-word verbal crutch repeated >= 3x by a host
    for (const [hostKey, lines] of byHost.entries()) {
      const counts = new Map<string, number>();
      for (const l of lines) {
        const toks = l.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
        const seenInLine = new Set<string>();
        for (let i = 0; i <= toks.length - 3; i++) {
          const w1 = toks[i]!;
          const w2 = toks[i + 1]!;
          const w3 = toks[i + 2]!;
          // Require at least 2 substantive non-stopword tokens
          const substantive = [w1, w2, w3].filter((w) => w.length >= 3 && !NGRAM_IGNORE_WORDS.has(w)).length;
          if (substantive < 2) continue;
          const tri = `${w1} ${w2} ${w3}`;
          if (!seenInLine.has(tri)) {
            seenInLine.add(tri);
            counts.set(tri, (counts.get(tri) || 0) + 1);
          }
        }
      }
      const emerging = Array.from(counts.entries())
        .filter(([, c]) => c >= 3)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      for (const [phrase] of emerging) {
        banned.add(`"${phrase}" (overused by ${hostKey} recently)`);
      }
    }

    // Dynamic station-wide n-gram detector: catch phrases appearing across >= 4 recent segments
    const stationEmerging = Array.from(stationSegCounts.entries())
      .filter(([, c]) => c >= 4)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    for (const [phrase] of stationEmerging) {
      banned.add(`"${phrase}" (repeated across recent shows)`);
    }

    // Dynamic Turn-1 opener detector: catch identical show openings repeated >= 3x
    const repeatedOpeners = Array.from(openerCounts.entries())
      .filter(([, c]) => c >= 3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2);
    for (const [op] of repeatedOpeners) {
      banned.add(`opening with "${op}..."`);
    }

    return Array.from(banned).slice(0, 16);
  }

  /** Build the per-episode freshness & rotating voice-flavor prompt directive for a pair/group of hosts. */
  async buildEpisodeFreshnessBlock(hostNames: string[]): Promise<string> {
    const lines: string[] = ['FRESHNESS & VARIETY DIRECTIVE FOR THIS SPECIFIC EPISODE (MANDATORY — NO RECYCLED CATCHPHRASES!):'];
    const low = new Set(hostNames.map((h) => h.trim().toLowerCase()));

    for (const h of hostNames) {
      const flavor = await this.nextHostFlavor(h);
      if (flavor) {
        lines.push(`- ${h.toUpperCase()} FRESH ANGLE THIS SHOW: ${flavor}`);
      }
    }

    if (low.has('stuart')) {
      const lens = await this.nextStuartDreadLens();
      lines.push(
        `- STUART'S FRESH EXISTENTIAL DREAD LENS THIS SHOW (USE THIS ANGLE INSTEAD OF OLD CLICHES): "${lens}". NEVER say "heat death", "heat death of the universe", "drifting toward heat death", or "we're all just packets"!`,
      );
    }

    const banned = await this.mineRecentOverusedPhrases(hostNames);
    if (banned.length > 0) {
      lines.push(
        `- RECENTLY OVERUSED PHRASES BENCHED FOR THIS SHOW (DO NOT USE ANY OF THESE): ${banned.join(', ')}. Invent brand-new phrasing, fresh reactions, and surprising comparisons!`,
      );
    }

    lines.push(
      '- OPENING & TRANSITION RULE: Vary every turn opening — do NOT start multiple turns with "You know what", "Hold on", "Hold everything", "Honestly", "Speaking of things", or "Oh my gosh". Avoid the cliché "it\'s not just X, it\'s Y" sentence pattern, avoid filler "actually" / "massive", and vary how you open Turn 1 instead of repeating "Welcome back to NIX/FM".',
    );
    return lines.join('\n');
  }
}

const ANNA_FRESH_REACTIONS = [
  'Wait a second!',
  'No way!',
  'Okay, stop it!',
  'Whoa, seriously?',
  'Shut the front door!',
  'Okay, I love that!',
  'Wait, run that back!',
  'Hang on, seriously?!',
];

const LARRY_CHAIR_SWAPS = [
  'Good to be in the booth',
  'Always good to jump on the mic',
  'Happy to crash the booth',
  'Good to pull up a mic',
  'Glad to drop in on this one',
  'Good to be back on the desk',
];

const BROADCAST_WALL_SWAPS = [
  'on your screen',
  'on the broadcast console',
  'on the player artwork',
  'right on the NIX/FM console',
];

const STUART_HEAT_DEATH_SWAPS = [
  'silent bit-rot in unverified storage',
  'floating-gate electrons leaking out of an unplugged SSD',
  'an orphaned TCP packet hitting TTL zero',
  'the Year 2038 Unix clock cliff',
  'a detached Git branch nobody will ever merge',
  'cosmic rays flipping bits in non-ECC memory',
];

/** Deterministic post-LLM safety scrub that catches stubborn crutch phrases before TTS synthesis. */
export function scrubOverusedCrutchesInTurns<T extends { name?: string; speaker?: string; text: string }>(
  turns: T[],
  seed = 0,
): { turns: T[]; rewrites: number } {
  let rewrites = 0;
  let youKnowWhatSeen = 0;
  let honestlySeen = 0;
  let actuallySeen = 0;
  let holdOpenerSeen = 0;
  let speakingOfSeen = 0;
  let swapIdx = Math.abs(seed);

  const out = turns.map((t) => {
    let text = String(t.text || '');

    // 1. Permanently retire Stuart's (or any host's) "heat death" & existential "entropy" crutch
    if (/\b(?:drifting\s+toward\s+|hurtling\s+toward\s+(?:the\s+)?)?heat\s+death(?:\s+of\s+the\s+universe)?\b/i.test(text)) {
      const replacement = STUART_HEAT_DEATH_SWAPS[swapIdx++ % STUART_HEAT_DEATH_SWAPS.length]!;
      text = text.replace(
        /\b(?:drifting\s+toward\s+|hurtling\s+toward\s+(?:the\s+)?)?heat\s+death(?:\s+of\s+the\s+universe)?\b/gi,
        replacement,
      );
      rewrites += 1;
    }
    if (/\b(?:drifting\s+toward\s+|sliding\s+toward\s+|slow\s+|inevitable\s+|cosmic\s+)entropy\b/i.test(text)) {
      const replacement = STUART_HEAT_DEATH_SWAPS[swapIdx++ % STUART_HEAT_DEATH_SWAPS.length]!;
      text = text.replace(
        /\b(?:drifting\s+toward\s+|sliding\s+toward\s+|slow\s+|inevitable\s+|cosmic\s+)entropy\b/gi,
        replacement,
      );
      rewrites += 1;
    }

    // 2. Permanently curb Anna's "Oh my gosh" loop with varied lively reactions
    if (/\boh\s+my\s+gosh[!,.]*/i.test(text)) {
      text = text.replace(/\boh\s+my\s+gosh[!,.]*/gi, () => {
        rewrites += 1;
        return ANNA_FRESH_REACTIONS[swapIdx++ % ANNA_FRESH_REACTIONS.length]!;
      });
    }

    // 3. Replace stale "literally adorable" crutch
    if (/\bliterally\s+adorable\b/i.test(text)) {
      text = text.replace(/\bliterally\s+adorable\b/gi, 'genuinely slick');
      rewrites += 1;
    }

    // 4. Retire Larry's verbatim prompt-parroted "Always glad to grab a chair here"
    if (/\b(?:always\s+)?glad\s+to\s+grab\s+a\s+chair(?:\s+here)?\b/i.test(text)) {
      text = text.replace(/\b(?:always\s+)?glad\s+to\s+grab\s+a\s+chair(?:\s+here)?\b/gi, () => {
        rewrites += 1;
        return LARRY_CHAIR_SWAPS[swapIdx++ % LARRY_CHAIR_SWAPS.length]!;
      });
    }

    // 5. Retire stale "on the NIX/FM 2.0 page" phrasing now that Broadcast Control Wall is live
    if (/\bon\s+the\s+nix\s*\/?\s*fm\s+2\.0\s+page\b/i.test(text)) {
      text = text.replace(/\bon\s+the\s+nix\s*\/?\s*fm\s+2\.0\s+page\b/gi, () => {
        rewrites += 1;
        return BROADCAST_WALL_SWAPS[swapIdx++ % BROADCAST_WALL_SWAPS.length]!;
      });
    }

    // 6. Cap "You know what," openers to at most ONCE per entire segment
    if (/^\s*you\s+know\s+what[,?!]?\s+/i.test(text)) {
      youKnowWhatSeen += 1;
      if (youKnowWhatSeen > 1) {
        text = text.replace(/^\s*you\s+know\s+what[,?!]?\s+/i, '');
        if (text.length > 0) text = text[0]!.toUpperCase() + text.slice(1);
        rewrites += 1;
      }
    }

    // 7. Cap "Hold everything!" / "Wait, hold on," openers to at most ONCE per segment
    if (/^\s*(?:hold\s+everything[!,.]*|wait,?\s+hold\s+on[!,.]*)\s+/i.test(text)) {
      holdOpenerSeen += 1;
      if (holdOpenerSeen > 1) {
        text = text.replace(/^\s*(?:hold\s+everything[!,.]*|wait,?\s+hold\s+on[!,.]*)\s+/i, '');
        if (text.length > 0) text = text[0]!.toUpperCase() + text.slice(1);
        rewrites += 1;
      }
    }

    // 8. Cap "Honestly," filler to at most ONCE per segment (leading or mid-turn)
    text = text.replace(/(^|[.!?]\s+|\s+)honestly,\s+/gi, (match, prefix, offset) => {
      honestlySeen += 1;
      if (honestlySeen <= 1) return match;
      rewrites += 1;
      return prefix;
    });
    if (text.length > 0 && honestlySeen > 1 && /^[a-z]/.test(text)) {
      text = text[0]!.toUpperCase() + text.slice(1);
    }

    // 9. Cap "Speaking of things..." transitions to at most ONCE per segment
    if (/^\s*speaking\s+of\s+things\b/i.test(text)) {
      speakingOfSeen += 1;
      if (speakingOfSeen > 1) {
        text = text.replace(/^\s*speaking\s+of\s+things\b/i, 'On that note');
        rewrites += 1;
      }
    }

    // 10. Trim excess filler "actually" after the first occurrence in a segment (262x in 120 segs!)
    text = text.replace(/\bactually\b/gi, (match, offset, full) => {
      actuallySeen += 1;
      if (actuallySeen <= 1) return match;
      // Preserve sentence-leading "Actually," when it flips a point; drop mid-clause filler "actually "
      if (offset === 0) return match;
      const before = full.slice(Math.max(0, offset - 2), offset);
      if (/[.!?]\s*$/.test(before)) return match;
      rewrites += 1;
      return '';
    }).replace(/\s{2,}/g, ' ').replace(/\s+([,.;!?])/g, '$1').trim();

    return { ...t, text };
  });

  return { turns: out, rewrites };
}
