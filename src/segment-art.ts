// NIX/FM 2.0 Local Per-Segment Artwork Engine (MOSS-Image-SFT on hex CT 300)
// Renders bespoke 16:9 editorial cover artwork for EVERY segment directly on hex CT 300
// (http://10.0.0.201:7860, MOSS-Image-SFT hybrid ROCm offload on Radeon 8060S, 640x368, 8 steps, ~42s warm,
// coexisting cleanly in 80GB unified GTT next to Ollama qwen3-coder:30b with zero OOM risk),
// running in parallel during VM 130 CPU TTS synthesis for ZERO added latency to the live broadcast!
// Composites a crisp, spell-checked NixNet broadcast stamp (person / @handle / ATL landmark / topic)
// via libass at top-left so names are always 100% accurate and never collide with the bottom play controls.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fetchSourceGraphic } from './source-art.ts';

export function bumperCoverId(order: number): string {
  const n = Number.isFinite(order) && order >= 1 ? Math.floor(order) : 1;
  return `bumper-cover-${String(n).padStart(2, '0')}`;
}

export function isPermanentArtId(id: string): boolean {
  return id.startsWith('bumper-cover-');
}

export interface SegmentArtRequest {
  segmentId: string;
  title: string;
  subtitle?: string;
  topicSummary?: string;
  sourceUrl?: string;
  landmarkName?: string;
  hosts?: string[];
  kind?: 'talk' | 'street' | 'qa' | 'takeover' | 'deepdive' | 'larry' | 'cruise' | 'station';
}

export interface SegmentArtResult {
  artUrl: string;
  artPath: string;
  artPrompt: string;
  stampLabel: string;
  renderSec: number;
  model: string;
}

const MOSS_URL = (process.env.MOSS_URL || 'http://10.0.0.201:7860').replace(/\/+$/, '');
const MOSS_MODEL = process.env.MOSS_MODEL || '/opt/moss-image/models/MOSS-Image-SFT';
export function isSpaceStationArtThemeActive(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.NIX_STATION_SEASON2 ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}
export function isCruiseArtThemeActive(env: Record<string, string | undefined> = process.env): boolean {
  if (isSpaceStationArtThemeActive(env)) return false;
  const v = String(env.OMARCHY_CRUISE_THEME ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}
export function shouldScrapeSourceArt(
  req: Pick<SegmentArtRequest, 'sourceUrl' | 'kind'>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!req.sourceUrl) return false;
  if (req.kind === 'cruise' || req.kind === 'station') return false;
  if (isSpaceStationArtThemeActive(env)) return false;
  return true;
}
const BASE_ART_STYLE_SUFFIX =
  'optimistic near-future cyberpunk editorial illustration, object and environment focal composition, strictly no people, no human faces, no portraits, clean atmospheric realism, deep obsidian slate shadows, warm broadcast console amber key lighting, electric emerald-mint and cyber-teal rim light, crisp focal silhouette, ultra detailed, no text, no letters, no watermarks, no UI chrome';
const SPACE_STATION_OVERTONE_SUFFIX =
  'cinematic low Earth orbit space station environment aboard weathered future-ghetto Station NIX-1 floating 254 miles above the glowing curved blue horizon and city lights of Earth against a deep pitch-black starfield, riveted orbital hull plating, exposed conduit bundles, heavy glass cupola viewport, glowing emerald-mint and amber orbital broadcast console hardware, zero wooden decks, zero boats, ' +
  BASE_ART_STYLE_SUFFIX;
const CRUISE_OVERTONE_SUFFIX =
  'subtle luxury cyber-nautical cruise ship overtones aboard the SS Omarchy ocean liner, polished teak ship deck railing, illuminated maritime brass porthole accents, glowing neon Lido deck lights shimmering over ocean horizon reflections, ' +
  BASE_ART_STYLE_SUFFIX;
