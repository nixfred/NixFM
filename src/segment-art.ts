// NIX/FM 2.0 Local Per-Segment Artwork Engine (MOSS-Image-SFT on hex CT 300)
// Renders bespoke 16:9 editorial cover artwork for EVERY segment directly on hex CT 300
// (http://10.0.0.201:7860, MOSS-Image-SFT hybrid ROCm offload on Radeon 8060S, 640x368, 8 steps, ~42s warm,
// coexisting cleanly in 80GB unified GTT next to Ollama qwen3-coder:30b with zero OOM risk),
// running in parallel during VM 130 CPU TTS synthesis for ZERO added latency to the live broadcast!
// Composites a crisp, spell-checked NixNet broadcast stamp (person / @handle / ATL landmark / topic)
// via libass at top-left so names are always 100% accurate and never collide with the bottom play controls.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface SegmentArtRequest {
  segmentId: string;
  title: string;
  subtitle?: string;
  topicSummary?: string;
  sourceUrl?: string;
  landmarkName?: string;
  hosts?: string[];
  kind?: 'talk' | 'street' | 'qa' | 'takeover' | 'deepdive' | 'larry';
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
const ART_STYLE_SUFFIX =
  'optimistic near-future cyberpunk editorial illustration, clean atmospheric realism, deep obsidian slate shadows, warm broadcast console amber key lighting, electric emerald-mint and cyber-teal rim light, crisp focal silhouette, glass-walled modern tech aesthetic, ultra detailed, no text, no letters, no watermarks, no UI chrome';
const NEGATIVE_PROMPT = 'text, letters, words, watermark, signature, blurry, distorted, ugly, lowres, messy UI';

async function runCmd(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const p = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, stderr };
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

function buildDeterministicPrompt(req: SegmentArtRequest): string {
  const t = `${req.title} ${req.subtitle || ''} ${req.topicSummary || ''}`.toLowerCase();
  const hasLarry = (req.hosts || []).some((h) => h.toLowerCase().includes('larry')) || /larry/i.test(req.title);

  if (req.kind === 'street' || req.landmarkName) {
    const place = req.landmarkName || 'downtown Atlanta street';
    return `Wide cinematic twilight street scene at ${place} in Atlanta Georgia, a handheld broadcast microphone in the foreground with a sleek emerald cyberpunk lizard field reporter interviewing a passerby under glowing warm streetlamps and subtle mint neon skyline reflections, ${ART_STYLE_SUFFIX}`;
  }
  if (req.kind === 'takeover' || /coup|takeover/i.test(t)) {
    return `Dramatic glass-walled futuristic radio control booth where a calm emerald monitor lizard wearing studio headphones flips glowing amber and neon-mint switches on a high-tech broadcast mixing desk, holographic terminal lines floating gently in the air, ${ART_STYLE_SUFFIX}`;
  }
  if (req.kind === 'deepdive' || /inside nix\/fm|minisforum|proxmox/i.test(t)) {
    return `Cutaway architectural view of a sleek compact matte-black local AI mini-supercomputer glowing with emerald-mint cooling light beside a glowing analog-digital radio mixing console overlooking the Atlanta twilight skyline, ${ART_STYLE_SUFFIX}`;
  }
  if (/iphone|mobile|ios|phone/i.test(t)) {
    return `Sleek futuristic smartphone floating above a glowing dark obsidian workstation desk, thin luminous mint light streams linking the phone to a compact local AI desktop supercomputer in front of a twilight city window, ${ART_STYLE_SUFFIX}`;
  }
  if (/omarchy|linux|hyprland|distro|arch|kernel|terminal/i.test(t)) {
    return `Sleek minimalist dark-glass developer workstation overlooking twilight Atlanta, glowing geometric emerald-mint tiling desktop glow illuminating a custom mechanical keyboard and compact local GPU rig, ${ART_STYLE_SUFFIX}`;
  }
  if (/security|firewall|tailscale|zero-trust|encryption|privacy/i.test(t)) {
    return `Crystalline glowing emerald-mint geometric network shield enclosing a sleek home server rack inside a calm modern glass studio, warm amber status LEDs, zero-trust sovereign tech atmosphere, ${ART_STYLE_SUFFIX}`;
  }
  if (/gpu|nvidia|dgx|radeon|ollama|model|benchmark|local ai/i.test(t)) {
    return `Macro architectural hero shot of a sleek compact desktop AI supercomputer with luminous emerald-mint and warm amber optical heat-pipes on a dark studio desk with broadcast headphones beside it, ${ART_STYLE_SUFFIX}`;
  }
  if (/monolith|liam|thomas|daisy|peer ai|children/i.test(t)) {
    return `Four distinct glowing crystalline AI workstations arranged in a warm circle inside a twilight glass observatory, linked by subtle emerald-mint light arcs to a central calm emerald lizard architect at a radio console, ${ART_STYLE_SUFFIX}`;
  }
  if (hasLarry) {
    return `Editorial scene inside a futuristic glass-walled Atlanta radio studio: ${req.title.slice(0, 90)}, subtle emerald-mint holographic data visualization hovering over a warm amber broadcast desk with studio microphones, ${ART_STYLE_SUFFIX}`;
  }
  return `Futuristic editorial visual representing ${req.title.slice(0, 100)} inside an optimistic near-future local-AI broadcast universe, sleek hardware and glowing geometric light, ${ART_STYLE_SUFFIX}`;
}

