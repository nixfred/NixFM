// NIX/FM 2.0 Local Per-Segment Artwork Engine (MOSS-Image-SFT on hex CT 300)
// The live producer can hold new renders while it rebuilds the audio queue.
// Composites a crisp, spell-checked NixNet broadcast stamp (person / @handle / ATL landmark / topic)
// via libass at top-left so names are always 100% accurate and never collide with the bottom play controls.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isStudioFormat } from './studio-format.ts';
import { fetchSourceGraphic } from './source-art.ts';
import { getActiveSeasonNumber } from './season-engine.ts';

export function bumperCoverId(order: number): string {
  const n = Number.isFinite(order) && order >= 1 ? Math.floor(order) : 1;
  return `bumper-cover-${String(n).padStart(2, '0')}`;
}

export function bsideCoverId(bsideNum: number): string {
  const n = Number.isFinite(bsideNum) && bsideNum >= 1 ? Math.floor(bsideNum) : 1;
  return `bside-cover-${String(n).padStart(2, '0')}`;
}

export function isPermanentArtId(id: string): boolean {
  return id.startsWith('bumper-cover-') || id.startsWith('bside-cover-');
}

export interface SegmentArtRequest {
  segmentId: string;
  title: string;
  subtitle?: string;
  topicSummary?: string;
  sourceUrl?: string;
  landmarkName?: string;
  format?: 'social' | 'broadcast';
  hosts?: string[];
  kind?: 'talk' | 'street' | 'qa' | 'takeover' | 'deepdive' | 'larry' | 'cruise' | 'station' | 'sub' | 'polar';
}

export interface SegmentArtResult {
  artUrl: string;
  artPath: string;
  artPrompt: string;
  stampLabel: string;
  renderSec: number;
  model: string;
}

// Live studio speech may use a cover that has already finished. Otherwise
// /art/<id>.jpg serves the studio cache until the artist publishes there.
export async function audioWithArt<T>(
  audio: Promise<T>, art: Promise<SegmentArtResult | null>, studio: boolean,
): Promise<[T, SegmentArtResult | null]> {
  if (!studio) return Promise.all([audio, art]);
  const ready = art.catch(err => {
    console.warn('[studio] artwork unavailable', err?.message);
    return null;
  });
  const rendered = await audio;
  return [rendered, await Promise.race([ready, Promise.resolve(null)])];
}

const MOSS_URL = (process.env.MOSS_URL || 'http://10.0.0.201:7860').replace(/\/+$/, '');
const MOSS_MODEL = process.env.MOSS_MODEL || '/opt/moss-image/models/MOSS-Image-SFT';
export function isSubmarineArtThemeActive(env: Record<string, string | undefined> = process.env): boolean {
  return getActiveSeasonNumber(env) === 3;
}
export function isSpaceStationArtThemeActive(env: Record<string, string | undefined> = process.env): boolean {
  return getActiveSeasonNumber(env) === 2;
}
export function isCruiseArtThemeActive(env: Record<string, string | undefined> = process.env): boolean {
  if (getActiveSeasonNumber(env) === 4 || isSubmarineArtThemeActive(env) || isSpaceStationArtThemeActive(env)) return false;
  const v = String(env.OMARCHY_CRUISE_THEME ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}
export function shouldScrapeSourceArt(
  req: Pick<SegmentArtRequest, 'sourceUrl' | 'kind'>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!req.sourceUrl || isStudioFormat(env)) return false;
  if (req.kind === 'cruise' || req.kind === 'station' || req.kind === 'sub' || req.kind === 'polar') return false;
  if (getActiveSeasonNumber(env) === 4 || isSubmarineArtThemeActive(env) || isSpaceStationArtThemeActive(env)) return false;
  return true;
}
const BASE_ART_STYLE_SUFFIX =
  'optimistic near-future cyberpunk editorial illustration, object and environment focal composition, strictly no people, no human faces, no portraits, clean atmospheric realism, deep obsidian slate shadows, warm broadcast console amber key lighting, electric emerald-mint and cyber-teal rim light, crisp focal silhouette, ultra detailed, no text, no letters, no watermarks, no UI chrome';
const SUBMARINE_OVERTONE_SUFFIX =
  'cinematic 16:9 deep-sea industrial sci-fi photography and editorial illustration set two miles beneath the Atlantic aboard weathered 1986 Cold-War research submarine NIX-DEEP 1, rich abyssal lighting and depth of field, ultra detailed, strictly no people, no divers, no sailors, no human faces, no portraits, no hands, no space stations, no astronauts, no cruise ships, no text, no letters, no watermarks, no UI chrome';
const SPACE_STATION_OVERTONE_SUFFIX =
  'cinematic 16:9 sci-fi space photography and editorial illustration set in low Earth orbit around weathered 1998 future-ghetto Station NIX-1, rich varied lighting and depth of field, ultra detailed, strictly no people, no astronauts, no human faces, no portraits, no hands, no wooden decks, no boats, no text, no letters, no watermarks, no UI chrome';
const CRUISE_OVERTONE_SUFFIX =
  'subtle luxury cyber-nautical cruise ship overtones aboard the SS Omarchy ocean liner, polished teak ship deck railing, illuminated maritime brass porthole accents, glowing neon Lido deck lights shimmering over ocean horizon reflections, ' +
  BASE_ART_STYLE_SUFFIX;