export function activeArtStyleSuffix(env: Record<string, string | undefined> = process.env): string {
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

  if (req.kind === 'station' || isSpaceStationArtThemeActive(env)) {
    const rawScene =
      req.topicSummary &&
      req.topicSummary.trim().length >= 30 &&
      !HUMAN_LEAK_RE.test(req.topicSummary) &&
      !NON_SPACE_LEAK_RE.test(req.topicSummary)
        ? req.topicSummary.replace(/\s+/g, ' ').trim().slice(0, 260)
        : '';
    if (rawScene && /\b(?:orbit|space station|station nix-1|cupola|zero-g|centrifuge|bulkhead|airlock|solar|docking|earth|orbital|starfield)\b/i.test(rawScene)) {
      return `Wide cinematic 16:9 low Earth orbit space station editorial scene: ${rawScene}, ${styleSuffix}`;
    }
    if (/\b(?:centrifuge|music|synth|dj|party|after-hours|vinyl|bass|audio|waveform)\b/i.test(t)) {
      return `Wide cinematic 16:9 interior of a rotating future-ghetto space station centrifuge synth bay in low Earth orbit, glowing emerald-mint analog-digital broadcast deck and floating cassette crates bolted along curved weathered titanium walls beneath a panoramic cupola window overlooking Earth's glowing night-side city lights, ${styleSuffix}`;
    }
    if (/\b(?:docking|hatch|airlock|capsule|visitor|surprise|port b|bulkhead|7b|sealed)\b/i.test(t)) {
      return `Wide cinematic 16:9 exterior and airlock view of a scrappy modular 1998 future-ghetto space station docking ring in low Earth orbit, warm amber docking beacons and emerald-mint laser alignment beams illuminating weathered thermal blankets and umbilical cables with the bright blue arc of Earth 254 miles below, ${styleSuffix}`;
    }
    if (/\b(?:solar|power|battery|eclipse|shadow|dark|thermal|radiator|truss)\b/i.test(t)) {
      return `Wide cinematic 16:9 exterior shot of a sprawling patchwork low Earth orbit space station silhouette crossing into Earth's twilight eclipse terminator, massive golden solar arrays and patched radiator fins glinting with emerald-mint beacon strobes above glowing city grids and thin atmospheric aurora, ${styleSuffix}`;
    }
    if (/\b(?:q&a|question|caller|listener|atlanta|capcom|mission control|radio|signal|dish|antenna)\b/i.test(t)) {
      return `Wide cinematic 16:9 future-ghetto orbital radio communications deck inside Station NIX-1, heavy high-gain parabolic dish visible outside a riveted cupola viewport aimed down at glowing Earth below, warm amber VU meters, exposed coax bundles, and holographic signal telemetry arcs floating above a battered steel console, ${styleSuffix}`;
    }
    return `Wide cinematic 16:9 interior of Station NIX-1 Cupola Broadcast Deck in low Earth orbit, battered modular aluminum control console with glowing emerald-mint spectrum displays, zip-tied fiber patch cables, and suspended broadcast microphones framing the dramatic curved blue horizon of Earth and deep starfield outside panoramic reinforced glass, ${styleSuffix}`;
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
  if (!ollamaChat) return buildDeterministicPrompt(req);
  try {
    const sys = spaceMode
      ? [
          'You are the sci-fi editorial art director for NIX/FM Season 2: STATION NIX-1, a scrappy 1998 future-ghetto space station orbiting 254 miles above Earth.',
          'Write ONE single visual image-generation prompt (35 to 60 words max) set UNMISTAKABLY IN SPACE aboard or outside Station NIX-1 in low Earth orbit.',
          'EVERY image must feature bold space-station visuals: heavy riveted cupola windows framing the glowing curved Earth horizon and starfield, exterior solar wings, docking rings, zero-G broadcast consoles, exposed cable conduits, patched aluminum bulkheads, or orbital antenna arrays.',
          'NEVER depict literal Earthbound scenes, office walls, corkboards, sandboxes, streets, cruise ships, wooden decks, or ordinary rooms. Keep any episode theme as a subtle orbital hardware or lighting cue, NOT a literal real-world scene.',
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
      `Segment Title: ${req.title}`,
      req.subtitle ? `Subtitle: ${req.subtitle}` : '',
      !spaceMode && req.landmarkName ? `Atlanta Landmark: ${req.landmarkName}` : '',
      req.topicSummary ? `Orbital Scene / Context: ${req.topicSummary.slice(0, 260)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const raw = (await ollamaChat(sys, user, 140)).replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s+/g, ' ').trim();
    const spaceAnchored =
      !spaceMode ||
      /\b(?:space|orbit|orbital|station|cupola|earth|starfield|zero-g|centrifuge|docking|airlock|solar array|bulkhead|hull|cosmos)\b/i.test(raw);
    if (
      raw.length >= 25 &&
      raw.length <= 420 &&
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

  constructor(stateDir: string) {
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

      const prompt = await buildPromptWithOllama(req, ollamaChat);
      const rawPng = join(workDir, 'raw.png');
      let lastRejectReason = '';

      for (let attempt = 1; attempt <= 2; attempt++) {
        const seed = Math.floor(Math.random() * 2_000_000_000) + 1;
        // On retry after a corrupted frame, vary negative prompt slightly to bypass any stale embed cache entry
        const negPrompt = attempt === 1 ? NEGATIVE_PROMPT : `${NEGATIVE_PROMPT}, vertical stripes, color bars, glitch bars`;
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

      // Clean full-bleed Lanczos 1024x576 studio artwork — aspect-preserving crop, zero distortion, zero baked-in metadata!
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y', '-v', 'error',
        '-i', rawPng,
        '-vf', 'scale=1024:576:force_original_aspect_ratio=increase:flags=lanczos,crop=1024:576',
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
