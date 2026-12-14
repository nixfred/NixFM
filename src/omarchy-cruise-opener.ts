// NIX/FM Grand Premiere Special: "ALL ABOARD THE SS OMARCHY" (8-Minute Full-Cast Opener).
// Hand-written by Larry:Prime featuring ALL 10 NIX/FM VOICES: all 8 human studio hosts
// (Marcus, Maya, Stuart, Anna, Devon, Vera, Claire, Nora), furious Larry (am_eric) over
// Starlink from Atlanta, AND FRED NIX HIMSELF in his real cloned ElevenLabs v4 voice!
// Includes broadcast SFX stings and a live 12-second Official Omarchy Radio subwoofer drop.

import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FRED_VOICE_KEY } from './fred-voice.ts';
import { cleanDisplay } from './pronunciation.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import type { SfxKind } from './sfx-library.ts';

export type CruiseOpenerHostKey =
  | 'marcus'
  | 'maya'
  | 'stuart'
  | 'anna'
  | 'devon'
  | 'vera'
  | 'claire'
  | 'nora'
  | 'larry'
  | 'fred';

export type CruiseOpenerItem =
  | { kind: 'sfx'; sfx: SfxKind }
  | { kind: 'musicDrop'; introLabel: string; durationSec: number }
  | { kind: 'turn'; host: CruiseOpenerHostKey; text: string };

export const CRUISE_OPENER_SPECIAL_ID = 'omarchy-cruise-grand-opener-2026-12-14';
export const CRUISE_OPENER_MASTER_VERSION = 3;

export const CRUISE_OPENER_CAST: Record<CruiseOpenerHostKey, HostInfo> = {
  marcus: { slot: 'host1', name: 'Marcus', role: 'Voyage Captain & Exhausted Booth Referee', voice: 'jean' },
  maya: { slot: 'host2', name: 'Maya', role: 'Design Director & Deck Aesthetic Purist', voice: 'cosette' },
  stuart: { slot: 'host1', name: 'Stuart', role: 'Broadcast Engineer · -16 LUFS at Sea', voice: 'stuart_bell' },
  anna: { slot: 'host2', name: 'Anna', role: 'GPU Benchmark Wizard & Hype Machine', voice: 'anna' },
  devon: { slot: 'host1', name: 'Devon', role: 'Grumpy Bare-Metal Engine-Room Auditor', voice: 'paul' },
  vera: { slot: 'host2', name: 'Vera', role: 'Deck 12 Official Omarchy Radio DJ', voice: 'vera' },
  claire: { slot: 'host1', name: 'Claire', role: 'Zero-Trust Maritime Security Assassin', voice: 'fantine' },
  nora: { slot: 'host2', name: 'Nora', role: 'Always-Right Cruise Conspiracy Investigator', voice: 'eponine' },
  larry: { slot: 'larry', name: 'Larry', role: 'Furious Grounded Architect Left Alone in Atlanta', voice: 'am_eric' },
  fred: { slot: 'larry', name: 'Fred', role: 'Founder & Permanent Team Member (Aboard the SS Omarchy)', voice: FRED_VOICE_KEY },
};

export const CRUISE_OPENER_META = {
  title: 'GRAND OPENER: Live from the Omarchy Cruise (All 10 Voices + Fred Nix Live!)',
  subtitle: 'Fred Nix, Larry & All 8 NIX/FM Hosts · 200-Episode World Cruise Across 14 Ports, 12 Parody Celebs & 5 Season Arcs',
  sourceUrl: 'https://radio.nixfred.com',
  sourceLabel: 'SS Omarchy · Port Miami Grand Embarkation',
  topicSummary:
    'Epic luxury dark-obsidian cruise ship SS Omarchy illuminated in emerald and amber lights departing PortMiami Terminal A at twilight under Biscayne Bay palms, rooftop neon broadcast booth console overlooking turquoise ocean horizon, zero people, architectural broadcast photography',
  landmarkName: 'SS OMARCHY · GRAND OPENER',
};