// 16 radically distinct orbital locations, camera angles, and color palettes so consecutive
// segments NEVER clone the same centered cupola-window frame!
export const ORBITAL_CAMERA_SHOTS: readonly { id: string; scene: string; palette: string }[] = [
  {
    id: 'exterior-wide-solar',
    scene: 'Dramatic wide exterior space photograph from 120 meters out in pitch-black space showing a sprawling patchwork 1998 modular space station with massive golden solar wings, patched thermal blankets, and tiny blinking emerald beacon lights above sunlit white cloud swirls far below',
    palette: 'blinding solar gold rim light against deep ink-black void and bright cyan Earth glow',
  },
  {
    id: 'zero-g-macro-hardware',
    scene: 'Tight cinematic macro close-up inside a zero-gravity orbital cabin: a custom mechanical keyboard, tangled glowing fiber-optic patch cables, a stainless steel espresso flask, and glowing holographic telemetry cubes floating mid-air past a small circular bulkhead porthole',
    palette: 'warm amber tungsten highlights with electric mint LED reflections on brushed titanium',
  },
  {
    id: 'exterior-truss-spine',
    scene: 'Vertigo-inducing wide-angle perspective looking straight down the length of an exterior aluminum space station girder truss wrapped in crinkled gold Kapton foil, frosted cooling radiators, and coiled yellow umbilical hoses extending into the blazing starfield',
    palette: 'crisp high-contrast silver sunlight, metallic gold foil, and icy cobalt shadow',
  },
  {
    id: 'docking-port-exterior',
    scene: 'Exterior dramatic three-quarter close-up of a scarred heavy steel orbital docking ring with glowing amber laser alignment crosshairs, puffing white RCS thruster frost plumes, and a sleek silver cargo capsule lining up against deep stars',
    palette: 'warm amber docking beacons, crisp white thruster vapor, and cold slate titanium',
  },
  {
    id: 'outer-hull-hex-radiator',
    scene: 'Atmospheric sci-fi closeup of a compact matte-black liquid-cooled local-AI compute cluster bolted to frosted -270C exterior hull radiator fins, shimmering crystalline vacuum frost coating glowing emerald-mint and violet optical heat-pipes',
    palette: 'glacial cyan frost, emerald compute glow, and deep violet radiator reflections',
  },
  {
    id: 'centrifuge-synth-corridor',
    scene: 'Sweeping curved interior of a rotating 0.4G orbital centrifuge synth bay with tilted retro-futuristic analog synthesizers, glowing audio spectrum bars, and bungee-strapped vinyl crates lining the cylindrical titanium walls',
    palette: 'vibrant neon-magenta, warm analog amber, and electric teal club rim light',
  },
  {
    id: 'bulkhead-7b-hallway',
    scene: 'Moody low-angle corridor shot down a narrow industrial 1998 orbital tunnel leading to a welded steel hazard-striped blast door (Section 7B), mysterious glowing cobalt-blue router LEDs flickering through a ventilation grate',
    palette: 'noir industrial shadows, hazard yellow-crimson accents, and eerie cobalt LED spill',
  },
  {
    id: 'antenna-dish-aurora',
    scene: 'Dramatic exterior shot of towering high-gain parabolic radio dishes and copper microwave waveguides mounted on the station spine, aimed down toward ribbons of glowing green aurora borealis and tiny lightning flashes over Earth night clouds',
    palette: 'luminous emerald aurora glow, burnished copper, and midnight indigo',
  },
  {
    id: 'hydroponics-galley',
    scene: 'Vibrant zero-gravity orbital hydroponics bay and galley with glowing purple-pink LED vertical herb pods, floating glass water droplets, brushed steel Velcro cabinets, and a retro bolted microwave humming softly',
    palette: 'vivid magenta-violet grow-light bloom contrasted against cool steel and mint LEDs',
  },
  {
    id: 'airlock-chamber',
    scene: 'Architectural interior of a heavy circular orbital airlock chamber with massive locking wheel lugs, yellow-black safety chevrons, empty reflective flight helmets mounted on wall racks, and frosted analog pressure dials',
    palette: 'dramatic orange-amber decompression warning strobe over dark steel',
  },
  {
    id: 'eclipse-sunrise-silhouette',
    scene: 'Epic backlit silhouette of the entire patchwork space station floating right across Earths razor-thin glowing crimson-and-gold orbital sunrise terminator, with the luminous Milky Way arc stretching across deep black space behind it',
    palette: 'fiery crimson-gold atmospheric limb glow and crisp black station silhouette',
  },
  {
    id: 'zero-g-workbench',
    scene: 'Overhead editorial still-life of a magnetized zero-G electronics repair bench: exposed precision silicon circuit boards, glowing green oscilloscope waveform traces, bungee-tethered titanium calipers, and coiled solder floating softly',
    palette: 'warm brass desk-lamp pool, phosphor-green oscilloscope glow, dark matte metal',
  },
  {
    id: 'nadir-megacity-window',
    scene: 'Dramatic straight-down nadir camera view through a heavy reinforced floor observation hatch looking 254 miles straight down at golden spiderwebs of nocturnal megacity lights, glowing coastline rivers, and moonlit clouds',
    palette: 'glittering amber city webs on deep sapphire ocean darks framed by riveted dark steel',
  },
  {
    id: 'power-battery-vault',
    scene: 'Industrial sci-fi interior of the orbital solar battery vault filled with glowing modular power cells, thick braided orange high-voltage busbars, backlit analog needle voltmeters, and pulsing cyan coolant manifolds',
    palette: 'industrial burnt-orange cables, electric cyan coolant glow, dark gunmetal steel',
  },
  {
    id: 'vintage-tape-patchbay',
    scene: 'Close-up editorial shot of a retro 1998 orbital broadcast patchbay with spinning metallic reel-to-reel tape decks, glowing green phosphor CRT audio monitors, braided XLR patch cables, and warm glowing vacuum tubes',
    palette: 'warm vacuum-tube amber, vintage CRT phosphor green, brushed aluminum',
  },
  {
    id: 'cupola-console-asymmetric',
    scene: 'Asymmetric wide interior angle across battered mixing faders and suspended boom microphones inside an angular multi-pane glass orbital cupola looking out at Earths bright turquoise ocean curvature and wispy clouds',
    palette: 'bright orbital daylight turquoise, warm analog console amber, crisp chrome',
  },
] as const;

