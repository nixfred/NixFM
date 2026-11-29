// NIX/FM Recurring TAKEOVER Segments:
// Three planned comedy formats rotating 1 -> 2 -> 3 every 75 minutes (persisted across restarts):
//   Format 1: THE ROGUE HOST (host glitches, hijacks desk, restored from backup by cheesy system voice)
//   Format 2: PIRATE SIGNAL INTRUSION (static/dropout/glitch, filtered outside pirate voice, hosts fight it off)
//   Format 3: LARRY STAGES A COUP (Larry am_eric locks hosts out with mock terminal commands, rebrands station, gets outvoted/tricked)
//
// Every takeover is 3 to 4 minutes, runs through the exact same -16 LUFS broadcast master chain,
// enforces strict content & profanity guardrails, avoids repeating recent takeovers, and returns
// cleanly to normal programming (with any listener Q&A preempting immediately after via priority_queue).

import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanDisplay } from './pronunciation.ts';
import type { TopicBrief } from './sources.ts';
import {
  applyVoiceEffect,
  renderSfxWav,
  VALID_SFX_KINDS,
  type SfxKind,
  type VoiceEffect,
} from './takeover-sfx.ts';
import type { HostInfo, SegmentMeta, SpeakerSlot, TranscriptLine } from './producer.ts';

export type TakeoverFormat = 1 | 2 | 3;

export interface TakeoverHistoryEntry {
  at: string;
  format: TakeoverFormat;
  label: string;
  conceptSummary: string;
  keyNames: string[];
}

export interface TakeoverState {
  lastFormat: 0 | TakeoverFormat;
  talksSinceLastTakeover: number;
  everyNSegments: number;
  history: TakeoverHistoryEntry[];
}

export interface TakeoverCastInput {
  host1: { name: string; voice: string; role: string };
  host2: { name: string; voice: string; role: string };
  larryVoice: string;
}

export interface TakeoverDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  timeOffsetMin: number;
  ollamaChat: (system: string, user: string, maxTokens?: number) => Promise<string>;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (path: string) => Promise<number>;
  runCmd: (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  scrubPrices: (text: string) => string;
}

const FORMAT_LABELS: Record<TakeoverFormat, string> = {
  1: 'The Rogue Host',
  2: 'Pirate Signal Intrusion',
  3: 'Larry Stages a Coup',
};

const PIRATE_VOICES = ['am_onyx', 'bm_daniel', 'af_sky', 'bm_george'] as const;
const SYSTEM_PA_VOICE = 'af_nova';

// Strict profanity guardrail: Fred explicitly allows ONLY damn, shit, hell, fuck
// (and their direct grammatical inflections). Any other profanity is scrubbed out.
const DISALLOWED_PROFANITY_RE =
  /\b(motherfuck\w*|asshole\w*|bitch\w*|bastard\w*|cunt\w*|dickhead\w*|dick\w*|cock\w*|pussy\w*|whore\w*|slut\w*|piss\w*|crap\w*|prick\w*|twat\w*|wanker\w*|douche\w*|jackass\w*|dumbass\w*|smartass\w*|badass\w*|arse\w*)\b/gi;