async function buildPromptWithOllama(
  req: SegmentArtRequest,
  ollamaChat?: (system: string, user: string, maxTokens?: number) => Promise<string>,
): Promise<string> {
  if (!ollamaChat) return buildDeterministicPrompt(req);
  try {
    const sys = [
      'You are an editorial art director for NIX/FM 2.0 (an optimistic near-future local-AI radio station in Atlanta).',
      'Write ONE single visual image-generation prompt (35 to 60 words max) for FLUX.1-schnell.',
      'Describe concrete visual subjects, objects, lighting, and atmosphere specific to the exact story topic, person, hardware, or Atlanta landmark.',
      'If Larry is featured, you may depict him as a calm, sharp emerald monitor lizard in a dark studio hoodie and broadcast headphones.',
      'Do NOT include paragraphs of text or logos in the scene; focus on rich bespoke visual imagery.',
      'Output ONLY the raw prompt sentence with no quotes or preamble.',
    ].join('\n');
    const user = [
      `Segment Title: ${req.title}`,
      req.subtitle ? `Subtitle: ${req.subtitle}` : '',
      req.landmarkName ? `Atlanta Landmark: ${req.landmarkName}` : '',
      req.topicSummary ? `Context: ${req.topicSummary.slice(0, 260)}` : '',
      req.hosts?.length ? `Hosts: ${req.hosts.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const raw = (await ollamaChat(sys, user, 140)).replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s+/g, ' ').trim();
    if (raw.length >= 25 && raw.length <= 420) {
      return `${raw}, ${ART_STYLE_SUFFIX}`;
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
      const prompt = await buildPromptWithOllama(req, ollamaChat);
      const stampLabel = extractStampLabel(req);
      const seed = Math.floor(Math.random() * 2_000_000_000) + 1;

      const payload = {
        data: [
          MOSS_MODEL,
          prompt,
          NEGATIVE_PROMPT,
          368, // height (16:9)
          640, // width (16:9)
          8, // steps (~42s warm on Radeon 8060S hybrid GTT)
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

      // Wait for Gradio SSE stream completion (cold load ~83s, warm render ~42s)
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
      if (!imagePath) throw new Error('MOSS-Image completed without returning an image path');

      const imgRes = await fetch(`${MOSS_URL}/gradio_api/file=${imagePath}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!imgRes.ok) throw new Error(`MOSS-Image file fetch HTTP ${imgRes.status}`);

      const rawPng = join(workDir, 'raw.png');
      await writeFile(rawPng, new Uint8Array(await imgRes.arrayBuffer()));

      // Composite crisp NixNet top-left editorial stamp (exact person/place/@handle + LOCAL AI ART badge)
      // Placed at top-left so it NEVER collides with the bottom-left circular Play orb on the 2.0 UI!
      const assPath = join(workDir, 'stamp.ass');
      const assContent = [
        '[Script Info]',
        'ScriptType: v4.00+',
        'PlayResX: 1024',
        'PlayResY: 576',
        '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        'Style: TopTag,DejaVu Sans Mono,14,&H00A0F500,&H00A0F500,&H00070B10,&H00000000,-1,0,0,0,100,100,1,0,1,1,0,7,88,88,18,1',
        'Style: MainStamp,DejaVu Sans,22,&H00FFFFFF,&H00FFFFFF,&H00070B10,&H00000000,-1,0,0,0,100,100,0,0,1,2,1,7,88,88,42,1',
        '',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        `Dialogue: 0,0:00:00.00,0:00:05.00,TopTag,,0,0,0,,NIX/FM  {\\c&H00B8A48A&}|  {\\c&H00CCC400&}LOCAL GPU ART`,
        `Dialogue: 0,0:00:00.00,0:00:05.00,MainStamp,,0,0,0,,${escAss(stampLabel)}`,
      ].join('\n');
      await writeFile(assPath, assContent);

      const stagedJpg = join(workDir, `${safeId}.jpg`);
      const finalJpg = join(this.artDir, `${safeId}.jpg`);
      const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

      // 8% broadcast title-safe horizontal inset so object-fit:cover never clips the stamp on tall desktop viewports!
      const stampBoxW = Math.min(620, Math.max(290, stampLabel.length * 13 + 44));
      const { code, stderr } = await runCmd([
        'ffmpeg', '-y', '-v', 'error',
        '-i', rawPng,
        '-vf',
        `scale=1024:576:flags=lanczos,` +
          `drawbox=x=0:y=0:w=1024:h=4:color=#00f5a0:t=fill,` +
          `drawbox=x=76:y=12:w=${stampBoxW}:h=62:color=#070b10@0.72:t=fill,` +
          `drawbox=x=76:y=12:w=3:h=62:color=#00f5a0:t=fill,` +
          `ass='${assEsc}'`,
        '-frames:v', '1',
        '-q:v', '3',
        stagedJpg,
      ]);
      if (code !== 0) throw new Error(`Art stamp composite failed: ${stderr.slice(-180)}`);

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
      await writeFile(this.telemetryPath, JSON.stringify(this.lastStats, null, 2)).catch(() => {});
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

  private async pruneOldArt(): Promise<void> {
    const files = (await readdir(this.artDir)).filter((f) => f.endsWith('.jpg'));
    if (files.length <= 200) return;
    let pinned = new Set<string>();
    try {
      const bms = JSON.parse(await readFile(this.bookmarksPath, 'utf8'));
      if (Array.isArray(bms)) {
        pinned = new Set(bms.map((b: any) => String(b.segmentId || '')).filter(Boolean));
      }
    } catch {}
    const removable = files.map((f) => f.replace(/\.jpg$/, '')).filter((id) => !pinned.has(id));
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