export function pickOrbitalCameraShot(segmentId: string): { id: string; scene: string; palette: string } {
  // Deterministic non-repeating rotation keyed off segment sequence number or hash
  const seqMatch = /^0*(\d+)-/.exec(String(segmentId || ''));
  if (seqMatch?.[1]) {
    const seqNum = Number.parseInt(seqMatch[1], 10);
    if (Number.isFinite(seqNum)) {
      // Spread odd/even seq numbers evenly (talk segments often jump by 2 because bumpers sit between them!)
      const step = Math.floor(seqNum / 2) + (seqNum % 2);
      return ORBITAL_CAMERA_SHOTS[Math.abs(step) % ORBITAL_CAMERA_SHOTS.length]!;
    }
  }
  let h = 2166136261;
  const s = String(segmentId || 'nix1');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ORBITAL_CAMERA_SHOTS[Math.abs(h) % ORBITAL_CAMERA_SHOTS.length]!;
}
// 16 radically distinct abyssal submarine locations, camera angles, and color palettes for Season 3 (NIX-DEEP 1)
export const SUBMARINE_CAMERA_SHOTS: readonly { id: string; scene: string; palette: string }[] = [
  {
    id: 'exterior-abyssal-hull',
    scene: 'Dramatic wide exterior underwater photograph in pitch-black deep Atlantic waters showing a weathered 1986 olive-drab titanium research submarine cruising past a glowing seabed fiber-optic trunk cable with twin emerald floodlights slicing through bioluminescent plankton',
    palette: 'electric emerald sonar beams, deep obsidian abyssal blue, warm amber hull marker strobes',
  },
  {
    id: 'conning-sonar-crt',
    scene: 'Asymmetric close-up inside a riveted steel submarine conning tower across a glowing green phosphor CRT radar scope, brass depth needle gauges, bolted broadcast faders, and suspended studio microphones under warm red-amber instrument lamps',
    palette: 'phosphor CRT emerald, warm vintage brass amber, dark gunmetal steel',
  },
  {
    id: 'sea-chest-mineral-oil',
    scene: 'Industrial macro close-up of a matte-black bare-metal local AI compute rack submerged inside a crystal-clear mineral-oil immersion bath bolted straight against frosted 4-degree Celsius titanium submarine hull ribs with glowing optical cooling pipes',
    palette: 'glacial cyan coolant shimmer, crisp emerald compute LEDs, brushed cold titanium',
  },
  {
    id: 'torpedo-tube-4-vault',
    scene: 'Dramatic low-angle corridor shot inside a converted 1986 submarine torpedo room: heavy gleaming brass breech door on Torpedo Tube 4 retrofitted with a glowing emerald hardware security key scanner and a neon-striped waterproof telemetry buoy ready to launch',
    palette: 'burnished brass, hazard amber-black striping, electric emerald security glow',
  },
  {
    id: 'ballast-synth-cavern',
    scene: 'Atmospheric cylindrical riveted steel ballast cavern partially flooded with dark shimmering teal seawater reflecting tilted retro analog synthesizers, glowing audio spectrum bars, and heavy braided studio patch cables',
    palette: 'deep neon-magenta, rich analog amber, glowing abyssal teal water reflections',
  },
  {
    id: 'hydrothermal-vent-flyby',
    scene: 'Epic exterior deep-sea wide shot of the weathered research submarine gliding cautiously past towering black-smoker hydrothermal chimneys glowing faintly with volcanic orange fissures on the dark ocean floor',
    palette: 'volcanic molten amber against ink-black abyssal sapphire and cool cyan sonar light',
  },
  {
    id: 'periscope-moonlit-waves',
    scene: 'Dramatic split-surface photograph of a brass-and-steel submarine optical periscope breaking through choppy moonlit Atlantic swells with distant silhouette of a tiny wooden Starlink relay barge bobbing under storm clouds',
    palette: 'silver moonlight, stormy slate indigo waves, tiny warm amber barge lantern',
  },
  {
    id: 'repeater-1994-seafloor',
    scene: 'Moody close-up on the silty dark abyssal plain illuminated by a single focused spotlight revealing a barnacle-crusted 1994 titanium transatlantic cable repeater canister pulsing three tiny emerald-amber optical ticks',
    palette: 'noir ocean-floor slate, eerie emerald pulse, burnished copper cable armor',
  },
  {
    id: 'galley-oled-rivets',
    scene: 'Tight editorial interior of a narrow riveted 1986 olive-drab submarine galley and workstation where ultra-crisp frameless emerald OLED monitors sit bolted beside brass steam valves and glistening condensation droplets',
    palette: 'vintage olive steel, razor-sharp emerald display glow, warm tungsten galley lamp',
  },
  {
    id: 'escape-trunk-airlock',
    scene: 'Architectural vertical perspective looking up into a cylindrical steel submarine aft escape trunk with heavy circular locking lugs, yellow pressure gauges, and a glowing overhead hatch glass peering into deep blue ocean',
    palette: 'dramatic amber decompression light, cold steel shadows, deep cobalt viewport',
  },
  {
    id: 'giant-squid-viewport',
    scene: 'Cinematic interior look through a thick circular reinforced quartz submarine viewport out into swirling bioluminescent cyan deep-sea water where a colossal shadowy tentacle silhouette drifts past the emerald external optics',
    palette: 'luminous bioluminescent cyan, deep trench indigo, warm red-amber cabin rim light',
  },
  {
    id: 'hydrophone-reel-locker',
    scene: 'Close-up editorial still-life inside the aft acoustic listening bay: spinning metallic reel-to-reel hydrophone tape decks, glowing green oscilloscope sonar waterfalls, coiled braided copper patch cords, and heavy analog switches',
    palette: 'warm vacuum-tube amber, phosphor oscilloscope green, dark matte aluminum',
  },
  {
    id: 'battery-compartment-bus',
    scene: 'Industrial sci-fi perspective down the lower submarine diesel-electric battery compartment packed with massive modular power cells, thick braided copper high-current busbars, and backlit analog voltmeters',
    palette: 'industrial burnt-copper, cyan telemetry accents, deep gunmetal shadow',
  },
  {
    id: 'whale-silhouette-trench',
    scene: 'Wide atmospheric underwater shot from 80 meters behind the submarine propeller shroud as a graceful distant pod of humpback whale silhouettes glides through shafts of turquoise abyssal sonar light',
    palette: 'serene deep oceanic turquoise, moody cobalt abyss, soft silver acoustic shimmer',
  },
  {
    id: 'workbench-subsea-splicer',
    scene: 'Overhead editorial still-life on a bolted submarine electronics workbench: armored subsea fiber-optic splice tray, precision titanium calipers, waterproof orange crimping tool, and glowing green optical continuity meter',
    palette: 'warm brass bench lamp, crisp emerald fiber glow, industrial slate steel',
  },
  {
    id: 'azores-barge-tether',
    scene: 'Atmospheric twilight shot from underwater looking upward at the sunlit churning wave ceiling where a glowing fiber-optic umbilical cable snakes down from a tiny bobbing wooden relay barge silhouette above',
    palette: 'luminous surface cyan shafts, glowing emerald tether line, deep abyssal indigo below',
  },
] as const;

export function pickSubmarineCameraShot(segmentId: string): { id: string; scene: string; palette: string } {
  const seqMatch = /^0*(\d+)-/.exec(String(segmentId || ''));
  if (seqMatch?.[1]) {
    const seqNum = Number.parseInt(seqMatch[1], 10);
    if (Number.isFinite(seqNum)) {
      const step = Math.floor(seqNum / 2) + (seqNum % 2);
      return SUBMARINE_CAMERA_SHOTS[Math.abs(step) % SUBMARINE_CAMERA_SHOTS.length]!;
    }
  }
  let h = 2166136261;
  const s = String(segmentId || 'nd1');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return SUBMARINE_CAMERA_SHOTS[Math.abs(h) % SUBMARINE_CAMERA_SHOTS.length]!;
}

// Camera direction varies independently of the object. Never swap a story's
// subject for a stock scene just because its episode number wraps around.
export const POLAR_SHOTS = [
  'Wide environmental shot, low skylight on wind-scoured snow.',
  'Tight still life, frost catching a shaft of winter sunlight.',
  'Straight overhead, the pool of a tungsten task light.',
  'Oblique side view, late sun skimming worn surfaces.',
  'From the open doorway, shallow focus and a single amber light.',
  'Extreme close-up of weathered materials and fine mechanical detail.',
  'Level shot down the long axis, soft daylight and deep shadows.',
  'Three-quarter view from above, crisp winter morning.',
  'Low viewpoint, a blurred edge of equipment in the foreground.',
  'Medium close-up, bounced light from an overcast sky.',
  'View through a frost-rimmed window at blue hour.',
  'Slightly elevated view, natural midday light, broad depth of field.',
  'Tight profile, hard rim light and quiet dark background.',
  'Eye-level composition, side lighting just before dusk.',
  'Low angle, raking light reveals minute scratches and condensation.',
  'Off-center framing, blue reflected snow light and one practical bulb.',
] as const;
const POLAR_STYLE = 'Unretouched 35mm documentary photograph at a 1978 Antarctic research outpost. Real materials, subtle film grain, natural colors, fine detail. Empty scene, no people, no lettering, no watermarks.';
export function polarPrompt(req:SegmentArtRequest) {
  const episode = /polar-pl-(\d{4})/.exec(req.segmentId);
  let hash = 0;
  for (const ch of req.segmentId) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  const subject = req.topicSummary || (episode?.[1] === '0001' ? 'Red enamel mug at a frosted window' : req.title);
  const scene = HUMAN_LEAK_RE.test(subject) ? 'An unattended shortwave receiver and ice crystals' : subject;
  return 'Photograph of ' + scene.slice(0,240) + '. ' + POLAR_SHOTS[hash % POLAR_SHOTS.length] + ' ' + POLAR_STYLE;
}