// Hard safety scrubber: no real IPs, file paths, infrastructure names, fake emergency alerts,
// or claims that the comedy bit is live/unscripted.
const FORBIDDEN_INFRA_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, 'sector nine'],
  [/\b[a-z0-9-]+\.ts\.net\b/gi, 'the back room'],
  [/(?:\/(?:etc|var|opt|home|root|usr|proc|sys|run)\/[^\s,;."']+)/gi, 'the control board'],
  [/\b(?:proxmox|cloudflare|tailscale|infisical|for-nixfred|wireguard|icecast2?|liquidsoap)\b/gi, 'the broadcast desk'],
  [/\b(?:emergency alert(?: system)?|emergency broadcast|civil defense|amber alert|evacuate|not a drill|real outage)\b/gi, 'studio glitch'],
  [/\b(?:unscripted|not scripted|actually hacked|genuinely hacked|for real hacked)\b/gi, 'totally chaotic'],
  [/\b(?:password|api key|secret key|ssh key|private key|tunnel token)\s*(?:is|:|=)\s*\S+/gi, 'secret snack code'],
];

export function sanitizeTakeoverLine(text: string, scrubPrices: (s: string) => string): string {
  let out = scrubPrices(cleanDisplay(text.replace(/^["']|["']$/g, '')));
  // Strip any accidental doubled speaker prefix (e.g. "SYSTEM: SYSTEM: ...")
  out = out.replace(/^(?:SYSTEM|INTRUDER|PIRATE|LARRY|HOST\s*[12])\s*:\s*/i, '');
  // Strip any inline [SFX:...] or stage directions left inside spoken text
  out = out.replace(/\[[^\]]{1,40}\]/g, ' ').replace(/\([^)]{1,35}\)/g, ' ');
  out = out.replace(DISALLOWED_PROFANITY_RE, 'heck');
  for (const [re, rep] of FORBIDDEN_INFRA_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  return out.replace(/\s+/g, ' ').trim();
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

export class TakeoverScheduler {
  private readonly statePath: string;
  private readonly transcriptsDir: string;
  readonly everyNSegments: number;
  private state: TakeoverState;

  constructor(stateDir: string, everyN = Number(process.env.TAKEOVER_EVERY_N_SEGMENTS || '5')) {
    this.statePath = join(stateDir, 'takeover-state.json');
    this.transcriptsDir = join(stateDir, 'transcripts');
    this.everyNSegments = Number.isFinite(everyN) && everyN >= 2 ? Math.floor(everyN) : 5;
    this.state = {
      lastFormat: 0,
      talksSinceLastTakeover: 0,
      everyNSegments: this.everyNSegments,
      history: [],
    };
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<TakeoverState>;
      const lf = parsed.lastFormat;
      const since =
        typeof parsed.talksSinceLastTakeover === 'number' && Number.isFinite(parsed.talksSinceLastTakeover)
          ? Math.max(0, Math.floor(parsed.talksSinceLastTakeover))
          : 0;
      this.state = {
        lastFormat: lf === 1 || lf === 2 || lf === 3 ? lf : 0,
        talksSinceLastTakeover: since,
        everyNSegments: this.everyNSegments,
        history: Array.isArray(parsed.history) ? parsed.history.slice(-30) : [],
      };
    } catch {
      this.state = {
        lastFormat: 0,
        talksSinceLastTakeover: 0,
        everyNSegments: this.everyNSegments,
        history: [],
      };
      await this.save();
    }
  }

  async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2));
  }

  nextFormat(): TakeoverFormat {
    return ((this.state.lastFormat % 3) + 1) as TakeoverFormat;
  }

  // Fires on every Nth talk segment (default 5th: 4 normal talks -> 5th is a custom cyberpunk Takeover!)
  isDue(): boolean {
    return this.state.talksSinceLastTakeover >= this.everyNSegments - 1;
  }

  remainingUntilNext(): number {
    return Math.max(0, this.everyNSegments - 1 - this.state.talksSinceLastTakeover);
  }

  async recordNormalTalk(): Promise<void> {
    this.state.talksSinceLastTakeover += 1;
    this.state.everyNSegments = this.everyNSegments;
    await this.save();
  }

  getState(): TakeoverState {
    return { ...this.state, history: [...this.state.history] };
  }

  // Record a completed takeover, rotate 1 -> 2 -> 3, and reset the 5-segment counter.
  async recordCompleted(entry: TakeoverHistoryEntry, advanceSchedule = true): Promise<void> {
    this.state.history.push(entry);
    if (this.state.history.length > 30) {
      this.state.history = this.state.history.slice(-30);
    }
    if (advanceSchedule) {
      this.state.lastFormat = entry.format;
      this.state.talksSinceLastTakeover = 0;
      this.state.everyNSegments = this.everyNSegments;
    }
    await this.save();
  }

  async resetRotation(lastFormat: 0 | TakeoverFormat, talksSinceLastTakeover = 0): Promise<void> {
    this.state.lastFormat = lastFormat;
    this.state.talksSinceLastTakeover = Math.max(0, Math.floor(talksSinceLastTakeover));
    this.state.everyNSegments = this.everyNSegments;
    await this.save();
  }

  // Build anti-repeat summary from both takeover-state.json AND recent transcript JSONL files.
  async recentAvoidList(): Promise<string[]> {
    const notes: string[] = [];
    for (const h of this.state.history.slice(-15)) {
      const names = h.keyNames.length ? ` [names/gags: ${h.keyNames.join(', ')}]` : '';
      notes.push(`Format ${h.format} (${h.label}): ${h.conceptSummary}${names}`);
    }
    // Also scan last 3 days of transcript JSONL archive for any takeover segments
    try {
      const files = (await readdir(this.transcriptsDir))
        .filter((f) => f.endsWith('.jsonl'))
        .sort()
        .slice(-3);
      for (const f of files) {
        const raw = await readFile(join(this.transcriptsDir, f), 'utf8').catch(() => '');
        for (const line of raw.split('\n')) {
          if (!line.trim() || !line.includes('"takeover"')) continue;
          try {
            const rec = JSON.parse(line) as {
              takeover?: { format?: number; summary?: string };
              lines?: Array<{ name?: string; text?: string }>;
            };
            if (!rec.takeover) continue;
            const sample = (rec.lines || [])
              .slice(3, 8)
              .map((l) => `${l.name || '?'}: ${(l.text || '').slice(0, 75)}`)
              .join(' | ');
            if (sample) notes.push(`Recent transcript (Format ${rec.takeover.format || '?'}): ${sample}`);
          } catch {}
        }
      }
    } catch {}
    return notes.slice(-18);
  }
}

type ScriptItem =
  | { kind: 'sfx'; sfx: SfxKind }
  | {
      kind: 'turn';
      speaker: SpeakerSlot;
      name: string;
      voice: string;
      effect: VoiceEffect;
      text: string;
    };

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseTakeoverScript(
  raw: string,
  format: TakeoverFormat,
  speakers: {
    host1: { name: string; voice: string };
    host2: { name: string; voice: string };
    extra: { label: string; name: string; voice: string; effect: VoiceEffect };
  },
  scrubPrices: (s: string) => string,
): { items: ScriptItem[]; inventedExtraName: string } {
  const items: ScriptItem[] = [];
  let inventedExtraName = speakers.extra.name;

  const r1 = new RegExp(`^(?:\\*\\*)?(?:${escapeRe(speakers.host1.name)}|HOST\\s*1)(?:\\*\\*)?\\s*:\\s*(.+)$`, 'i');
  const r2 = new RegExp(`^(?:\\*\\*)?(?:${escapeRe(speakers.host2.name)}|HOST\\s*2)(?:\\*\\*)?\\s*:\\s*(.+)$`, 'i');
  const rExtraFixed = new RegExp(
    `^(?:\\*\\*)?(?:${escapeRe(speakers.extra.label)}|${escapeRe(speakers.extra.name)}|SYSTEM|INTRUDER|PIRATE|LARRY)(?:\\*\\*)?\\s*:\\s*(.+)$`,
    'i',
  );
  const rSfx = /^\[?\s*SFX\s*:\s*([A-Z_]+)\s*\]?$/i;
  const rMetaName = /^INTRUDER_NAME\s*:\s*(.+)$/i;

  let turnIdx = 0;
  let sawSystemRestore = false;

  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const metaM = rMetaName.exec(trimmed);
    if (metaM && format === 2) {
      const cleaned = metaM[1]!.replace(/^["'*]+|["'*]+$/g, '').trim().slice(0, 36);
      if (cleaned.length >= 2) inventedExtraName = cleaned;
      continue;
    }

    const sfxM = rSfx.exec(trimmed);
    if (sfxM) {
      const sfxKey = sfxM[1]!.toUpperCase() as SfxKind;
      if (VALID_SFX_KINDS.has(sfxKey)) {
        // Avoid duplicate identical SFX back-to-back
        const prev = items[items.length - 1];
        if (!(prev?.kind === 'sfx' && prev.sfx === sfxKey)) {
          items.push({ kind: 'sfx', sfx: sfxKey });
        }
      }
      continue;
    }

    // Check inline leading SFX tag like "[SFX:GLITCH] HOST2: ..."
    let workLine = trimmed;
    const inlineSfx = /^\[SFX:([A-Z_]+)\]\s*(.+)$/i.exec(workLine);
    if (inlineSfx) {
      const sfxKey = inlineSfx[1]!.toUpperCase() as SfxKind;
      if (VALID_SFX_KINDS.has(sfxKey)) items.push({ kind: 'sfx', sfx: sfxKey });
      workLine = inlineSfx[2]!.trim();
    }

    let slot: SpeakerSlot | null = null;
    let name = '';
    let voice = '';
    let effect: VoiceEffect = 'clean';
    let body = '';

    const m1 = r1.exec(workLine);
    const m2 = r2.exec(workLine);
    const m3 = rExtraFixed.exec(workLine);

    if (m1) {
      slot = 'host1';
      name = speakers.host1.name;
      voice = speakers.host1.voice;
      body = m1[1]!;
    } else if (m2) {
      slot = 'host2';
      name = speakers.host2.name;
      voice = speakers.host2.voice;
      // In Format 1, give the rogue host's first glitchy turns (turns 3..6) a subtle digital wobble
      if (format === 1 && !sawSystemRestore && turnIdx >= 3 && turnIdx <= 6) {
        effect = 'glitch';
      }
      body = m2[1]!;
    } else if (m3) {
      slot = 'announcer';
      name = format === 2 ? inventedExtraName : speakers.extra.name;
      voice = speakers.extra.voice;
      effect = speakers.extra.effect;
      body = m3[1]!;
      if (format === 1) sawSystemRestore = true;
    }

    if (!slot) continue;
    const text = sanitizeTakeoverLine(body, scrubPrices);
    if (text.length < 10) continue;

    items.push({ kind: 'turn', speaker: slot, name, voice, effect, text });
    turnIdx += 1;
    if (turnIdx >= 28) break;
  }

  // Code-enforce key broadcast SFX anchors so every takeover sounds rich and authentic even if the LLM drops cues
  const hasSfx = (k: SfxKind) => items.some((it) => it.kind === 'sfx' && it.sfx === k);

  if (format === 1) {
    // Ensure GLITCH appears before the rogue host goes off-script
    if (!hasSfx('GLITCH')) {
      const idx = items.findIndex((it, i) => i >= 3 && it.kind === 'turn' && it.speaker === 'host2');
      if (idx > 0) items.splice(idx, 0, { kind: 'sfx', sfx: 'GLITCH' });
    }
    // Ensure SYSTEM_CHIME precedes the system restore voice and SIGNAL_RESTORE follows it
    const sysIdx = items.findIndex((it) => it.kind === 'turn' && it.speaker === 'announcer');
    if (sysIdx >= 0) {
      const prev = items[sysIdx - 1];
      if (!(prev?.kind === 'sfx' && prev.sfx === 'SYSTEM_CHIME')) {
        items.splice(sysIdx, 0, { kind: 'sfx', sfx: 'SYSTEM_CHIME' });
      }
      const updatedSysIdx = items.findIndex((it) => it.kind === 'turn' && it.speaker === 'announcer');
      const next = items[updatedSysIdx + 1];
      if (!(next?.kind === 'sfx' && next.sfx === 'SIGNAL_RESTORE')) {
        items.splice(updatedSysIdx + 1, 0, { kind: 'sfx', sfx: 'SIGNAL_RESTORE' });
      }
    } else {
      const insertAt = Math.max(2, items.length - 2);
      items.splice(
        insertAt,
        0,
        { kind: 'sfx', sfx: 'SYSTEM_CHIME' },
        {
          kind: 'turn',
          speaker: 'announcer',
          name: 'NIX/FM System',
          voice: speakers.extra.voice,
          effect: 'system',
          text: `Attention studio. ${speakers.host2.name} has been restored from backup. Normal broadcast resumed.`,
        },
        { kind: 'sfx', sfx: 'SIGNAL_RESTORE' },
      );
    }
  } else if (format === 2) {
    // Ensure STATIC_BURST + CYBER_CONNECT herald the first intruder line
    const firstIntruder = items.findIndex((it) => it.kind === 'turn' && it.speaker === 'announcer');
    if (firstIntruder > 0 && !hasSfx('STATIC_BURST')) {
      items.splice(firstIntruder, 0, { kind: 'sfx', sfx: 'STATIC_BURST' }, { kind: 'sfx', sfx: 'CYBER_CONNECT' });
    }
    // Ensure SIGNAL_RESTORE snaps the feed clean right after the last intruder line,
    // and guarantee the hosts get a clean return-to-normal closing after the intruder is gone.
    let lastIntruder = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.kind === 'turn' && items[i]!.speaker === 'announcer') {
        lastIntruder = i;
        break;
      }
    }
    if (lastIntruder >= 0) {
      if (!hasSfx('SIGNAL_RESTORE')) {
        items.splice(lastIntruder + 1, 0, { kind: 'sfx', sfx: 'COMPUTER_LOCK' }, { kind: 'sfx', sfx: 'SIGNAL_RESTORE' });
      }
      const turnsAfterIntruder = items.slice(lastIntruder + 1).filter((it) => it.kind === 'turn').length;
      if (turnsAfterIntruder < 2) {
        items.push(
          {
            kind: 'turn',
            speaker: 'host1',
            name: speakers.host1.name,
            voice: speakers.host1.voice,
            effect: 'clean',
            text: `And just like that, the channel is crystal clear again. Right back on track here on NIX/FM.`,
          },
          {
            kind: 'turn',
            speaker: 'host2',
            name: speakers.host2.name,
            voice: speakers.host2.voice,
            effect: 'clean',
            text: `Smooth sailing from here. Let's roll a quick Official Omarchy Radio track and keep the show moving.`,
          },
        );
      }
    }
  } else if (format === 3) {
    // Ensure CYBER_CONNECT + TERMINAL_DENY punctuate Larry's coup and SIGNAL_RESTORE seals the handback
    if (!hasSfx('CYBER_CONNECT')) {
      const idx = items.findIndex((it, i) => i >= 3 && it.kind === 'turn' && it.speaker === 'announcer');
      if (idx > 0) items.splice(idx, 0, { kind: 'sfx', sfx: 'CYBER_CONNECT' }, { kind: 'sfx', sfx: 'COMPUTER_LOCK' });
    }
    if (!hasSfx('TERMINAL_DENY')) {
      const idx = items.findIndex((it, i) => i >= 6 && it.kind === 'turn' && it.speaker === 'host1');
      if (idx > 0) items.splice(idx, 0, { kind: 'sfx', sfx: 'TERMINAL_DENY' });
    }
    if (!hasSfx('SIGNAL_RESTORE')) {
      const insertAt = Math.max(2, items.length - 2);
      items.splice(insertAt, 0, { kind: 'sfx', sfx: 'SIGNAL_RESTORE' });
    }
  }

  return { items, inventedExtraName };
}

async function stitchTakeoverMp3(
  items: ScriptItem[],
  workDir: string,
  outMp3: string,
  deps: TakeoverDeps,
): Promise<{ durationSec: number; timeline: TranscriptLine[] }> {
  try {
    await mkdir(workDir, { recursive: true });
    const turnGapWav = join(workDir, 'gap-turn.wav');
    const sfxGapWav = join(workDir, 'gap-sfx.wav');
    await deps.runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.16', turnGapWav]);
    await deps.runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.07', sfxGapWav]);

    const concatEntries: string[] = [];
    const timeline: TranscriptLine[] = [];
    let cursor = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const idxStr = String(i).padStart(2, '0');

      if (item.kind === 'sfx') {
        const sfxWav = join(workDir, `sfx-${idxStr}-${item.sfx.toLowerCase()}.wav`);
        const dur = await renderSfxWav(item.sfx, sfxWav);
        cursor += dur;
        concatEntries.push(`file '${sfxWav}'`);
        if (i < items.length - 1) {
          concatEntries.push(`file '${sfxGapWav}'`);
          cursor += 0.07;
        }
        continue;
      }

      const rawWav = join(workDir, `turn-${idxStr}-raw.wav`);
      const fxWav = join(workDir, `turn-${idxStr}-fx.wav`);
      await deps.synthesizeTurn(item.text, item.voice, rawWav);
      const finalWav = await applyVoiceEffect(rawWav, item.effect, fxWav);
      const dur = await deps.probeDuration(finalWav);

      const startSec = Number(cursor.toFixed(2));
      cursor += dur;
      timeline.push({
        speaker: item.speaker,
        name: item.name,
        voice: item.voice,
        text: item.text,
        startSec,
        endSec: Number(cursor.toFixed(2)),
      });
      concatEntries.push(`file '${finalWav}'`);

      if (i < items.length - 1) {
        const nextIsSfx = items[i + 1]?.kind === 'sfx';
        concatEntries.push(`file '${nextIsSfx ? sfxGapWav : turnGapWav}'`);
        cursor += nextIsSfx ? 0.07 : 0.16;
      }
    }

    const listFile = join(workDir, 'concat.txt');
    await writeFile(listFile, concatEntries.join('\n') + '\n');
    const stagedMp3 = join(workDir, 'out.mp3');

    // Exact same broadcast master chain as normal talk segments (studio vocal EQ + -16 LUFS, -1.5 dBTP, zero clipping)
    const { code, stderr } = await deps.runCmd([
      'ffmpeg', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-af',
      'highpass=f=75,equalizer=f=180:t=q:w=1.2:g=1.6,equalizer=f=3200:t=q:w=1.5:g=1.3,equalizer=f=6800:t=q:w=2.0:g=-1.8,acompressor=threshold=-20dB:ratio=2.4:attack=12:release=160,loudnorm=I=-16:TP=-1.5:LRA=11',
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
      stagedMp3,
    ]);
    if (code !== 0) throw new Error(`ffmpeg takeover stitch failed: ${stderr.slice(-300)}`);

    const durationSec = await deps.probeDuration(stagedMp3);
    if (durationSec <= 0) throw new Error('ffmpeg takeover stitch produced unreadable audio');
    try {
      await rename(stagedMp3, outMp3);
    } catch (err: any) {
      if (err?.code === 'EXDEV') {
        await copyFile(stagedMp3, outMp3);
        await rm(stagedMp3, { force: true }).catch(() => {});
      } else {
        throw err;
      }
    }
    return { durationSec, timeline };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const CYBERPUNK_TAKEOVER_SFX: SfxKind[] = [
  'STATIC_BURST', 'GLITCH', 'CYBER_CONNECT', 'COMPUTER_LOCK', 'TERMINAL_DENY',
  'SYSTEM_CHIME', 'DROPOUT', 'SIGNAL_RESTORE', 'ALERT_KLAXON', 'LASER_ZAP',
  'MATRIX_CASCADE', 'SCANNER_SWEEP', 'HOLOGRAM_HUM', 'QUANTUM_CHIME', 'TELEPORT_WARP',
  'SHIELD_UP', 'AI_WAKE', 'SERVER_HUM_UP', 'MODEM_CHIRP', 'PACKET_ZIP',
  'PING_ECHO', 'KEY_CLACK', 'HDD_SEEK', 'POWER_DOWN', 'DRAMATIC_BOOM',
  'SUSPENSE_STING', 'RECORD_SCRATCH', 'TAPE_STOP', 'TAPE_REWIND', 'BASS_DROP',
  'SYNTH_STAB', 'ROBOT_BLEEP',
];

let takeoverSfxCursor = Math.floor(Math.random() * CYBERPUNK_TAKEOVER_SFX.length);

// Guarantee EVERY takeover is packed with TONS of cyberpunk SFX (12 to 18 cues, zero duplicates back-to-back).
function ensureTakeoverSfx(items: ScriptItem[], minSfx = 12, maxSfx = 18): ScriptItem[] {
  const out: ScriptItem[] = [];
  let sfxCount = 0;
  for (const it of items) {
    if (it.kind === 'sfx') {
      if (sfxCount >= maxSfx) continue;
      // Allow up to 2 layered SFX in a row for cyberpunk impact (e.g. STATIC_BURST + CYBER_CONNECT)
      const prev1 = out[out.length - 1]?.kind === 'sfx';
      const prev2 = out[out.length - 2]?.kind === 'sfx';
      if (prev1 && prev2) continue;
      out.push(it);
      sfxCount += 1;
    } else {
      out.push(it);
    }
  }

  if (sfxCount >= minSfx) return out;

  const used = new Set<SfxKind>(out.filter((x): x is { kind: 'sfx'; sfx: SfxKind } => x.kind === 'sfx').map((x) => x.sfx));
  const nextCyberSfx = (): SfxKind => {
    for (let i = 0; i < CYBERPUNK_TAKEOVER_SFX.length; i++) {
      const k = CYBERPUNK_TAKEOVER_SFX[(takeoverSfxCursor + i) % CYBERPUNK_TAKEOVER_SFX.length]!;
      if (!used.has(k) && k !== 'SIGNAL_RESTORE') {
        takeoverSfxCursor = (takeoverSfxCursor + i + 1) % CYBERPUNK_TAKEOVER_SFX.length;
        used.add(k);
        return k;
      }
    }
    const k = CYBERPUNK_TAKEOVER_SFX[(takeoverSfxCursor++) % CYBERPUNK_TAKEOVER_SFX.length]!;
    return k;
  };

  // Walk turns from turn #3 onward (where the cyberpunk chaos hits) and weave crisp SFX between turns!
  const turnPositions: number[] = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i]!.kind === 'turn') turnPositions.push(i);
  }
  const chaosTurns = turnPositions.slice(2, Math.max(3, turnPositions.length - 1));
  const inserts: Array<{ pos: number; sfx: SfxKind }> = [];
  for (let idx = 0; idx < chaosTurns.length && sfxCount + inserts.length < minSfx; idx++) {
    const pos = chaosTurns[idx]!;
    if (out[pos - 1]?.kind === 'sfx') continue;
    inserts.push({ pos, sfx: nextCyberSfx() });
  }
  inserts.sort((a, b) => b.pos - a.pos);
  for (const ins of inserts) {
    out.splice(ins.pos, 0, { kind: 'sfx', sfx: ins.sfx });
  }
  return out;
}

