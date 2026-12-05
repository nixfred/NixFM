// NIX/FM Two-Stage "Writers' Room" Logic & Story-Arc Engine
//
// Why this exists (2026-12-05):
// Asking a local LLM to invent a coherent argument, hold distinct host voices, weave verified
// facts, avoid clichés, place SFX cues, and land a real punchline in ONE single forward pass
// causes logical drift, non-sequiturs, and repetitive crutches by turn 6.
//
// Stage 1 (this module): fast, low-temperature (0.32) JSON Beat Sheet (~250-380 tokens, ~4-8s)
// that locks down ONE concrete thesis, 4-5 sequential logical beats with receipts, a real payoff,
// and an explicit logic guard BEFORE dialogue writing starts.
// Stage 2 (caller): hosts perform that locked beat sheet in full character at creative temperature.
//
// Fail-open by design: if hex is busy or JSON is malformed, returns null so callers fall back
// cleanly without ever risking dead air.

export type WritersRoomFormat = 'talk' | 'news' | 'debate' | 'mirror' | 'street-atl' | 'deepdive';

export interface BeatStep {
  step: number;
  speakerLead: string;
  focus: string;
  receipt: string;
}

export interface SegmentBeatSheet {
  thesis: string;
  openingHook: string;
  beats: BeatStep[];
  payoff: string;
  logicGuard: string;
}

export type WritersRoomLlmFn = (
  system: string,
  user: string,
  maxTokens?: number,
  opts?: { temperature?: number; stageLabel?: string },
) => Promise<string>;