export function activeArtStyleSuffix(env: Record<string, string | undefined> = process.env): string {
  if (isStudioFormat(env)) return 'Realistic 35mm editorial photograph, natural light, believable equipment, fine material detail, shallow depth of field. No text, logos, people, illustration or graphics.';
  if (getActiveSeasonNumber(env) === 4) return POLAR_STYLE;
  if (isSubmarineArtThemeActive(env)) return SUBMARINE_OVERTONE_SUFFIX;
  if (isSpaceStationArtThemeActive(env)) return SPACE_STATION_OVERTONE_SUFFIX;
  return isCruiseArtThemeActive(env) ? CRUISE_OVERTONE_SUFFIX : BASE_ART_STYLE_SUFFIX;
}
const NEGATIVE_PROMPT =
  'person, people, human, astronaut, man, woman, child, toddler, face, portrait, head, eyes, beard, hoodie, dj, streamer, crowd, silhouette of person, hands, corkboard, bulletin board, office wall, sandbox, playground, cruise ship, ocean liner, yacht, boat, wooden floor, teak deck, harbor, text, letters, words, watermark, signature, blurry, distorted, ugly, lowres, messy UI';

const HUMAN_LEAK_RE =
  /\b(?:man|men|woman|women|person|people|human|humans|astronaut|astronauts|cosmonaut|child|children|toddler|baby|face|faces|portrait|portraits|guy|girl|boy|developer|engineer|programmer|hacker|host|hosts|dj|streamer|passerby|crowd|pedestrian|hoodie|bearded|smiling|staring|sitting at|hand|hands)\b/i;

const NON_SPACE_LEAK_RE =
  /\b(?:corkboard|bulletin board|red string|conspiracy board|sandbox|playground|office wall|suburban|cruise ship|ocean liner|teak deck|lido deck|yacht|sailboat|harbor|marina|wooden deck|porch)\b/i;

async function runCmd(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const p = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, stderr };
}

async function runCmdBytes(args: string[]): Promise<{ code: number; stdout: Uint8Array; stderr: string }> {
  const p = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const [stdoutBuf, stderr, code] = await Promise.all([
    new Response(p.stdout).arrayBuffer(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout: new Uint8Array(stdoutBuf), stderr };
}

export interface MossStatusSnapshot {
  busy?: boolean;
  source?: string | null;
  stage?: string;
  step?: number;
  total_steps?: number;
  elapsed_s?: number;
  eta_s?: number | null;
  queue_depth?: number;
  radio_waiting?: number;
  radio_priority?: boolean;
}

/**
 * Decide whether NIX/FM should yield local MOSS artwork in 0ms rather than stalling the
 * broadcast producer behind a long interactive Studio render (Crisp HD / HD+ / Ultra 2M).
 *
 * When MOSS is idle OR an active Studio render is finishing within <=45s, NIX/FM enters
 * CT 300's Priority-0 express lane (jumping ahead of every other queued Studio user!).
 */
export function shouldYieldMossToStudio(status: MossStatusSnapshot | null | undefined): {
  yield: boolean;
  reason: string;
} {
  if (!status || !status.busy) {
    return { yield: false, reason: 'idle' };
  }
  if (status.source === 'gradio') {
    return { yield: false, reason: 'radio-active' };
  }
  const stage = String(status.stage || '').toLowerCase();
  if (stage === 'decode' || stage === 'saving' || stage === 'complete') {
    return { yield: false, reason: 'studio-finishing-now' };
  }
  if (typeof status.eta_s === 'number' && Number.isFinite(status.eta_s) && status.eta_s <= 45) {
    return { yield: false, reason: 'short-eta-express-lane' };
  }
  const totalSteps = Number(status.total_steps || 0);
  const elapsed = Number(status.elapsed_s || 0);
  if (totalSteps > 0 && totalSteps <= 20 && elapsed >= 25) {
    return { yield: false, reason: 'draft-nearly-done' };
  }
  return { yield: true, reason: 'studio-long-render' };
}

async function fetchMossStatus(): Promise<MossStatusSnapshot | null> {
  try {
    const res = await fetch(`${MOSS_URL}/image/api/status`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    return (await res.json()) as MossStatusSnapshot;
  } catch {
    return null;
  }
}

export interface ArtHealthReport {
  ok: boolean;
  reason: string | null;
  std: number;
  rowDiff: number;
  colDiff: number;
  stripeRatio: number;
}

/**
 * Pure pixel-level corruption detector for local ROCm/GPU diffusion renders.
 * Catches repeating vertical/horizontal stripe collapses (ROCm VAE/attention glitches
 * where colDiff >> rowDiff, e.g. C/R = 6..70 vs 0.4..1.5 on clean art) and solid/blank frames.
 */
export function analyzeArtPixelsRgb24(rgb: Uint8Array, w: number, h: number): ArtHealthReport {
  const expected = w * h * 3;
  if (w < 8 || h < 8 || rgb.length < expected) {
    return { ok: false, reason: 'truncated or unreadable image buffer', std: 0, rowDiff: 0, colDiff: 0, stripeRatio: 0 };
  }
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < expected; i++) {
    const v = rgb[i]!;
    sum += v;
    sq += v * v;
  }
  const mean = sum / expected;
  const std = Math.sqrt(Math.max(0, sq / expected - mean * mean));

  let colSum = 0;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w * 3;
    for (let x = 0; x < w - 1; x++) {
      const a = rowOff + x * 3;
      colSum +=
        Math.abs(rgb[a]! - rgb[a + 3]!) +
        Math.abs(rgb[a + 1]! - rgb[a + 4]!) +
        Math.abs(rgb[a + 2]! - rgb[a + 5]!);
    }
  }
  let rowSum = 0;
  for (let y = 0; y < h - 1; y++) {
    const r1 = y * w * 3;
    const r2 = (y + 1) * w * 3;
    for (let i = 0; i < w * 3; i++) {
      rowSum += Math.abs(rgb[r1 + i]! - rgb[r2 + i]!);
    }
  }
  const colDiff = colSum / (h * (w - 1) * 3);
  const rowDiff = rowSum / ((h - 1) * w * 3);
  const vRatio = colDiff / Math.max(rowDiff, 0.05);
  const hRatio = rowDiff / Math.max(colDiff, 0.05);
  const stripeRatio = Number(Math.max(vRatio, hRatio).toFixed(2));
  const out = {
    std: Number(std.toFixed(1)),
    rowDiff: Number(rowDiff.toFixed(2)),
    colDiff: Number(colDiff.toFixed(2)),
    stripeRatio,
  };

  if (std < 8) {
    return { ok: false, reason: `blank/flat render (std=${out.std})`, ...out };
  }
  if (vRatio >= 4.2 && colDiff >= 6) {
    return { ok: false, reason: `vertical stripe GPU corruption (C/R=${vRatio.toFixed(2)}, colDiff=${out.colDiff})`, ...out };
  }
  if (hRatio >= 5.5 && rowDiff >= 6) {
    return { ok: false, reason: `horizontal stripe GPU corruption (R/C=${hRatio.toFixed(2)}, rowDiff=${out.rowDiff})`, ...out };
  }
  return { ok: true, reason: null, ...out };
}

export async function validateRenderedArtFile(imagePath: string): Promise<ArtHealthReport> {
  const w = 64;
  const h = 36;
  const { code, stdout } = await runCmdBytes([
    'ffmpeg', '-v', 'error', '-i', imagePath,
    '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]);
  if (code !== 0 || stdout.length < w * h * 3) {
    return { ok: false, reason: 'ffmpeg could not decode rendered artwork', std: 0, rowDiff: 0, colDiff: 0, stripeRatio: 0 };
  }
  return analyzeArtPixelsRgb24(stdout, w, h);
}

function trimWordBoundary(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen);
  const lastSp = cut.lastIndexOf(' ');
  return (lastSp >= Math.floor(maxLen * 0.55) ? cut.slice(0, lastSp) : cut).replace(/[,:;\-\s]+$/, '').trim();
}

function extractStampLabel(req: SegmentArtRequest): string {
  if (req.landmarkName) {
    return trimWordBoundary(req.landmarkName.replace(/^the\s+/i, ''), 38).toUpperCase();
  }
  const src = String(req.sourceUrl || '');
  const xM = src.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,25})(?:\/|$)/i);
  if (xM?.[1] && xM[1].toLowerCase() !== 'nixfred') {
    return `@${xM[1]}`;
  }
  const ghM = src.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  if (ghM?.[1]) {
    return ghM[1].slice(0, 38);
  }
  const handleM = `${req.title} ${req.subtitle || ''}`.match(/@([A-Za-z0-9_]{2,25})\b/);
  if (handleM?.[1] && handleM[1].toLowerCase() !== 'nixfred') {
    return `@${handleM[1]}`;
  }
  // Clean short topic badge from title (word-boundary trimmed so words never chop in half)
  const cleanTitle = req.title
    .replace(/^(Special Guest Larry|Larry Special|Omarchy News|Tech News|Who Shipped Today|Larry on the Streets of ATL)\s*:\s*/i, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+:\s+/g, ': ')
    .trim();
  return trimWordBoundary(cleanTitle, 38) || 'NIX/FM LIVE';
}