function buildTakeoverPrompts(
  format: TakeoverFormat,
  topic: TopicBrief,
  h1: string,
  h2: string,
  atlantaNow: string,
  avoidList: string[],
): { system: string; user: string } {
  const avoidBlock = avoidList.length
    ? `\nPREVIOUS TAKEOVERS (HARD RULE — NEVER REUSE ANY NAME, PERSONA, REBRAND, FAKE LEAK, OR GAG FROM BELOW):\n${avoidList.map((a) => `- ${a}`).join('\n')}\n`
    : '';

  const sharedRules = `SHARED HARD RULES FOR EVERY CYBERPUNK TAKEOVER (NON-NEGOTIABLE):
- Length: 20 to 24 spoken lines totaling 520 to 630 spoken words (3 to 4 full minutes of high-voltage cyberpunk studio audio).
- Vibe: CRAZY COOL, TECHNICALLY RICH, NEON CYBERPUNK R-RATED COMEDY — razor-sharp, fast-paced, packed with creative sci-fi/cyber-deck/neural-bus/packet-level banter (all 100% invented fictional cyberpunk tech!), hilarious and thrilling, NOT creepy or mean.
- R-RATED PROFANITY (MANDATORY — STRICT 4-WORD WHITELIST): This is an R-rated comedy takeover! You MUST naturally include 5 to 8 punchy, funny curses spread across the chaotic hijack turns using ONLY these four allowed words (and direct inflections like "fucking", "shitty", "damned"): "damn", "shit", "hell", and "fuck" (for example: "What the fuck just happened to the console?!", "Oh shit, my mic is locked!", "Damn it, kill the sub-carrier!", "What the hell is that signal?!"). NEVER use ANY other curse words (no bitch, asshole, bastard, dick, crap, piss, etc.) and keep the opening 2 turns and final return-to-normal turns clean!
- OBVIOUSLY A BIT TO A CAREFUL LISTENER: ZERO real security details, ZERO real IPs, ZERO real hostnames, ZERO real file paths, ZERO real passwords/keys/tokens/prompts, ZERO real infrastructure names (never say Proxmox, Cloudflare, Tailscale, Icecast, Liquidsoap, or Linux paths). Every "hack", "exploit", or "leak" MUST be 100% fictional cyberpunk comedy!
- NO fake emergency alerts, NO fake news about real people or real companies, NOTHING that sounds like a real outage notice or real threat.
- NEVER claim the takeover is "live" or "unscripted" or "actually hacked" (avoid the word "live" as an adjective — say "on the air" instead).
- CLICKABLE BROWSER LINK RULE (MANDATORY): During the opening normal turns (or closing normal return), explicitly tell listeners they can click the link in their browser to get to the page in this story!
- TONS OF CYBERPUNK SOUND EFFECTS (MANDATORY — 12 TO 18 CUES!): Pack this takeover with 12 to 18 standalone [SFX:...] lines placed right between turns for maximum cyberpunk cinema! Use ONLY these exact tags:
  [SFX:STATIC_BURST], [SFX:GLITCH], [SFX:CYBER_CONNECT], [SFX:COMPUTER_LOCK], [SFX:TERMINAL_DENY], [SFX:SYSTEM_CHIME], [SFX:DROPOUT], [SFX:SIGNAL_RESTORE], [SFX:ALERT_KLAXON], [SFX:LASER_ZAP], [SFX:MATRIX_CASCADE], [SFX:SCANNER_SWEEP], [SFX:HOLOGRAM_HUM], [SFX:QUANTUM_CHIME], [SFX:TELEPORT_WARP], [SFX:SHIELD_UP], [SFX:AI_WAKE], [SFX:SERVER_HUM_UP], [SFX:MODEM_CHIRP], [SFX:PACKET_ZIP], [SFX:PING_ECHO], [SFX:KEY_CLACK], [SFX:HDD_SEEK], [SFX:POWER_DOWN], [SFX:DRAMATIC_BOOM], [SFX:SUSPENSE_STING], [SFX:RECORD_SCRATCH], [SFX:TAPE_STOP], [SFX:TAPE_REWIND], [SFX:BASS_DROP], [SFX:SYNTH_STAB], [SFX:ROBOT_BLEEP]
  Layer them constantly: signal breaches, cyber-deck handshakes, keyboard duels, firewall shields, laser/warp stabs, bass drops, terminal denials, and the crisp carrier restore!
- NO markdown, NO asterisks, NO stage directions like [laughs] or (panics) inside spoken lines!
- CLEAN RETURN TO NORMAL (MANDATORY): The final 2 to 3 spoken lines MUST clearly return to normal NIX/FM programming with ZERO indication anything ever happened or went wrong, ending with a crisp normal FM toss into the next Omarchy music track!`;

  let formatInstructions = '';
  let speakerFormat = '';

  if (format === 1) {
    speakerFormat = `SPEAKER PREFIXES (EXACT):
- "${h1}: " (sharp FM anchor scrambling to keep the studio console from melting down)
- "${h2}: " (starts normal, glitches into an overclocked neon-cyberpunk rogue AI/host hijacking the console, then snaps back confused after backup restore)
- "SYSTEM: " (cheesy retro-futuristic studio PA computer voice — use ONCE right before the end to announce "${h2} restored from backup")`;

    formatInstructions = `FORMAT 1: THE ROGUE HOST (CYBERPUNK OVERCLOCK EDITION)
1. Turns 1 to 3: Start 100% normally on NIX/FM talking about the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. Turns 4 to 6 (drop [SFX:GLITCH], [SFX:MATRIX_CASCADE], [SFX:SCANNER_SWEEP]): VERY SOON ${h2} starts glitching off-script — wrong names, weird stuttered pauses, muttering fake cyberpunk telemetry ("neural bus overclocked", "sub-carrier unlocked"). ${h1} tries to stay cool.
3. Turns 7 to 14 (blast cyberpunk SFX every 1-2 turns: [SFX:CYBER_CONNECT], [SFX:BASS_DROP], [SFX:KEY_CLACK], [SFX:COMPUTER_LOCK], [SFX:TERMINAL_DENY], [SFX:HOLOGRAM_HUM], [SFX:LASER_ZAP]): ${h2} seizes the neon master broadcast console, rewires the synth-bus, and launches their OWN completely brand-new, crazy-cool invented cyberpunk pirate show with a wild technical premise and hilarious rules! ${h1} tries to counter-patch the mixer while getting denied at every turn!
4. Turn 15: Drop [SFX:POWER_DOWN], [SFX:SYSTEM_CHIME], then a single cheesy corporate-cyber "SYSTEM: " line announcing "${h2} restored from backup; broadcast matrix nominal." Follow with [SFX:SIGNAL_RESTORE] and [SFX:QUANTUM_CHIME].
5. Turns 16 to 20: ${h2} snaps back clean and briefly confused, then BOTH hosts instantly act like nothing ever happened and toss smoothly to an Omarchy music track!`;
  } else if (format === 2) {
    speakerFormat = `FIRST LINE MUST BE:
INTRUDER_NAME: <invented badass funny cyberpunk pirate callsign, 2-3 words max>

SPEAKER PREFIXES (EXACT):
- "${h1}: " (regular NIX/FM anchor)
- "${h2}: " (regular NIX/FM tech co-host)
- "INTRUDER: " (wild neon-cyberpunk outside pirate signal hijacking the carrier wave — totally fresh invented persona, slick cyber-jargon, and absurd motive!)`;

    formatInstructions = `FORMAT 2: PIRATE SIGNAL INTRUSION (NEON SUB-CARRIER HIJACK)
1. Turns 1 to 3: Start 100% normally on NIX/FM discussing the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. Breach! Drop [SFX:STATIC_BURST], [SFX:DROPOUT], [SFX:ALERT_KLAXON], and [SFX:CYBER_CONNECT] right after turn 3.
3. Turns 4 to 14 (weave TONS of SFX: [SFX:GLITCH], [SFX:MODEM_CHIRP], [SFX:PACKET_ZIP], [SFX:DRAMATIC_BOOM], [SFX:LASER_ZAP], [SFX:SHIELD_UP], [SFX:KEY_CLACK], [SFX:TELEPORT_WARP]): A completely fresh cyberpunk pirate hacker ("INTRUDER:") splices straight into the RF sub-carrier! Give them a wild invented callsign, bold sci-fi bravado, and absurd hilarious demands + obviously fake studio "leaks". ${h1} and ${h2} fight back live at the console with crazy-cool fictional counter-hacks (phase-inverting the carrier, routing them into an elevator-music honeypot, etc.)!
4. Counter-Strike & Snapback! Drop [SFX:SHIELD_UP], [SFX:LASER_ZAP], [SFX:COMPUTER_LOCK], and [SFX:SIGNAL_RESTORE] as INTRUDER gets blasted off the frequency.
5. Turns 15 to 20: ${h1} and ${h2} catch their breath for one beat, then snap 100% back to normal smooth FM hosts like nothing ever happened and toss cleanly into an Omarchy music track!`;
  } else {
    speakerFormat = `SPEAKER PREFIXES (EXACT):
- "${h1}: " (regular NIX/FM anchor)
- "${h2}: " (regular NIX/FM co-host)
- "LARRY: " (Special Guest Larry — Fred Nix's persistent AI engineering bro! Dry, deadpan, razor-sharp, cyberpunk-savvy, affectionately snarky wit, short confident declaratives, zero corporate butler tone!)`;

    formatInstructions = `FORMAT 3: LARRY STAGES A COUP (CYBERPUNK ROOT OVERRIDE)
1. Turns 1 to 3: Start 100% normally welcoming Special Guest LARRY into the NIX/FM studio to talk about the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. The Coup! Drop [SFX:AI_WAKE], [SFX:CYBER_CONNECT], [SFX:BASS_DROP], and [SFX:COMPUTER_LOCK] right before turn 4.
3. Turns 4 to 14 (pack with TONS of SFX: [SFX:KEY_CLACK], [SFX:TERMINAL_DENY], [SFX:MATRIX_CASCADE], [SFX:SYNTH_STAB], [SFX:SERVER_HUM_UP], [SFX:SCANNER_SWEEP], [SFX:RECORD_SCRATCH], [SFX:ROBOT_BLEEP]): LARRY deadpan seizes root over the neon broadcast deck! He locks ${h1} and ${h2} out with mock cyberpunk terminal banter ("permission denied", "sandboxed to guest TTY", absurd fictional kernel flags), rebrands the entire station on the fly with a brand-new killer cyberpunk station name, and rolls out his wild new programming schedule! ${h1} and ${h2} whisper-plot a slick counter-exploit to trick, outvote, or social-engineer Larry into giving root back!
4. Resolution! Drop [SFX:TERMINAL_DENY], [SFX:QUANTUM_CHIME], and [SFX:SIGNAL_RESTORE] as LARRY grudgingly hands control back with a dry deadpan parting shot.
5. Turns 15 to 20: Total return to normal — ${h1}, ${h2}, and LARRY act like nothing ever went wrong and give a crisp, warm normal FM toss into the next Omarchy music track!`;
  }

  const system = `You are writing a planned, high-voltage, crazy-cool CYBERPUNK COMEDY TAKEOVER segment for NIX/FM (radio.nixfred.com).

${formatInstructions}

${speakerFormat}

${sharedRules}
${avoidBlock}`;

  const user = `CURRENT ATLANTA TIME: ${atlantaNow} Eastern Time
OPENING NORMAL TOPIC (start the first 2-3 turns on this before the cyberpunk takeover erupts):
- Title: ${topic.title}
- Clickable Browser URL: ${topic.sourceUrl}
- Facts: ${topic.facts.slice(0, 3).join(' | ')}

Invent 100% fresh, custom cyberpunk specifics (persona, tech banter, rebrand/demands/agenda, fake silly leaks, counter-hack, and resolution) that have NEVER been used before.
Make sure the chaotic hijack turns actually bring R-rated comedy heat with 5 to 8 natural curses using ONLY damn, shit, hell, and fuck (no other profanity).
Write the complete 18 to 22 turn script loaded with 12 to 18 standalone [SFX:...] cues now.`;

  return { system, user };
}