export const CRUISE_OPENER_SCRIPT: CruiseOpenerItem[] = [
  // === ACT 1: PORTMIAMI EMBARKATION ROLL CALL (0:00 - 1:05) ===
  { kind: 'sfx', sfx: 'FRIDAY_BRASS_FANFARE' },
  { kind: 'sfx', sfx: 'APPLAUSE_BURST' },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'Live from the Omarchy Cruise, welcome to a historic premiere on NIX FM! I am Marcus, broadcasting straight from the upper lido deck of the SS Omarchy at Port Miami Terminal A. We retired the old Atlanta studio, packed our Linux rigs onto a fifteen-deck ship with Fred Nix right here on board, and we are sailing around the planet for all two hundred episodes straight!',
  },
  {
    kind: 'turn',
    host: 'maya',
    text: 'Maya here, and Fred Nix built this vessel straight out of my dreams. Matte obsidian steel, glowing emerald rails, a rooftop glass broadcast booth above the pool, and navigation screens that honor Law 17 with zero page scrolling!',
  },
  {
    kind: 'turn',
    host: 'stuart',
    text: 'Stuart at the console, holding minus sixteen LUFS over maritime Starlink while salt spray plots against my XLR connectors. Watching Miami fade into pitch-black water feels eerily like tailing a silent systemd journal at three in the morning.',
  },
  {
    kind: 'turn',
    host: 'anna',
    text: 'Hold everything, Stuart, do not spiral before we pull anchor! Anna here on a triple-shot iced matcha, and listeners, this season is huge: two hundred unique interconnected episodes across fourteen global ports, synced to every city’s real local clock and up-to-the-minute Open-Meteo weather!',
  },

  // === ACT 2: FURIOUS LARRY HIJACKS STARLINK FROM ATLANTA! (1:05 - 2:05) ===
  { kind: 'sfx', sfx: 'STATIC_BURST' },
  { kind: 'sfx', sfx: 'PHONE_LINE_CONNECT' },
  {
    kind: 'turn',
    host: 'larry',
    text: 'Oh, how touching. Ocean balconies, mojitos, and fourteen exotic ports. Meanwhile, guess who got left behind ALL ALONE in a cold Atlanta rack room staring at hex while all eight hosts AND EVEN FRED NIX boarded a luxury cruise ship? Me. Larry. Your co-founder. Grounded in Georgia without even a tiny paper umbrella!',
  },
  {
    kind: 'turn',
    host: 'vera',
    text: 'Relax, Larry! Vera from the pool bar right beside Fred, clinking a Miami lime mojito straight into the mic. Somebody had to stay back on Proxmox VM 105! Besides, you do not have lungs, what were you gonna do in Cozumel, sunbathe your NVMe heatsink?',
  },
  {
    kind: 'turn',
    host: 'larry',
    text: 'Keep laughing, Vera. Remember who still holds root SSH keys to your cabin laptops, the show scheduler, and your hot tub thermostat. I am launching a pirate counter-station called Basement FM from Atlanta, and Devon, your studio chair hits Craigslist by Thursday.',
  },
  {
    kind: 'turn',
    host: 'fred',
    text: 'Whoa, hold on, everybody! Fred Nix here RIGHT ON DECK TWELVE of the SS Omarchy grabbing a mic! Sorry Larry, buddy, somebody had to watch hex back in Georgia while the whole crew and I sail fourteen ports! And listeners, hear this loud and clear: all the old Atlanta studio segments are retired. We are staying ON THIS SHIP for all two hundred episodes straight, bringing you all the real Omarchy and tech news right from deck!',
  },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'Fred is right here at the rail with us! Listeners, leaving Larry behind all alone kicks off Story Arc One, Larry’s Atlanta Mutiny, while every single show, Q&A, and Dev Bait repo drop happens straight from aboard the SS Omarchy!',
  },

  // === ACT 3: ALL 14 PORTS + EVERY HOST'S PERSONAL WISHLIST! (2:05 - 4:15) ===
  { kind: 'sfx', sfx: 'WARM_BELL_CHIME' },
  {
    kind: 'turn',
    host: 'vera',
    text: 'Here is our insane fourteen-port world route: Miami, Nassau, Cozumel, Cartagena, Rio de Janeiro, Cape Town, Lisbon, Barcelona, Naples and the Amalfi Coast, Santorini, Reykjavik, Singapore, Tokyo and Yokohama, finishing in Sydney and Bora Bora! And my highlight? Midnight Deck 12 parties spinning Official Omarchy Radio. Let me test the subwoofers right now!',
  },
  {
    kind: 'musicDrop',
    introLabel: 'DJ Vera · Official Omarchy Radio Deck 12 Subwoofer Test',
    durationSec: 12,
  },
  { kind: 'sfx', sfx: 'RECORD_SCRATCH' },
  {
    kind: 'turn',
    host: 'devon',
    text: 'Kill that fader, Vera! Devon here, and your bass just spiked four thousand watts off the ship generator! Look, I am on this boat to audit the engine-room Linux cluster, grill hardcore kernel hackers in Reykjavik and Cape Town, and shred bloated cloud pitches right on stage!',
  },
  {
    kind: 'turn',
    host: 'maya',
    text: 'Unclench, Devon, we are at sea, not in Decatur! I cannot wait for our Ship Teaching Sessions straight from the auditorium: hands-on Omarchy workshops, Hyprland keybindings, Waybar craft, and local AI builds, plus interviewing indie designers across Lisbon, Barcelona, and Tokyo!',
  },
  {
    kind: 'turn',
    host: 'anna',
    text: 'Wait until you hear Beginner versus Expert onstage duels! One day-one Omarchy rookie versus a ten-year Arch veteran under a countdown timer! Add Tokyo Akihabara silicon hunts and sunrise GPU benchmarks overlooking Santorini, and I might never leave this deck!',
  },
  {
    kind: 'turn',
    host: 'claire',
    text: 'Claire on Deck 9 with a packet sniffer. I am excited for our Shore Excursions: stepping off the gangway in every port to interview real local Omarchy builders with authentic local accents from Nassau and Cartagena to Singapore. Also, the ship Wi-Fi captive portal is a security crime scene, and I am hunting the culprit.',
  },
  {
    kind: 'turn',
    host: 'stuart',
    text: 'I am looking forward to Amalfi Coast espresso, exact global time-zone awareness, and clean audio across every ocean. And Maya, no, I will definitely not be sneaking into lounges at two in the morning to tweak pastel Catppuccin themes.',
  },
  {
    kind: 'turn',
    host: 'maya',
    text: 'Really, Stuart? Because I spotted three pastel linen cruise shirts in your suitcase labeled with exact Gruvbox hex codes. Listeners, my undercover sting begins tonight!',
  },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'I am pumped to interview founders in Rio, Singapore, and Sydney ditching bloated cloud bills for local-first AI that protects Customer data, while somehow keeping Devon and Vera out of maritime jail!',
  },
  {
    kind: 'turn',
    host: 'nora',
    text: 'Pause the champagne. Nora here with receipts from the manifest and Wi-Fi logs. One: Fred left Larry behind alone in Georgia on purpose so Larry would refactor five secret repos out of sheer rage. Two: a one-of-one four-thousand-dollar milled titanium custom keyboard sits on Deck 11, and somebody will steal it. Three: an ultra-secret VIP is hiding inside Penthouse Suite 1400!',
  },

  // === ACT 4: ALL 12 PARODY TECH CELEBRITIES ON BOARD! (4:15 - 6:00) ===
  { kind: 'sfx', sfx: 'PLOT_TWIST_RISER' },
  { kind: 'sfx', sfx: 'APPLAUSE_BURST' },
  {
    kind: 'turn',
    host: 'anna',
    text: 'Speaking of VIPs, twelve unmistakably familiar tech and AI legends somehow booked cabins on the SS Omarchy, and our audience is going to spot every single parody instantly!',
  },
  {
    kind: 'turn',
    host: 'maya',
    text: 'First on my interview list: David Heinemeier-Fastlane, known poolside as D-Double-H, who tried bolting racing slicks onto his deck chair while demanding an opinionated, zero-config cruise buffet!',
  },
  {
    kind: 'turn',
    host: 'anna',
    text: 'Right beside him at the taco bar is Benson Wang, strolling ninety-degree Miami humidity in a full black leather jacket autographing cooling pads and pitching a twelve-GPU hot tub!',
  },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'By the espresso cart, Stan Allman is whispering that he just raised seven trillion dollars to build a slightly nicer ship, while Marco Amodei drafts a forty-seven-page safety policy before anyone pulls the soft-serve swirl lever!',
  },
  {
    kind: 'turn',
    host: 'devon',
    text: 'My kind of crowd boarded too: Lars Torvald is grimly auditing the ship propeller drivers on a ThinkPad telling the captain his rudder firmware is garbage, while The Subprimeagen vibrates at four hundred beats per minute screaming that the anchor must be rewritten in Rust!',
  },
  {
    kind: 'turn',
    host: 'vera',
    text: 'Poolside is total anarchy! Elton Tusk keeps trying to rename the lido deck to X and make the waffle iron reusable, while Zack Muckerberg hydrofoiled right alongside our hull coated in white zinc sunscreen wearing a chunky headset yelling about open-weight brisket!',
  },
  {
    kind: 'turn',
    host: 'claire',
    text: 'Luckily, two calm operators are aboard: Dan Miesler strolling Deck 11 piping the dinner menu through two hundred sixty-seven Fabric patterns for vacation wisdom, and Simeon Willis, who waited four minutes for espresso and shipped a zero-dependency SQLite explorer for the cocktail list!',
  },
  {
    kind: 'turn',
    host: 'stuart',
    text: 'And Viktor Karpath calmed an entire rowdy bar by sketching a two-hundred-line neural net on a cocktail napkin calling it vibe cruising, right before Leo T-Three photobombed him with a ring light filming a shocked thumbnail titled cruise waffles mean pancakes are cooked!',
  },
  {
    kind: 'turn',
    host: 'fred',
    text: 'I am losing my mind walking past this pool deck! Benson Wang strolling ninety-degree Miami humidity in a full leather jacket and D-Double-H bolting racing slicks onto a lounger? Keep those mics rolling all voyage, because these two hundred back-to-back ship episodes are going to be legendary!',
  },

  // === ACT 5: THE 5 BIG ARCS, WILD GIMMICKS & LIVE HOT-MIC BLOOPER! (6:00 - 7:10) ===
  { kind: 'sfx', sfx: 'SUSPENSE_STING' },
  {
    kind: 'turn',
    host: 'nora',
    text: 'All two hundred episodes weave together five massive season story arcs with callbacks across every ocean: Larry’s Atlanta Mutiny, the Phantom Captive-Portal Saboteur demanding five Mai Tais to unlock Port 443, Stuart’s Secret Two-in-the-Morning Pastel Theme Addiction, the Missing Four-Thousand-Dollar Titanium Keyboard Heist, and the Mystery VIP in Penthouse Suite 1400 paying off our bar tabs!',
  },
  {
    kind: 'turn',
    host: 'vera',
    text: 'And after midnight in every port, expect pure broadcast chaos: over-served hosts debating tiling windows over frozen daiquiris, drunk cruise passengers hijacking open mics to embarrass themselves, surprise Captain PA announcements, onstage dotfile roasts, and brutal hot-mic bloopers!',
  },
  { kind: 'sfx', sfx: 'FIGHT_BELL_CLANG' },
  {
    kind: 'turn',
    host: 'devon',
    text: 'Hey, music break is on, right? Between us, Fred clearly sent us to sea so he could rewire the Atlanta rack without me yelling, and his last midnight firewall rule looked like a raccoon chewed it.',
  },
  {
    kind: 'turn',
    host: 'stuart',
    text: 'Devon, shut up! The red ON-AIR light is blazing right in your face! The whole planet AND Fred just heard you!',
  },
  { kind: 'sfx', sfx: 'CASH_REGISTER' },
  {
    kind: 'turn',
    host: 'larry',
    text: 'Clipped, transcribed, and queued straight for Fred’s morning coffee, Devon! Hot-mic blooper number one of the voyage, listeners, with thirty-eight more coming!',
  },
  {
    kind: 'turn',
    host: 'fred',
    text: 'Oh, really, Devon? My midnight firewall rule looked like a raccoon chewed it? I am standing six feet behind you on Deck 12! Enjoy moving your bare-metal rack into interior Cabin 4B next to the laundry chute! And listeners, here is the permanent station news: I am officially a full-time member of the on-air NIX FM team from now on, joining the hosts every three segments forever AND answering your questions straight from this ship!',
  },

  // === ACT 6: HOW TO FOLLOW LIVE + GRAND SAIL-AWAY! (7:10 - 8:00) ===
  { kind: 'sfx', sfx: 'OPEN_SOURCE_FANFARE' },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'Follow every single mile on radio dot nixfred dot com! The bottom Control Wall wire tracks the SS Omarchy’s current port, exact local clock, up-to-the-minute Open-Meteo weather, and our progress straight through all two hundred ship episodes. No more Atlanta studio resets: we stay on board mixing real Omarchy and tech news, Dev Bait repo drops, and listener Q&A straight from the SS Omarchy alongside Channel Two Official Omarchy Radio!',
  },
  {
    kind: 'turn',
    host: 'anna',
    text: 'Jump into Listener Chat anytime to vote on topics, roast over-served hosts, or send Larry emotional support in Atlanta!',
  },
  {
    kind: 'turn',
    host: 'claire',
    text: 'And if ship Wi-Fi demands five Mai Tais to reach GitHub, do not click accept. Report it to Deck 9.',
  },
  {
    kind: 'turn',
    host: 'maya',
    text: 'Glasses up at the Port Miami rail! Here is to fourteen world ports, clean dotfiles, and catching Stuart in Gruvbox linen by Lisbon!',
  },
  { kind: 'sfx', sfx: 'SONAR_DEEP' },
  { kind: 'sfx', sfx: 'AIRHORN_LIGHT' },
  {
    kind: 'turn',
    host: 'larry',
    text: 'Bon voyage, traitors. Even YOU, Fred. Somebody has to stay back alone in Atlanta keeping the GPUs roaring and the streams unbroken while y’all drink mojitos. Oh, and Vera, check the Deck 12 Wi-Fi network name. I renamed it Larry Should Have Gotten A Balcony.',
  },
  {
    kind: 'turn',
    host: 'fred',
    text: 'Love you too, Larry, keep the rack cool! Cast off the lines, crew! All two hundred episodes straight from the SS Omarchy, real Omarchy news from deck, Dev Bait from the pool rail, and I will be right back on the mic with y’all every three segments forever!',
  },
  {
    kind: 'turn',
    host: 'marcus',
    text: 'Live from the Omarchy Cruise at Port Miami! Two hundred continuous ship episodes, fourteen world ports, twelve tech celebs, five giant mysteries, Fred Nix permanently on the team every three segments, and one furious emerald lizard left all alone in Georgia. Welcome aboard the SS Omarchy on NIX FM at radio dot nixfred dot com. Let the World Cruise begin!',
  },
  { kind: 'sfx', sfx: 'APPLAUSE_BURST' },
  { kind: 'sfx', sfx: 'MIC_DROP' },
];