export function buildDeterministicPrompt(
  req: SegmentArtRequest,
  env: Record<string, string | undefined> = process.env,
): string {
  const t = `${req.title} ${req.subtitle || ''} ${req.topicSummary || ''}`.toLowerCase();
  const styleSuffix = activeArtStyleSuffix(env);
  if (isStudioFormat(env)) {
    const shots = [
      'at a community Linux install table with a borrowed ThinkPad',
      'beside a sunlit Atlanta studio window, side view across a split keyboard',
      'in a repair shop, overhead view of a laptop with a lifted backplate',
      'at an evening open source meetup, wide view with rows of workstations',
      'on a worn wooden desk in a converted brick loft, low angle',
      'in a small server room near the open rack, shot through patch cables',
      'on a test bench in a campus lab, macro detail of the hardware',
    ];
    const sequence = Number.parseInt(req.segmentId, 10) || req.title.length;
    const subject = /kernel|driver|firmware|gpu|chip/.test(t) ? 'Linux development board with exposed connectors'
      : /audio|music|sound/.test(t) ? 'studio headphones and an audio interface'
      : /network|server|cloud/.test(t) ? 'compact home server and Ethernet switch'
      : 'Linux laptop showing a softly blurred tiled desktop';
    return subject + ' ' + shots[sequence % shots.length] + '. ' + styleSuffix;
  }

  if (req.kind === 'polar' || getActiveSeasonNumber(env) === 4) return polarPrompt(req);
  if (req.kind === 'sub' || isSubmarineArtThemeActive(env)) {
    const shot = pickSubmarineCameraShot(req.segmentId || req.title);
    const topicCue =
      req.title
        .replace(/^With Fred Nix:\s*/i, '')
        .replace(/^(?:Omarchy News|Tech News|Hacker News)\s*(?:\([^)]+\))?\s*:\s*/i, '')
        .replace(/#\d+/g, '')
        .trim()
        .slice(0, 90);
    return `${shot.scene}, subtle visual hardware nod to ${topicCue || 'deep-sea bare-metal Linux engineering'}, color palette: ${shot.palette}, ${styleSuffix}`;
  }

  if (req.kind === 'station' || isSpaceStationArtThemeActive(env)) {
    const shot = pickOrbitalCameraShot(req.segmentId || req.title);
    const topicCue =
      req.title
        .replace(/^With Fred Nix:\s*/i, '')
        .replace(/^(?:Omarchy News|Tech News|Hacker News)\s*(?:\([^)]+\))?\s*:\s*/i, '')
        .replace(/#\d+/g, '')
        .trim()
        .slice(0, 90);
    return `${shot.scene}, subtle visual hardware nod to ${topicCue || 'local AI orbital engineering'}, color palette: ${shot.palette}, ${styleSuffix}`;
  }

  if (req.kind === 'cruise') {
    const place = req.landmarkName || 'exotic ocean harbor';
    const rawScene = req.topicSummary && !HUMAN_LEAK_RE.test(req.topicSummary)
      ? req.topicSummary.replace(/\s+/g, ' ').trim().slice(0, 240)
      : `luxury cruise ship broadcast console and glowing Linux laptop overlooking ${place} harbor twilight waters`;
    return `Wide cinematic 16:9 nautical broadcast editorial scene at ${place}: ${rawScene}, ${styleSuffix}`;
  }
  if (req.kind === 'street' || req.landmarkName) {
    const place = req.landmarkName || 'downtown Atlanta street';
    return `Wide cinematic architectural twilight view of ${place} in Atlanta Georgia, a matte-black broadcast field microphone resting on a stone ledge in the foreground, glowing warm streetlamps and subtle emerald-mint skyline reflections across glass and brick, empty quiet scene with zero people, ${styleSuffix}`;
  }
  if (req.kind === 'takeover' || /\b(?:coup|takeover)\b/i.test(t)) {
    return `Dramatic glass-walled futuristic radio control booth with an illuminated analog-digital broadcast mixing console, glowing amber and neon-mint toggle switches, twin studio VU meters, and floating holographic frequency curves overlooking twilight Atlanta, ${styleSuffix}`;
  }
  if (req.kind === 'deepdive' || /\b(?:inside nix\/fm|minisforum|proxmox)\b/i.test(t)) {
    return `Cutaway architectural view of a sleek compact matte-black local AI mini-supercomputer glowing with emerald-mint cooling light beside an analog-digital radio mixing console overlooking the Atlanta twilight skyline, ${styleSuffix}`;
  }
  // When a special segment provides an explicit descriptive topicSummary, honor it directly
  // instead of falling into a narrow generic keyword bucket!
  if (req.topicSummary && req.topicSummary.trim().length >= 45 && !HUMAN_LEAK_RE.test(req.topicSummary)) {
    const scene = req.topicSummary.replace(/\s+/g, ' ').trim().slice(0, 220);
    return `Wide cinematic 16:9 editorial scene: ${scene}, ${styleSuffix}`;
  }
  if (/\b(?:audio|pulse|sound|waveform|music|dsp|radio|lamplight|lamp|lightshow|rgb|latency|ping|network)\b/i.test(t)) {
    return `Macro editorial still life on a sleek dark desk: a sculpted warm-glowing ambient brass desk lamp casting golden light beside a precision glowing emerald-mint audio oscilloscope waveform display and luminous fiber-optic latency light trails arching across dark glass, ${styleSuffix}`;
  }
  if (/\b(?:iphone|smartphone|ios app|mobile phone)\b/i.test(t)) {
    return `Sleek futuristic smartphone resting on a glowing dark obsidian desk, thin luminous mint light streams linking the device to a compact local AI desktop supercomputer in front of a twilight city window, ${styleSuffix}`;
  }
  if (/\b(?:storage|nas|zfs|btrfs|raid|datacenter|data center|server|vm|container|docker|podman|cluster)\b/i.test(t)) {
    return `Sleek matte-black personal home server rack and glowing modular drive bays on a dark architectural desk, translucent cyan and amber holographic virtual machine cubes floating softly above illuminated fiber patch cables, ${styleSuffix}`;
  }
  if (/\b(?:omarchy|linux|hyprland|distro|arch|kernel|terminal|herdr|dotfiles|github)\b/i.test(t)) {
    return `Minimalist dark-glass ultrawide tiling desktop workstation overlooking a glowing twilight skyline, crisp geometric emerald-mint window grids illuminating a custom mechanical keyboard and compact local GPU workstation on warm dark walnut, ${styleSuffix}`;
  }
  if (/\b(?:security|firewall|tailscale|zero-trust|encryption|privacy|vpn|mesh)\b/i.test(t)) {
    return `Crystalline glowing emerald-mint geometric network shield enclosing a sleek compact home server tower inside a calm modern glass studio, warm amber status LEDs and luminous mesh nodes, ${styleSuffix}`;
  }
  if (/\b(?:gpu|nvidia|dgx|radeon|ollama|benchmark|local ai|neural|silicon|chip|arm64|cpu)\b/i.test(t)) {
    return `Macro architectural hero shot of an exposed precision silicon die and sleek compact desktop AI supercomputer with luminous emerald-mint and warm amber optical heat-pipes resting on dark brushed aluminum, ${styleSuffix}`;
  }
  if (/\b(?:monolith|liam|thomas|daisy|peer ai|children|agent|swarm)\b/i.test(t)) {
    return `Four distinct glowing crystalline desktop computing nodes arranged in a clean geometric arc inside a twilight glass observatory, linked by subtle emerald-mint light beams converging over a central holographic command console, ${styleSuffix}`;
  }
  return `Bespoke editorial hardware and conceptual still-life visual representing ${req.title.slice(0, 100)}, sleek glowing physical devices, optical light geometry, and atmospheric dark studio lighting, ${styleSuffix}`;
}