export interface PlanBeatSheetInput {
  format: WritersRoomFormat;
  title: string;
  hosts: string[];
  angle: string;
  facts: string[];
  avoid?: string[];
  beatCount?: number;
  ollamaChat: WritersRoomLlmFn;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const cleaned = raw.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(cleaned.slice(start, i + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

function cleanField(v: unknown, maxLen: number): string {
  return String(v ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function parseBeatSheetJson(raw: string, fallbackHosts: string[] = []): SegmentBeatSheet | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;

  const thesis = cleanField(obj.thesis, 220);
  const openingHook = cleanField(obj.openingHook ?? obj.opening_hook, 220);
  const payoff = cleanField(obj.payoff, 220);
  const logicGuard = cleanField(obj.logicGuard ?? obj.logic_guard, 220);
  const rawBeats = Array.isArray(obj.beats) ? obj.beats : [];

  const beats: BeatStep[] = [];
  for (let i = 0; i < rawBeats.length && beats.length < 6; i++) {
    const item = rawBeats[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const focus = cleanField(rec.focus ?? rec.move ?? rec.point, 200);
    if (focus.length < 8) continue;
    const speakerLead =
      cleanField(rec.speakerLead ?? rec.speaker_lead ?? rec.speaker, 40) ||
      fallbackHosts[beats.length % Math.max(1, fallbackHosts.length)] ||
      'Host';
    const receipt = cleanField(rec.receipt ?? rec.evidence ?? rec.detail, 180);
    beats.push({
      step: beats.length + 1,
      speakerLead,
      focus,
      receipt,
    });
  }

  if (thesis.length < 12 || beats.length < 3 || payoff.length < 10) {
    return null;
  }

  return {
    thesis,
    openingHook: openingHook || beats[0]!.focus,
    beats,
    payoff,
    logicGuard: logicGuard || 'Every reply must answer the exact point made in the immediately preceding turn.',
  };
}

export async function planSegmentBeatSheet(input: PlanBeatSheetInput): Promise<SegmentBeatSheet | null> {
  const hosts = input.hosts.filter(Boolean);
  const desiredBeats = Math.max(3, Math.min(6, input.beatCount || 4));
  const factsTrimmed = input.facts
    .map((f) => cleanField(f, 240))
    .filter(Boolean)
    .slice(0, 10);
  const avoidTrimmed = (input.avoid || [])
    .map((a) => cleanField(a, 140))
    .filter(Boolean)
    .slice(0, 6);

  const system = `You are NIX/FM's Head Showrunner in the Writers' Room.
Your job is Stage 1 ONLY: build a rock-solid, logically airtight ${desiredBeats}-beat story outline in strict JSON before the hosts step up to the mic.

THINK LIKE A GREAT RADIO PRODUCER:
- ONE clear central thesis so the segment never wanders or contradicts itself.
- Every beat MUST logically follow from the previous beat (cause -> reaction -> escalation -> payoff), with ZERO non-sequiturs and ZERO unexplained name drops.
- Ground EVERY beat strictly in the verified facts below (never invent benchmarks, years of history, fake tools, or fake listener quotes).
- Give the segment an actual, earned closing payoff or twist (not a generic "well, technology is cool" fade-out).
- Write concise, punchy logic notes (under 18 words per field) -- NOT verbatim dialogue scripts.

OUTPUT STRICT VALID JSON ONLY (no markdown, no prose before or after):
{
  "thesis": "One sharp sentence stating the segment's central point or tension",
  "openingHook": "Concrete first-beat hook that drops straight into the topic with zero canned intro",
  "beats": [
    {"step": 1, "speakerLead": "HostName", "focus": "What logical move happens in beat 1", "receipt": "Exact verified fact or detail used here"},
    {"step": 2, "speakerLead": "HostName", "focus": "How the second speaker challenges, complicates, or builds directly on beat 1", "receipt": "Exact detail or angle"}
  ],
  "payoff": "Concrete final realization, callback, or sharp landing that wraps the thesis cleanly",
  "logicGuard": "Specific logical pitfall, contradiction, or non-sequitur the hosts MUST avoid in this segment"
}`;

  const user = [
    `FORMAT: ${input.format.toUpperCase()}`,
    `TITLE: ${cleanField(input.title, 140)}`,
    `HOSTS / SPEAKERS: ${hosts.join(', ')}`,
    `DIRECTION / ANGLE: ${cleanField(input.angle, 320)}`,
    factsTrimmed.length ? `VERIFIED FACTS:\n${factsTrimmed.map((f) => `- ${f}`).join('\n')}` : '',
    avoidTrimmed.length ? `AVOID REPEATING:\n${avoidTrimmed.map((a) => `- ${a}`).join('\n')}` : '',
    `Produce exactly ${desiredBeats} sequential beats in strict JSON now.`,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const raw = await input.ollamaChat(system, user, 900, {
      temperature: 0.3,
      stageLabel: `Writers' Room outlining: ${input.title.slice(0, 42)}...`,
    });
    const sheet = parseBeatSheetJson(raw, hosts);
    if (!sheet) {
      console.warn(
        `[writers-room] beat sheet parse failed for "${input.title.slice(0, 50)}" (chars=${raw.length}) — proceeding directly to script`,
      );
      return null;
    }
    console.log(
      `[writers-room] locked ${sheet.beats.length}-beat plan for "${input.title.slice(0, 50)}" — thesis: "${sheet.thesis.slice(0, 90)}"`,
    );
    return sheet;
  } catch (err) {
    console.warn(`[writers-room] skipped beat sheet (${(err as Error).message}) — proceeding directly to script`);
    return null;
  }
}

export function formatBeatSheetForPrompt(sheet: SegmentBeatSheet | null): string {
  if (!sheet) return '';
  const lines = [
    `WRITERS' ROOM LOCKED LOGIC PLAN (FOLLOW THIS EXACT ARC — ZERO NON-SEQUITURS OR RANDOM TOPIC JUMPS!):`,
    `- CENTRAL THESIS: ${sheet.thesis}`,
    `- COLD-OPEN HOOK: ${sheet.openingHook}`,
    ...sheet.beats.map(
      (b) => `- BEAT ${b.step} (${b.speakerLead} leads): ${b.focus}${b.receipt ? ` [Anchor: ${b.receipt}]` : ''}`,
    ),
    `- EARNED PAYOFF / LANDING: ${sheet.payoff}`,
    `- LOGIC GUARD: ${sheet.logicGuard}`,
    `- TURN-TO-TURN COHERENCE LAW: Every single turn MUST directly answer or react to the exact sentence spoken right before it. Never drop an unexplained name, commit, or joke out of nowhere!`,
  ];
  return lines.join('\n');
}