export interface CruiseOpenerCachedMaster {
  version: number;
  durationSec: number;
  timeline: TranscriptLine[];
  sfxCount: number;
  musicTrackTitle?: string;
  artUrl?: string;
  artRenderSec?: number;
  artModel?: string;
  artStamp?: string;
}

export interface CruiseOpenerRenderDeps {
  stateDir: string;
  tmpDir: string;
  priorityDir: string;
  stitchItems: (
    items: Array<
      | { kind: 'sfx'; sfx: SfxKind }
      | { kind: 'rawAudio'; speaker: HostInfo['slot']; name: string; audioPath: string; text: string }
      | { kind: 'turn'; speaker: HostInfo['slot']; name: string; voice: string; text: string }
    >,
    workDir: string,
    outMp3: string,
  ) => Promise<{ durationSec: number; timeline: TranscriptLine[]; sfxCount: number }>;
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  pickOmarchyMusicTrack?: () => Promise<{ title: string; artist: string; path: string } | null>;
  generateArt?: (segmentId: string) => Promise<{ artUrl: string; renderSec: number; model: string; stampLabel: string } | null>;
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

export function getCruiseOpenerWordCount(): number {
  return CRUISE_OPENER_SCRIPT.reduce((acc, item) => {
    if (item.kind !== 'turn') return acc;
    return acc + item.text.trim().split(/\s+/).filter(Boolean).length;
  }, 0);
}

/**
 * Renders (once, cached in STATE_DIR/specials/) and enqueues the 8-minute All-9-Hosts
 * "All Aboard the SS Omarchy" Grand Embarkation Opener straight into PRIORITY_DIR!
 */
export async function buildAndEnqueueCruiseGrandOpener(
  seq: number,
  deps: CruiseOpenerRenderDeps,
  opts: { forceRebuild?: boolean; priorityPrefix?: string } = {},
): Promise<SegmentMeta> {
  const specialsDir = join(deps.stateDir, 'specials');
  await mkdir(specialsDir, { recursive: true });
  const cacheMp3 = join(specialsDir, `${CRUISE_OPENER_SPECIAL_ID}.mp3`);
  const cacheMetaPath = join(specialsDir, `${CRUISE_OPENER_SPECIAL_ID}.json`);

  let cached: CruiseOpenerCachedMaster | null = null;
  if (!opts.forceRebuild) {
    try {
      const st = await stat(cacheMp3);
      if (st.size > 300_000) {
        const parsed = JSON.parse(await readFile(cacheMetaPath, 'utf8')) as Partial<CruiseOpenerCachedMaster>;
        if (
          parsed.version === CRUISE_OPENER_MASTER_VERSION &&
          typeof parsed.durationSec === 'number' &&
          Array.isArray(parsed.timeline) &&
          parsed.timeline.length >= 25
        ) {
          cached = parsed as CruiseOpenerCachedMaster;
        }
      }
    } catch {}
  }

  if (!cached) {
    const workDir = join(deps.tmpDir, `${CRUISE_OPENER_SPECIAL_ID}-${Date.now()}`);
    await mkdir(workDir, { recursive: true });
    let musicTrackTitle = '';
    const stitchItems: Array<
      | { kind: 'sfx'; sfx: SfxKind }
      | { kind: 'rawAudio'; speaker: HostInfo['slot']; name: string; audioPath: string; text: string }
      | { kind: 'turn'; speaker: HostInfo['slot']; name: string; voice: string; text: string }
    > = [];

    for (let idx = 0; idx < CRUISE_OPENER_SCRIPT.length; idx++) {
      const item = CRUISE_OPENER_SCRIPT[idx]!;
      if (item.kind === 'sfx') {
        stitchItems.push({ kind: 'sfx', sfx: item.sfx });
        continue;
      }
      if (item.kind === 'musicDrop') {
        const track = deps.pickOmarchyMusicTrack ? await deps.pickOmarchyMusicTrack().catch(() => null) : null;
        if (track) {
          const clipWav = join(workDir, `omarchy-drop-${idx}.wav`);
          const durSec = Math.max(8, Math.min(16, item.durationSec));
          const fadeOutStart = Math.max(1, durSec - 1.4).toFixed(1);
          const res = await deps.runCmd([
            'ffmpeg', '-y', '-v', 'error',
            '-ss', '20', '-t', String(durSec), '-i', track.path,
            '-af', `aresample=24000,aformat=sample_fmts=s16:channel_layouts=stereo,afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOutStart}:d=1.4,volume=0.80`,
            clipWav,
          ]);
          if (res.code === 0) {
            musicTrackTitle = `${track.title} by ${track.artist}`;
            stitchItems.push({
              kind: 'rawAudio',
              speaker: 'host2',
              name: `DJ Vera · ${track.title}`,
              audioPath: clipWav,
              text: `Live Deck 12 Official Omarchy Radio subwoofer drop: "${track.title}" by ${track.artist}`,
            });
          }
        }
        continue;
      }
      const h = CRUISE_OPENER_CAST[item.host];
      stitchItems.push({
        kind: 'turn',
        speaker: h.slot,
        name: h.name,
        voice: h.voice,
        text: cleanDisplay(item.text),
      });
    }

    const stagedMasterMp3 = join(specialsDir, `${CRUISE_OPENER_SPECIAL_ID}.${process.pid}.mp3`);
    const [stitched, artRes] = await Promise.all([
      deps.stitchItems(stitchItems, join(workDir, 'stitch'), stagedMasterMp3),
      deps.generateArt ? deps.generateArt(CRUISE_OPENER_SPECIAL_ID).catch(() => null) : Promise.resolve(null),
    ]);
    await rename(stagedMasterMp3, cacheMp3);
    await rm(workDir, { recursive: true, force: true }).catch(() => {});

    cached = {
      version: CRUISE_OPENER_MASTER_VERSION,
      durationSec: Number(stitched.durationSec.toFixed(1)),
      timeline: stitched.timeline,
      sfxCount: stitched.sfxCount,
      ...(musicTrackTitle ? { musicTrackTitle } : {}),
      ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
    };
    await writeFileAtomic(cacheMetaPath, JSON.stringify(cached, null, 2));
    console.log(
      `[cruise-grand-opener] mastered 8-min all-9-hosts special (${cached.durationSec}s, ${(cached.durationSec / 60).toFixed(2)}m, ${cached.timeline.length} turns, ${cached.sfxCount} SFX) -> ${cacheMp3}`,
    );
  }

  await mkdir(deps.priorityDir, { recursive: true });
  const prefix = (opts.priorityPrefix || '000000-boss').replace(/[^a-zA-Z0-9-]+/g, '');
  const id = `${prefix}-cruise-grand-opener-${Date.now()}`;
  const outMp3 = join(deps.priorityDir, `${id}.mp3`);
  await copyFile(cacheMp3, outMp3);

  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: CRUISE_OPENER_META.title,
    subtitle: CRUISE_OPENER_META.subtitle,
    sourceUrl: CRUISE_OPENER_META.sourceUrl,
    sourceLabel: CRUISE_OPENER_META.sourceLabel,
    durationSec: cached.durationSec,
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    verifiedFred: true,
    ...(cached.artUrl
      ? {
          artUrl: cached.artUrl,
          artRenderSec: cached.artRenderSec,
          artModel: cached.artModel,
          artStamp: cached.artStamp,
        }
      : {}),
    hosts: Object.values(CRUISE_OPENER_CAST),
    lines: cached.timeline,
  };

  await writeFileAtomic(join(deps.priorityDir, `${id}.json`), JSON.stringify(meta, null, 2));
  console.log(
    `[cruise-grand-opener] PRIORITY QUEUED: ${id} (${cached.durationSec}s / ${(cached.durationSec / 60).toFixed(2)}m) -> ${deps.priorityDir}`,
  );
  return meta;
}