async function buildPromptWithOllama(
  req: SegmentArtRequest,
  ollamaChat?: (system: string, user: string, maxTokens?: number) => Promise<string>,
): Promise<string> {
  const spaceMode = req.kind === 'station' || isSpaceStationArtThemeActive();
  const styleSuffix = activeArtStyleSuffix();
  if (!ollamaChat || isStudioFormat() || req.kind === 'polar' || getActiveSeasonNumber() === 4) return buildDeterministicPrompt(req);
  try {
    const shot = spaceMode ? pickOrbitalCameraShot(req.segmentId || req.title) : null;
    const sys = spaceMode
      ? [
          'You are the sci-fi editorial art director for NIX/FM Season 2: STATION NIX-1, a scrappy 1998 future-ghetto space station orbiting 254 miles above Earth.',
          'Write ONE vivid visual image-generation prompt (40 to 65 words max) using the ASSIGNED CAMERA SHOT & LOCATION below so every single episode looks visually distinct and fresh!',
          'DO NOT default to a generic centered cupola window looking at Earth unless the assigned shot explicitly asks for cupola-console-asymmetric. Follow the assigned shot camera angle, environment, and color palette closely while weaving in 1 or 2 subtle sci-fi hardware props inspired by the segment title.',
          'NEVER depict literal Earthbound offices, corkboards, sandboxes, streets, cruise ships, wooden decks, or ordinary rooms.',
          'STRICT RULE: NEVER include any people, human beings, astronauts, faces, portraits, hands, or silhouettes.',
          'Do NOT include text, letters, logos, or UI labels.',
          'Output ONLY the raw prompt sentence with no quotes or preamble.',
        ].join('\n')
      : [
          'You are an editorial art director for NIX/FM 2.0 (a modern local-AI technology radio station).',
          'Write ONE single visual image-generation prompt (35 to 60 words max) that visually illustrates the EXACT topic of this segment.',
          'STRICT RULE: NEVER include any people, human beings, faces, portraits, developers, engineers, DJs, hosts, hoodies, or silhouettes of people.',
          'Focus 100% on concrete physical objects, hardware, architecture, light metaphors, landscapes, or studio environments that directly represent the segment topic.',
          'Do NOT include text, letters, logos, or UI labels.',
          'Output ONLY the raw prompt sentence with no quotes or preamble.',
        ].join('\n');
    const user = [
      shot ? `ASSIGNED CAMERA SHOT (${shot.id}): ${shot.scene}` : '',
      shot ? `COLOR PALETTE: ${shot.palette}` : '',
      `Segment Title: ${req.title}`,
      req.subtitle ? `Subtitle: ${req.subtitle}` : '',
      !spaceMode && req.landmarkName ? `Atlanta Landmark: ${req.landmarkName}` : '',
      !spaceMode && req.topicSummary ? `Context: ${req.topicSummary.slice(0, 260)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const raw = (await ollamaChat(sys, user, 150)).replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s+/g, ' ').trim();
    const spaceAnchored =
      !spaceMode ||
      /\b(?:space|orbit|orbital|station|cupola|earth|starfield|zero-g|centrifuge|docking|airlock|solar|bulkhead|hull|cosmos|truss|hydroponics|antenna|patchbay|workbench|radiator|vault|nadir)\b/i.test(raw);
    if (
      raw.length >= 25 &&
      raw.length <= 460 &&
      !HUMAN_LEAK_RE.test(raw) &&
      (!spaceMode || (!NON_SPACE_LEAK_RE.test(raw) && spaceAnchored))
    ) {
      return `${raw}, ${styleSuffix}`;
    }
    if (HUMAN_LEAK_RE.test(raw) || (spaceMode && (NON_SPACE_LEAK_RE.test(raw) || !spaceAnchored))) {
      console.log(`[art] rejected non-orbital/human Ollama art prompt for ${req.segmentId}, using space-station fallback`);
    }
  } catch {}
  return buildDeterministicPrompt(req);
}

function escAss(s: string): string {
  return String(s || '')
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

export class SegmentArtEngine {
  readonly artDir: string;
  private readonly tmpDir: string;
  private readonly telemetryPath: string;
  private readonly bookmarksPath: string;
  private lastStats: { renderSec: number; model: string; updatedAt: string; segmentId: string; title: string } | null = null;

  constructor(stateDir: string, private readonly canRender?: () => Promise<boolean>) {
    this.artDir = join(stateDir, 'art');
    this.tmpDir = join(stateDir, 'tmp');
    this.telemetryPath = join(stateDir, 'art-telemetry.json');
    this.bookmarksPath = join(stateDir, 'bookmarks.json');
  }

  async init(): Promise<void> {
    await mkdir(this.artDir, { recursive: true });
    await mkdir(this.tmpDir, { recursive: true });
    try {
      this.lastStats = JSON.parse(await readFile(this.telemetryPath, 'utf8'));
    } catch {}
  }

  getLastStats() {
    return this.lastStats;
  }

  async getArtPath(segmentId: string): Promise<string | null> {
    if (!/^[a-zA-Z0-9_-]{4,100}$/.test(segmentId)) return null;
    const p = join(this.artDir, `${segmentId}.jpg`);
    const st = await stat(p).catch(() => null);
    return st && st.size > 4096 ? p : null;
  }

  /**
   * Instant zero-GPU lookup for permanent song-tied album covers (e.g. bumper-cover-01.jpg).
   * Returns null if no permanent cover file (>4 KB) is slotted on disk yet.
   */
  async getCachedBumperCover(coverId: string, stampLabel: string): Promise<SegmentArtResult | null> {
    const safeId = coverId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
    if (!safeId) return null;
    const p = join(this.artDir, `${safeId}.jpg`);
    const st = await stat(p).catch(() => null);
    if (!st || st.size <= 4096) return null;
    const ver = Math.floor(st.mtimeMs / 1000);
    return {
      artUrl: `/art/${encodeURIComponent(safeId)}.jpg?v=${ver}`,
      artPath: p,
      artPrompt: 'permanent-album-cover',
      stampLabel,
      renderSec: 0,
      model: 'ALBUM COVER',
    };
  }

  async generateSegmentArt(
    req: SegmentArtRequest,
    ollamaChat?: (system: string, user: string, maxTokens?: number) => Promise<string>,
  ): Promise<SegmentArtResult | null> {
    const t0 = Date.now();
    const safeId = req.segmentId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
    if (!safeId) return null;

    const existing = await this.getArtPath(safeId);
    if (existing) {
      return {
        artUrl: `/art/${encodeURIComponent(safeId)}.jpg`,
        artPath: existing,
        artPrompt: 'cached',
        stampLabel: extractStampLabel(req),
        renderSec: 0,
        model: 'MOSS-Image-SFT',
      };
    }

    const cachedStudio = (): SegmentArtResult => {
      console.log(`[art] using cached studio image for ${safeId} to protect audio`);
      return {
        artUrl: '/v2/studio-hero-default.jpg',
        artPath: join(import.meta.dir, '../public/v2/studio-hero-default.jpg'),
        artPrompt: 'cached', stampLabel: '', renderSec: 0, model: 'Studio cache',
      };
    };
    if (this.canRender && !await this.canRender()) return cachedStudio();

    const workDir = join(this.tmpDir, `art-${safeId}-${Date.now()}`);
    await mkdir(workDir, { recursive: true });
    try {
      const stampLabel = extractStampLabel(req);

      // Source-first artwork: pull real article sharesheet (og:image) or GitHub README hero graphic
      // ONLY outside themed Season 1 Cruise / Season 2 Space Station runs (never override orbital art with literal news stock photos!).
      if (shouldScrapeSourceArt(req)) {
        const srcArt = await fetchSourceGraphic(req.sourceUrl, req.kind, workDir).catch(() => null);
        if (srcArt) {
          const stagedSrcJpg = join(workDir, `${safeId}-src.jpg`);
          const finalJpg = join(this.artDir, `${safeId}.jpg`);
          const aspect = srcArt.width / srcArt.height;
          const ffArgs =
            aspect >= 1.45 && aspect <= 2.15
              ? [
                  'ffmpeg', '-y', '-v', 'error',
                  '-i', srcArt.rawPath,
                  '-vf', 'scale=1024:576:force_original_aspect_ratio=increase:flags=lanczos,crop=1024:576',
                  '-frames:v', '1', '-q:v', '2',
                  stagedSrcJpg,
                ]
              : [
                  'ffmpeg', '-y', '-v', 'error',
                  '-i', srcArt.rawPath,
                  '-filter_complex',
                  'split[bg][fg];[bg]scale=1024:576:force_original_aspect_ratio=increase,crop=1024:576,boxblur=18:2,eq=brightness=-0.22:saturation=0.85[bg2];[fg]scale=1024:576:force_original_aspect_ratio=decrease:flags=lanczos[fg2];[bg2][fg2]overlay=(W-w)/2:(H-h)/2',
                  '-frames:v', '1', '-q:v', '2',
                  stagedSrcJpg,
                ];
          const { code } = await runCmd(ffArgs);
          if (code === 0) {
            await rename(stagedSrcJpg, finalJpg).catch(async () => {
              const bytes = await readFile(stagedSrcJpg);
              await writeFile(finalJpg, bytes);
            });
            const renderSec = Number(((Date.now() - t0) / 1000).toFixed(1));
            await this.pruneOldArt().catch(() => {});
            let srcHost = 'source';
            try {
              srcHost = new URL(srcArt.imageUrl).hostname;
            } catch {}
            console.log(
              `[art] grabbed ${srcArt.sourceModel} for ${safeId} in ${renderSec}s (${srcArt.width}x${srcArt.height} from ${srcHost}, 0s GPU)`,
            );
            return {
              artUrl: `/art/${encodeURIComponent(safeId)}.jpg`,
              artPath: finalJpg,
              artPrompt: srcArt.imageUrl,
              stampLabel,
              renderSec,
              model: srcArt.sourceModel,
            };
          }
        }
      }

      // 5ms preflight check: if an interactive Studio user is mid-flight on a long HD/Ultra render,
      // yield immediately so we never dead-stall the broadcast producer for 150s; if it's idle or
      // wrapping up within <=45s, enter CT 300's Priority-0 express lane ahead of all queued web users!
      const mossStatus = await fetchMossStatus();
      const yieldDecision = shouldYieldMossToStudio(mossStatus);
      if (yieldDecision.yield) {
        const etaTxt = typeof mossStatus?.eta_s === 'number' ? `${Math.round(mossStatus.eta_s)}s` : 'long';
        console.log(
          `[art] MOSS busy with studio render (stage=${mossStatus?.stage || 'active'}, step=${mossStatus?.step || 0}/${mossStatus?.total_steps || 0}, eta=${etaTxt}, q=${mossStatus?.queue_depth || 0}) — yielding in 0s so broadcast never stalls`,
        );
        return null;
      }
      if (mossStatus?.busy && mossStatus.source === 'studio') {
        console.log(
          `[art] MOSS studio render finishing (${yieldDecision.reason}, eta=${mossStatus.eta_s ?? '?'}s, q=${mossStatus.queue_depth || 0}) — entering NIX/FM Priority-0 express lane ahead of web queue`,
        );
      }

      if (this.canRender && !await this.canRender()) return cachedStudio();
      const prompt = await buildPromptWithOllama(req, ollamaChat);
      const rawPng = join(workDir, 'raw.png');
      let lastRejectReason = '';

      for (let attempt = 1; attempt <= 2; attempt++) {
        if (this.canRender && !await this.canRender()) return cachedStudio();
        const seed = Math.floor(Math.random() * 2_000_000_000) + 1;
        // On retry after a corrupted frame, vary negative prompt slightly to bypass any stale embed cache entry
        const negative = isStudioFormat() || req.kind === 'polar' || getActiveSeasonNumber() === 4
          ? `${NEGATIVE_PROMPT}, cartoon, illustration, animation, drawing, flat vector, painting, 3d render, video game, neon, waveform, logo, typography`
          : NEGATIVE_PROMPT;
        const negPrompt = attempt === 1 ? negative : `${negative}, vertical stripes, color bars, glitch bars`;
        const payload = {
          data: [
            MOSS_MODEL,
            prompt,
            negPrompt,
            368, // height (16:9)
            640, // width (16:9)
            8, // steps (~22-42s warm on Radeon 8060S hybrid GTT)
            3.0, // CFG
            5.0, // shift
            seed,
            1, // batch images
            '22', // skip layers
            '', // SLG layers
            0.0, // SLG scale
            0.0, // SLG start
            1.0, // SLG end
            'hybrid', // keeps DiT in GPU GTT, streams text encoder from disk (~1.2GB CT RAM, zero OOM!)
            false,
          ],
        };

        const submitRes = await fetch(`${MOSS_URL}/gradio_api/call/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });
        if (!submitRes.ok) {
          throw new Error(`MOSS-Image submit HTTP ${submitRes.status}`);
        }
        const submitData = (await submitRes.json()) as { event_id?: string };
        const eventId = submitData.event_id;
        if (!eventId) throw new Error('MOSS-Image returned no event_id');

        // Wait for Gradio SSE stream completion (cold load ~83s, warm render ~22-42s)
        const sseRes = await fetch(`${MOSS_URL}/gradio_api/call/generate/${encodeURIComponent(eventId)}`, {
          signal: AbortSignal.timeout(150_000),
        });
        if (!sseRes.ok) {
          throw new Error(`MOSS-Image stream HTTP ${sseRes.status}`);
        }
        const sseBody = await sseRes.text();
        if (sseBody.includes('event: error')) {
          throw new Error(`MOSS-Image generation error: ${sseBody.slice(-240)}`);
        }
        const lines = sseBody.split(/\r?\n/);
        let imagePath = '';
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]?.trim() === 'event: complete') {
            const dataLine = lines[i + 1] || '';
            const m = dataLine.match(/^data:\s*(.+)$/);
            if (m?.[1]) {
              const parsed = JSON.parse(m[1]);
              const p = parsed?.[0]?.[0]?.image?.path;
              if (typeof p === 'string' && p.length > 0) {
                imagePath = p;
                break;
              }
            }
          }
        }
        if (!imagePath || imagePath.includes('..') || /^https?:\/\//i.test(imagePath)) {
          throw new Error('MOSS-Image completed without returning a safe image path');
        }

        const imgRes = await fetch(`${MOSS_URL}/gradio_api/file=${encodeURI(imagePath)}`, {
          signal: AbortSignal.timeout(15_000),
        });
        if (!imgRes.ok) throw new Error(`MOSS-Image file fetch HTTP ${imgRes.status}`);
        await writeFile(rawPng, new Uint8Array(await imgRes.arrayBuffer()));

        const health = await validateRenderedArtFile(rawPng);
        if (health.ok) {
          lastRejectReason = '';
          break;
        }
        lastRejectReason = health.reason || 'corrupted GPU image';
        console.warn(`[art] REJECTED corrupted MOSS-Image render for ${safeId} (attempt ${attempt}/2): ${lastRejectReason}`);
      }

      if (lastRejectReason) {
        throw new Error(`MOSS-Image returned corrupted artwork after retry (${lastRejectReason})`);
      }

      const stagedJpg = join(workDir, `${safeId}.jpg`);
      const finalJpg = join(this.artDir, `${safeId}.jpg`);

      // Keep the studio and social crops separate, both from the original render.
      const crop = req.format === 'social' ? '1200:630' : '1024:576';
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y', '-v', 'error',
        '-i', rawPng,
        '-vf', `scale=${crop}:force_original_aspect_ratio=increase:flags=lanczos,crop=${crop}`,
        '-frames:v', '1',
        '-q:v', '2',
        stagedJpg,
      ]);
      if (code !== 0) throw new Error(`Art upscale failed: ${stderr.slice(-180)}`);

      await rename(stagedJpg, finalJpg).catch(async () => {
        const bytes = await readFile(stagedJpg);
        await writeFile(finalJpg, bytes);
      });

      const renderSec = Number(((Date.now() - t0) / 1000).toFixed(1));
      this.lastStats = {
        renderSec,
        model: 'MOSS-Image-SFT (ROCm)',
        updatedAt: new Date().toISOString(),
        segmentId: safeId,
        title: req.title,
      };
      const tmpTelemetry = `${this.telemetryPath}.${process.pid}.tmp`;
      await writeFile(tmpTelemetry, JSON.stringify(this.lastStats, null, 2))
        .then(() => rename(tmpTelemetry, this.telemetryPath))
        .catch(() => rm(tmpTelemetry, { force: true }).catch(() => {}));
      await this.pruneOldArt().catch(() => {});

      console.log(`[art] painted local MOSS-Image artwork for ${safeId} in ${renderSec}s ("${stampLabel}")`);
      return {
        artUrl: `/art/${encodeURIComponent(safeId)}.jpg`,
        artPath: finalJpg,
        artPrompt: prompt,
        stampLabel,
        renderSec,
        model: 'MOSS-Image-SFT',
      };
    } catch (err) {
      console.warn(`[art] local artwork skipped cleanly (${(err as Error).message})`);
      return null;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async pruneOldArt(): Promise<void> {
    const files = (await readdir(this.artDir)).filter((f) => f.endsWith('.jpg'));
    if (files.length <= 200) return;
    let pinned = new Set<string>();
    try {
      const bms = JSON.parse(await readFile(this.bookmarksPath, 'utf8'));
      if (Array.isArray(bms)) {
        pinned = new Set(bms.map((b: any) => String(b.segmentId || '')).filter(Boolean));
      }
    } catch {}
    const removable = files
      .map((f) => f.replace(/\.jpg$/, ''))
      .filter((id) => !pinned.has(id) && !isPermanentArtId(id));
    if (removable.length <= 200) return;
    const ages = await Promise.all(
      removable.map(async (id) => ({
        id,
        mtime: await stat(join(this.artDir, `${id}.jpg`)).then((s) => s.mtimeMs).catch(() => 0),
      })),
    );
    ages.sort((a, b) => a.mtime - b.mtime);
    for (let i = 0; i < ages.length - 200; i++) {
      await rm(join(this.artDir, `${ages[i]!.id}.jpg`), { force: true }).catch(() => {});
    }
  }
}