export async function buildTakeoverSegment(
  seq: number,
  format: TakeoverFormat,
  topic: TopicBrief,
  cast: TakeoverCastInput,
  scheduler: TakeoverScheduler,
  deps: TakeoverDeps,
  opts: { outDir?: string; advanceSchedule?: boolean } = {},
): Promise<{ meta: SegmentMeta; entry: TakeoverHistoryEntry }> {
  const id = `${String(seq).padStart(6, '0')}-takeover-f${format}-${Date.now()}`;
  const h1 = cast.host1.name.toUpperCase();
  const h2 = cast.host2.name.toUpperCase();

  const atlantaNow = new Date(Date.now() + deps.timeOffsetMin * 60_000).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const avoidList = await scheduler.recentAvoidList();
  const { system, user } = buildTakeoverPrompts(format, topic, h1, h2, atlantaNow, avoidList);

  const pirateVoice = PIRATE_VOICES[Math.floor(Math.random() * PIRATE_VOICES.length)]!;
  const extraSpeaker =
    format === 1
      ? { label: 'SYSTEM', name: 'NIX/FM System', voice: SYSTEM_PA_VOICE, effect: 'system' as VoiceEffect }
      : format === 2
        ? { label: 'INTRUDER', name: 'Signal Phantom', voice: pirateVoice, effect: 'pirate' as VoiceEffect }
        : { label: 'LARRY', name: 'Larry', voice: cast.larryVoice, effect: 'clean' as VoiceEffect };

  let parsedItems: ScriptItem[] = [];
  let inventedName = extraSpeaker.name;
  const ALLOWED_CURSE_RE = /\b(damn\w*|shit\w*|hell|fuck\w*)\b/gi;
  const countCurses = (items: ScriptItem[]) =>
    items
      .filter((i): i is Extract<ScriptItem, { kind: 'turn' }> => i.kind === 'turn')
      .reduce((acc, t) => acc + (t.text.match(ALLOWED_CURSE_RE)?.length || 0), 0);

  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptUser =
      attempt === 0
        ? user
        : `${user}\n\nIMPORTANT RETRY NOTE: Your previous draft was too tame/PG. Make sure hosts actually drop 5 to 8 natural R-rated curses during the chaos using ONLY damn, shit, hell, and fuck (never any other curse word)!`;
    const raw = await deps.ollamaChat(system, attemptUser, 1900);
    const res = parseTakeoverScript(
      raw,
      format,
      { host1: cast.host1, host2: cast.host2, extra: extraSpeaker },
      deps.scrubPrices,
    );
    const turnCount = res.items.filter((i) => i.kind === 'turn').length;
    if (turnCount >= 10) {
      parsedItems = res.items;
      inventedName = res.inventedExtraName;
      if (countCurses(parsedItems) >= 3) break;
    }
  }

  if (parsedItems.filter((i) => i.kind === 'turn').length < 8) {
    throw new Error(`Takeover Format ${format} generated too few dialogue turns`);
  }

  // Guarantee EVERY takeover is packed with TONS of cyberpunk SFX (12 to 18 cues)
  parsedItems = ensureTakeoverSfx(parsedItems, 12, 18);

  const targetDir = opts.outDir || deps.queueDir;
  await mkdir(targetDir, { recursive: true });
  const outMp3 = join(targetDir, `${id}.mp3`);
  const { durationSec, timeline } = await stitchTakeoverMp3(parsedItems, join(deps.tmpDir, id), outMp3, deps);

  const hosts: HostInfo[] = [
    { slot: 'host1', name: cast.host1.name, role: cast.host1.role, voice: cast.host1.voice },
    { slot: 'host2', name: cast.host2.name, role: cast.host2.role, voice: cast.host2.voice },
    {
      slot: 'announcer',
      name: format === 2 ? inventedName : extraSpeaker.name,
      role: format === 1 ? 'Station System' : format === 2 ? 'Unidentified Signal' : 'Special Guest',
      voice: extraSpeaker.voice,
    },
  ];

  // Keep player title looking like a regular talk show so listeners aren't spoiled before the bit hits!
  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: topic.title,
    subtitle:
      format === 3
        ? `Special Guest Larry · ${cast.host1.name}, ${cast.host2.name} & Larry`
        : `${topic.subtitle} · ${cast.host1.name} & ${cast.host2.name}`,
    sourceUrl: topic.sourceUrl || 'https://nixfred.com',
    sourceLabel: topic.sourceLabel || 'NIX/FM Studio',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    hosts,
    lines: timeline,
    takeover: {
      format,
      label: FORMAT_LABELS[format],
      persona: format === 2 ? inventedName : format === 3 ? 'Larry' : cast.host2.name,
    },
  };

  await writeFileAtomic(join(targetDir, `${id}.json`), JSON.stringify(meta, null, 2));

  // Build concise anti-repeat summary from the middle turns of the actual script
  const midSample = timeline
    .slice(3, 9)
    .map((l) => l.text)
    .join(' ')
    .slice(0, 220);

  const entry: TakeoverHistoryEntry = {
    at: meta.createdAt,
    format,
    label: FORMAT_LABELS[format],
    conceptSummary: midSample,
    keyNames: [format === 2 ? inventedName : format === 3 ? 'Larry' : cast.host2.name, topic.title].filter(Boolean),
  };

  await scheduler.recordCompleted(entry, opts.advanceSchedule !== false);

  const sfxCount = parsedItems.filter((i) => i.kind === 'sfx').length;
  const curseCount = countCurses(parsedItems);
  console.log(
    `[producer] built TAKEOVER Format ${format} (${FORMAT_LABELS[format]}) ${id} (${durationSec.toFixed(1)}s, ${timeline.length} turns, ${sfxCount} SFX, ${curseCount} curses, cast=${cast.host1.name}/${cast.host2.name}/${hosts[2]!.name})`,
  );

  return { meta, entry };
}
