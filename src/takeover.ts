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
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { TopicBrief } from './sources.ts';
import {
  applyVoiceEffect,
  formatPromptSfxPalette,
  pickFallbackSfx,
  renderSfxWav,
  VALID_SFX_KINDS,
  type SfxKind,
  type VoiceEffect,
} from './takeover-sfx.ts';
import type { HostInfo, SegmentMeta, SpeakerSlot, TranscriptLine } from './producer.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';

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
  scenarioDeck?: string[];
  history: TakeoverHistoryEntry[];
}

export interface TakeoverScenario {
  id: string;
  format: TakeoverFormat;
  title: string;
  premise: string;
  realTechAnchors: string;
}

export const TAKEOVER_SCENARIOS: TakeoverScenario[] = [
  {
    id: 'bgp-route-flap',
    format: 2,
    title: 'BGP Route Flap & MTU Hijack',
    premise:
      'A stubborn network engineer accidentally hijacks the studio feed via a botched BGP AS-path prepend and breaks into the desk arguing about RPKI ROAs, Path MTU Discovery blackholes, and IPv6 Router Advertisement timers while the hosts fix the route table and drop their session.',
    realTechAnchors: 'BGP AS-path prepending, RPKI route origin validation, TCP MSS clamping, ICMPv6 Packet Too Big, split-horizon DNS TTLs.',
  },
  {
    id: 'wayland-x11-turf-war',
    format: 2,
    title: 'Militant X11 Holdout Crashes the Booth',
    premise:
      'An angry X11 traditionalist hijacks the studio railing against tiling window managers, trying to force floating windows and an xrandr script onto the console while the hosts roast them with real Wayland compositor, Hyprland IPC, and PipeWire facts before booting them off.',
    realTechAnchors: 'Wayland compositor isolation vs X11 root-window sniffing, Hyprland hyprctl dispatchers, XWayland scaling, PipeWire graph routing, Arch/Omarchy 4.6rc1.',
  },
  {
    id: 'vim-normal-mode-hostage',
    format: 1,
    title: 'Stuck in Vim Normal Mode',
    premise:
      'One host accidentally opens the show teleprompter in Vim, loses their mind trying to quit without saving, starts furiously mashing Escape and recording accidental macros into register q, and hijacks the broadcast into an editor-keybinding meltdown until the studio resets their session.',
    realTechAnchors: 'Vim normal vs insert vs command-line mode, :q! vs :wq, accidental macro recording with q, Neovim Lua config, tmux pane detach (Ctrl-b d).',
  },
  {
    id: 'enterprise-microservices-architect',
    format: 2,
    title: 'Over-Engineered Enterprise Architect Raid',
    premise:
      'A buzzword-drunk Enterprise Architect hijacks the mic insisting this lean TypeScript radio desk MUST be rewritten into 47 Kubernetes microservices with Kafka, Istio, and three layers of GraphQL federation — the hosts shred every claim with real tail-latency p99 math and KISS systems engineering.',
    realTechAnchors: 'Network hop serialization overhead, p99 tail latency amplification, SQLite/local JSON atomic renames vs distributed consensus, Kubernetes etcd operational overhead, single-binary simplicity.',
  },
  {
    id: 'loudness-police-raid',
    format: 2,
    title: 'The Audio Mastering & Loudness Police',
    premise:
      'A neurotic broadcast mastering engineer storms into the audio chain accusing the hosts of pushing true-peak past -1.5 dBTP and ruining EBU R128 -16 LUFS, tweaking high-pass rumble filters and compressor attack/release ratios live until the hosts bypass their rack.',
    realTechAnchors: 'EBU R128 integrated loudness (-16 LUFS), true-peak limiting (-1.5 dBTP), Loudness Range (LRA), 75 Hz high-pass filter, compressor threshold/ratio/attack/release, 44.1 kHz Nyquist frequency.',
  },
  {
    id: 'larry-linter-coup',
    format: 3,
    title: 'Larry Freezes the Desk Over Failed CI & Linting',
    premise:
      'Special Guest Larry deadpan locks the hosts out of the studio console because their show outline failed strict TypeScript typechecking, unit tests, and git blame — forcing an on-air root-cause postmortem before reluctantly merging their hotfix.',
    realTechAnchors: 'TypeScript strict null checks, git blame, CI red-build blocking merge, reproducible tests, rollback vs forward-fix.',
  },
  {
    id: 'git-force-push-disaster',
    format: 1,
    title: 'Accidental git push --force on main',
    premise:
      'One host goes rogue trying to git push --force a terrible comedy rewrite straight onto the show branch, rewriting commit history live while the co-host scrambles through git reflog, cherry-pick, and branch protection rules to recover the broadcast.',
    realTechAnchors: 'git reflog recovery, --force-with-lease vs --force, detached HEAD, fast-forward merges, git revert vs git reset --hard, protected main branch.',
  },
  {
    id: 'vram-quantization-snob',
    format: 2,
    title: 'Local LLM VRAM & Quantization Snob',
    premise:
      'An elitist GPU hoarder breaks onto the mic claiming any quantized model below full FP16 is garbage, ranting about KV-cache memory bandwidth and GGUF Q4_K_M perplexity while the hosts prove small fast quantized local models crush giant slow ones on tokens-per-second and time-to-first-token.',
    realTechAnchors: 'Memory-bandwidth-bound LLM decoding, KV-cache VRAM growth with context length, GGUF Q4_K_M vs Q8_0 vs FP16, time-to-first-token (TTFT) vs throughput.',
  },
  {
    id: 'rust-borrow-checker-zealot',
    format: 1,
    title: 'The Borrow-Checker Prosecutor',
    premise:
      'One host snaps into an obsessive Rust evangelist refusing to let the show continue until every studio audio buffer has explicit lifetime annotations and zero unsafe blocks, turning into a sharp, technically accurate Rust vs C/Zig systems roast before backup restore.',
    realTechAnchors: 'Rust ownership and borrow checker, lifetime annotations, mutable aliasing rules, zero-cost abstractions, C use-after-free and buffer overflows, Zig comptime.',
  },
  {
    id: 'cron-timezone-chaos',
    format: 1,
    title: 'The UTC vs Daylight-Saving Cron Disaster',
    premise:
      'A broken UTC vs America/New_York cron schedule causes one host to start reading next week’s show notes during tonight’s broadcast, spiraling into a hilarious technically accurate rant about tzdata, NTP clock slew, leap seconds, and why every server should run UTC.',
    realTechAnchors: 'POSIX cron localtime vs UTC, IANA tzdata DST transitions, NTP slewing vs stepping, ISO-8601 timestamps with offsets, monotonic clocks vs wall clocks.',
  },
  {
    id: 'larry-systemd-cgroup-coup',
    format: 3,
    title: 'Larry Throttles the Hosts with systemd & cgroups',
    premise:
      'Special Guest Larry deadpan hijacks the studio scheduler using real systemd drop-in overrides and cgroup v2 CPUQuota limits, relegating the hosts to nice +19 low-priority background slices while citing journalctl receipts until they out-negotiate him.',
    realTechAnchors: 'systemd unit dependencies (After=/Wants=), systemctl edit drop-ins, cgroups v2 CPUQuota and MemoryMax, process nice values, journalctl structured logs.',
  },
  {
    id: 'homelab-rack-ops-raid',
    format: 2,
    title: 'Homelab Rack Noise & ZFS Scrub Intervention',
    premise:
      'An exasperated homelab ops engineer crashes the broadcast complaining that a runaway ZFS scrub is saturating pool IOPS, 1U server fans are screaming at 12,000 RPM, and the UPS battery math is down to four minutes — hosts debate real homelab engineering while easing them off the air.',
    realTechAnchors: 'ZFS ARC cache and scrub IOPS contention, RAIDZ vs mirrored vdevs, PWM fan curves, UPS VA vs real Watts power factor, thermal throttling.',
  },
];

function shuffleScenarioIds(): string[] {
  const ids = TAKEOVER_SCENARIOS.map((s) => s.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  return ids;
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
  ollamaChat: FactCheckLlmFn;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (path: string) => Promise<number>;
  runCmd: (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  scrubPrices: (text: string) => string;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
  fetchHexAside?: () => Promise<string>;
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
  return mixUpOverusedAdjectives(out.replace(/\s+/g, ' ').trim());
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
  readonly chance: number;
  readonly minGapTalks: number;
  private state: TakeoverState;

  constructor(
    stateDir: string,
    chance = Number(process.env.TAKEOVER_CHANCE || '0.12'),
    minGapTalks = Number(process.env.TAKEOVER_MIN_GAP_TALKS || '3'),
  ) {
    this.statePath = join(stateDir, 'takeover-state.json');
    this.transcriptsDir = join(stateDir, 'transcripts');
    this.chance = Number.isFinite(chance) && chance >= 0 && chance <= 1 ? chance : 0.10;
    this.minGapTalks = Number.isFinite(minGapTalks) && minGapTalks >= 0 ? Math.floor(minGapTalks) : 2;
    this.everyNSegments = Math.max(2, Math.round(1 / Math.max(0.01, this.chance)));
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
        scenarioDeck: Array.isArray(parsed.scenarioDeck)
          ? parsed.scenarioDeck.filter((id) => TAKEOVER_SCENARIOS.some((s) => s.id === id))
          : shuffleScenarioIds(),
        history: Array.isArray(parsed.history) ? parsed.history.slice(-30) : [],
      };
    } catch {
      this.state = {
        lastFormat: 0,
        talksSinceLastTakeover: 0,
        everyNSegments: this.everyNSegments,
        scenarioDeck: shuffleScenarioIds(),
        history: [],
      };
      await this.save();
    }
  }

  async save(): Promise<void> {
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2));
  }

  nextScenario(): TakeoverScenario {
    if (!this.state.scenarioDeck || this.state.scenarioDeck.length === 0) {
      this.state.scenarioDeck = shuffleScenarioIds();
    }
    const id = this.state.scenarioDeck[0]!;
    return TAKEOVER_SCENARIOS.find((s) => s.id === id) || TAKEOVER_SCENARIOS[0]!;
  }

  nextFormat(): TakeoverFormat {
    return this.nextScenario().format;
  }

  // Rolls a 10% chance per talk slot (after at least minGapTalks normal talks so takeovers never cluster back-to-back)
  isDue(): boolean {
    if (this.chance <= 0) return false;
    if (this.state.talksSinceLastTakeover < this.minGapTalks) return false;
    return Math.random() < this.chance;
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
      if (this.state.scenarioDeck && this.state.scenarioDeck.length > 0) {
        this.state.scenarioDeck.shift();
      }
      if (!this.state.scenarioDeck || this.state.scenarioDeck.length === 0) {
        this.state.scenarioDeck = shuffleScenarioIds();
      }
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

// Guarantee EVERY takeover is packed with TONS of cyberpunk SFX (12 to 18 cues, drawn from shuffled 64-SFX cyber deck).
function ensureTakeoverSfx(items: ScriptItem[], minSfx = 12, maxSfx = 18): ScriptItem[] {
  const out: ScriptItem[] = [];
  let sfxCount = 0;
  for (const it of items) {
    if (it.kind === 'sfx') {
      if (sfxCount >= maxSfx) continue;
      // Allow up to 2 layered SFX in a row for cyberpunk impact (e.g. CYBER_BREACH + CYBER_CONNECT)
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
  used.add('SIGNAL_RESTORE');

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
    inserts.push({ pos, sfx: pickFallbackSfx('takeover', used, 'mid') });
  }
  inserts.sort((a, b) => b.pos - a.pos);
  for (const ins of inserts) {
    out.splice(ins.pos, 0, { kind: 'sfx', sfx: ins.sfx });
  }
  return out;
}

function buildTakeoverPrompts(
  format: TakeoverFormat,
  scenario: TakeoverScenario,
  topic: TopicBrief,
  h1: string,
  h2: string,
  atlantaNow: string,
  avoidList: string[],
): { system: string; user: string } {
  const avoidBlock = avoidList.length
    ? `\nPREVIOUS TAKEOVERS (HARD RULE — NEVER REUSE ANY NAME, PERSONA, OR GAG FROM BELOW):\n${avoidList.map((a) => `- ${a}`).join('\n')}\n`
    : '';

  const sfxPalette = formatPromptSfxPalette('takeover', 16);

  const sharedRules = `SHARED HARD RULES FOR EVERY REAL-ENGINEERING COMEDY TAKEOVER (NON-NEGOTIABLE):
- Length: 18 to 22 spoken lines totaling 480 to 580 spoken words (3 to 3.5 minutes of razor-sharp, technically grounded comedy).
- STRICT REAL-ENGINEERING ACCURACY LAW (ZERO FAKE SCI-FI GARBAGE!): Every single technical concept, protocol, CLI command, Linux/networking/audio/LLM detail, and debugging step mentioned MUST be 100% REAL and TECHNICALLY ACCURATE! Real engineers are listening and will laugh their ass off when the tech is dead-on accurate.
- HARD BAN ON SCI-FI / STAR WARS / NEURAL-NET CLICHES: NEVER use ANY fake Hollywood hacking or sci-fi gibberish! STRICTLY FORBIDDEN words/concepts: "neural net", "neural bus", "sub-carrier", "phase-invert", "laser", "shield", "plasma", "warp", "cyber-deck", "hologram", "quantum", "mainframe", "matrix", "Star Wars", "Death Star", "Jedi", "Sith", "hyperdrive", "droid", "photon", "cyber-siren", "overclocked matrix", "neon deck". ZERO sci-fi tropes!
- R-RATED PROFANITY (MANDATORY — STRICT 4-WORD WHITELIST): Keep the R-rated comedy punch! Naturally include 4 to 7 funny curses across the chaotic hijack turns using ONLY these four allowed words (and direct inflections like "fucking", "shitty", "damned"): "damn", "shit", "hell", and "fuck". NEVER use ANY other curse words and keep the opening 2 turns and final return-to-normal turns clean!
- SECURITY BOUNDARY (STILL A BIT): ZERO real private LAN IPs, ZERO real hostnames, ZERO real passwords/keys/tokens, ZERO real private server paths, NO fake emergency alerts or real outages. Use REAL computer-science/Linux/networking concepts purely as grounded engineering comedy!
- NEVER claim the takeover is "live" or "unscripted" or "actually hacked" (avoid the word "live" as an adjective — say "on the air" instead).
- CLICKABLE BROWSER LINK RULE (MANDATORY): During the opening normal turns (or closing return), explicitly tell listeners they can click the link in their browser to get to the page in this story! NEVER output Markdown [text](url) links and NEVER read long hyphenated news URL slugs aloud.
- CURRENT OMARCHY VERSION TRUTH: Current latest Omarchy Linux release is ${formatSpokenOmarchyVersion()} (NEVER say Omarchy 3.14 or outdated 3.x versions).
- FRESH ADJECTIVES RULE: NEVER say "terrifying", "unsettling", "wild", "insane", "crazy", "mind-blowing", or "game-changer".
- GROUNDED STUDIO SOUND EFFECTS (6 TO 9 CUES — ZERO STAR WARS LASERS!): Place 6 to 9 crisp standalone [SFX:...] lines between key turns (vinyl stops, static drops, keyboard clacks, typewriter bells, desk knocks, brass stabs, terminal denies, and [SFX:SIGNAL_RESTORE] on snapback). Pick ONLY from this board:
  ${sfxPalette}
- NO markdown, NO asterisks, NO stage directions like [laughs] or (panics) inside spoken lines!
- CLEAN RETURN TO NORMAL (MANDATORY): The final 2 to 3 spoken lines MUST snap cleanly back to normal NIX/FM programming with a crisp FM toss into the next Omarchy music track!`;

  let formatInstructions = '';
  let speakerFormat = '';

  if (format === 1) {
    speakerFormat = `SPEAKER PREFIXES (EXACT):
- "${h1}: " (sharp FM anchor trying to keep the show on the rails while roasting ${h2})
- "${h2}: " (starts normal, goes hilariously off the rails into the assigned real-engineering scenario below, then snaps back after reset)
- "SYSTEM: " (dry studio broadcast console voice — use ONCE right before the end to announce "${h2} session reset complete")`;

    formatInstructions = `ASSIGNED RANDOM SCENARIO (FORMAT 1 — ROGUE CO-HOST): ${scenario.title}
PREMISE: ${scenario.premise}
REAL TECHNICAL CONCEPTS TO WEAVE IN ACCURATELY: ${scenario.realTechAnchors}

STRUCTURE:
1. Turns 1 to 3: Start 100% normally on NIX/FM discussing the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. Turns 4 to 14: ${h2} goes hilariously rogue right into the premise above using REAL, ACCURATE technical facts and commands (zero fake sci-fi!). ${h1} calls bullshit, counters with equally accurate engineering facts, and fights to get the show back on track!
3. Turn 15: Drop [SFX:MIC_SWITCH] and [SFX:WARM_BELL_CHIME], then one dry "SYSTEM: " line resetting ${h2}'s studio session, followed by [SFX:SIGNAL_RESTORE].
4. Turns 16 to 20: ${h2} snaps back slightly sheepish, both hosts smoothly move on like professionals and toss into an Omarchy music track!`;
  } else if (format === 2) {
    speakerFormat = `FIRST LINE MUST BE:
INTRUDER_NAME: <realistic funny human/engineer handle or persona name, 2-3 words max — NO sci-fi robot names!>

SPEAKER PREFIXES (EXACT):
- "${h1}: " (regular NIX/FM anchor)
- "${h2}: " (regular NIX/FM tech co-host)
- "INTRUDER: " (uninvited opinionated engineer crashing the studio desk with the assigned real-tech obsession below!)`;

    formatInstructions = `ASSIGNED RANDOM SCENARIO (FORMAT 2 — UNINVITED STUDIO CRASHER): ${scenario.title}
PREMISE: ${scenario.premise}
REAL TECHNICAL CONCEPTS TO WEAVE IN ACCURATELY: ${scenario.realTechAnchors}

STRUCTURE:
1. Turns 1 to 3: Start 100% normally on NIX/FM discussing the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. Breach! Drop [SFX:STATIC_BURST] and [SFX:RECORD_SCRATCH] right after turn 3.
3. Turns 4 to 14: INTRUDER barges onto the audio feed with the exact real-engineering obsession above! Give them a grounded, funny, believable engineer persona (NOT a Star Wars villain or robot!). ${h1} and ${h2} dismantle their arguments using REAL, ACCURATE engineering facts and boot them off the mic!
4. Snapback! Drop [SFX:TERMINAL_DENY] and [SFX:SIGNAL_RESTORE] as INTRUDER gets disconnected cleanly.
5. Turns 15 to 20: ${h1} and ${h2} shake it off in one beat, snap back to smooth FM anchors, and toss cleanly into an Omarchy music track!`;
  } else {
    speakerFormat = `SPEAKER PREFIXES (EXACT):
- "${h1}: " (regular NIX/FM anchor)
- "${h2}: " (regular NIX/FM co-host)
- "LARRY: " (Special Guest Larry — Fred Nix's persistent AI engineering bro! Dry, deadpan, razor-sharp, technically dead-accurate, affectionately snarky wit, short confident declaratives, zero corporate butler tone, ZERO sci-fi cheesiness!)`;

    formatInstructions = `ASSIGNED RANDOM SCENARIO (FORMAT 3 — LARRY'S ENGINEERING INTERVENTION): ${scenario.title}
PREMISE: ${scenario.premise}
REAL TECHNICAL CONCEPTS TO WEAVE IN ACCURATELY: ${scenario.realTechAnchors}

STRUCTURE:
1. Turns 1 to 3: Start 100% normally welcoming Special Guest LARRY into the NIX/FM studio to discuss the assigned opening topic below (mention clicking the link in your browser to get to the page in this story).
2. The Lockout! Drop [SFX:KEY_CLACK] and [SFX:TERMINAL_DENY] right before turn 4.
3. Turns 4 to 14: LARRY deadpan hijacks the desk under the exact real-engineering premise above — every single tool, command, and concept Larry cites MUST be 100% technically real! ${h1} and ${h2} argue back with real engineering chops to out-maneuver or satisfy Larry's pedantic standards!
4. Resolution! Drop [SFX:WOOD_DESK_KNOCK] and [SFX:SIGNAL_RESTORE] as LARRY reluctantly hands the console back with a dry deadpan parting line.
5. Turns 15 to 20: Clean return to normal — ${h1}, ${h2}, and LARRY act like nothing happened and toss smoothly into the next Omarchy music track!`;
  }

  const system = `You are writing a sharp, hilarious, 100% TECHNICALLY ACCURATE engineering comedy takeover segment for NIX/FM (radio.nixfred.com).

${formatInstructions}

${speakerFormat}

${sharedRules}
${avoidBlock}`;

  const user = `ESTIMATED ON-AIR ATLANTA TIME: ${atlantaNow} Eastern Time
OPENING NORMAL TOPIC (start the first 2-3 turns on this before the comedy takeover hits):
- Title: ${topic.title}
- Clickable Browser URL: ${topic.sourceUrl}
- Facts: ${topic.facts.slice(0, 3).join(' | ')}

Deliver a fresh, funny, 100% technically accurate scenario matching "${scenario.title}" — ZERO fake sci-fi, ZERO "neural net" or "Star Wars" clichés!
Include 4 to 7 natural curses across the chaotic hijack turns using ONLY damn, shit, hell, and fuck.
Write the complete 18 to 22 turn script with 6 to 9 grounded standalone [SFX:...] cues now.`;

  return { system, user };
}

const SCIFI_SLOP_RE = /\b(neural\s+(?:net|bus|matrix|sync|link)|sub[- ]?carrier|phase[- ]?invert|star\s+wars|death\s+star|jedi|sith|hyperdrive|plasma\s+bolt|cyber[- ]?deck|quantum\s+matrix|photon|laser\s+blast)\b/i;

export async function buildTakeoverSegment(
  seq: number,
  format: TakeoverFormat,
  topic: TopicBrief,
  cast: TakeoverCastInput,
  scheduler: TakeoverScheduler,
  deps: TakeoverDeps,
  opts: { outDir?: string; advanceSchedule?: boolean } = {},
): Promise<{ meta: SegmentMeta; entry: TakeoverHistoryEntry }> {
  const scenario = scheduler.nextScenario();
  const effectiveFormat: TakeoverFormat = opts.advanceSchedule === false ? format : scenario.format;
  const effectiveScenario =
    opts.advanceSchedule === false
      ? TAKEOVER_SCENARIOS.find((s) => s.format === format) || scenario
      : scenario;
  const id = `${String(seq).padStart(6, '0')}-takeover-f${effectiveFormat}-${Date.now()}`;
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
  const { system, user: baseUser } = buildTakeoverPrompts(effectiveFormat, effectiveScenario, topic, h1, h2, atlantaNow, avoidList);
  const liveHexLine = deps.fetchHexAside ? await deps.fetchHexAside().catch(() => '') : '';
  const user = `${buildCanonicalFactAnchor()}\n\n${liveHexLine ? `${baseUser}\n${liveHexLine}` : baseUser}`;

  const pirateVoice = PIRATE_VOICES[Math.floor(Math.random() * PIRATE_VOICES.length)]!;
  const extraSpeaker =
    effectiveFormat === 1
      ? { label: 'SYSTEM', name: 'NIX/FM System', voice: SYSTEM_PA_VOICE, effect: 'system' as VoiceEffect }
      : effectiveFormat === 2
        ? { label: 'INTRUDER', name: 'Uninvited Engineer', voice: pirateVoice, effect: 'pirate' as VoiceEffect }
        : { label: 'LARRY', name: 'Larry', voice: cast.larryVoice, effect: 'clean' as VoiceEffect };

  let parsedItems: ScriptItem[] = [];
  let inventedName = extraSpeaker.name;
  const ALLOWED_CURSE_RE = /\b(damn\w*|shit\w*|hell|fuck\w*)\b/gi;
  const countCurses = (items: ScriptItem[]) =>
    items
      .filter((i): i is Extract<ScriptItem, { kind: 'turn' }> => i.kind === 'turn')
      .reduce((acc, t) => acc + (t.text.match(ALLOWED_CURSE_RE)?.length || 0), 0);
  const hasSciFiSlop = (items: ScriptItem[]) =>
    items
      .filter((i): i is Extract<ScriptItem, { kind: 'turn' }> => i.kind === 'turn')
      .some((t) => SCIFI_SLOP_RE.test(t.text));

  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptUser =
      attempt === 0
        ? user
        : `${user}\n\nIMPORTANT RETRY NOTE: Remove ALL fake sci-fi / Star Wars / neural net / sub-carrier clichés, stick 100% to REAL accurate engineering for "${effectiveScenario.title}", AND include 4 to 7 natural curses using ONLY damn, shit, hell, and fuck!`;
    const raw = await deps.ollamaChat(system, attemptUser, 1900);
    const res = parseTakeoverScript(
      raw,
      effectiveFormat,
      { host1: cast.host1, host2: cast.host2, extra: extraSpeaker },
      deps.scrubPrices,
    );
    const turnCount = res.items.filter((i) => i.kind === 'turn').length;
    if (turnCount >= 10) {
      parsedItems = res.items;
      inventedName = res.inventedExtraName;
      if (countCurses(parsedItems) >= 3 && !hasSciFiSlop(parsedItems)) break;
    }
  }

  if (parsedItems.filter((i) => i.kind === 'turn').length < 8) {
    throw new Error(`Takeover Format ${effectiveFormat} (${effectiveScenario.id}) generated too few dialogue turns`);
  }

  // Guarantee EVERY takeover has crisp, grounded studio/glitch SFX (6 to 9 cues, ZERO Star Wars lasers)
  parsedItems = ensureTakeoverSfx(parsedItems, 6, 9);

  // Run station-wide self-fact-check on takeover dialogue turns before TTS
  const takeoverTurnList = parsedItems
    .filter((i): i is Extract<ScriptItem, { kind: 'turn' }> => i.kind === 'turn')
    .map((t) => ({ speaker: t.speaker, name: t.name, text: t.text }));
  const takeoverFc = await factCheckScriptTurns({
    turns: takeoverTurnList,
    segmentType: `takeover-f${effectiveFormat}`,
    title: `${effectiveScenario.title}: ${topic.title}`,
    groundingContext: `TOPIC: ${topic.title}\nSCENARIO: ${effectiveScenario.title}\nFACTS:\n${(topic.facts || []).join('\n')}`,
    ollamaChat: deps.ollamaChat,
    stateDir: deps.stateDir,
  });
  let ti = 0;
  parsedItems = parsedItems.map((item) =>
    item.kind === 'turn' ? { ...item, text: takeoverFc.turns[ti++]!.text } : item,
  );

  const targetDir = opts.outDir || deps.queueDir;
  await mkdir(targetDir, { recursive: true });
  const outMp3 = join(targetDir, `${id}.mp3`);
  const artPromise = deps.generateArt
    ? deps
        .generateArt({
          segmentId: id,
          title: topic.title,
          subtitle: topic.subtitle,
          topicSummary: `${topic.title}: ${topic.angle || topic.subtitle}`,
          sourceUrl: topic.sourceUrl || 'https://nixfred.com',
          kind: 'talk',
        })
        .catch(() => null)
    : Promise.resolve(null);
  const [{ durationSec, timeline }, artRes] = await Promise.all([
    stitchTakeoverMp3(parsedItems, join(deps.tmpDir, id), outMp3, deps),
    artPromise,
  ]);

  const hosts: HostInfo[] = [
    { slot: 'host1', name: cast.host1.name, role: cast.host1.role, voice: cast.host1.voice },
    { slot: 'host2', name: cast.host2.name, role: cast.host2.role, voice: cast.host2.voice },
    {
      slot: 'announcer',
      name: effectiveFormat === 2 ? inventedName : extraSpeaker.name,
      role: effectiveFormat === 1 ? 'Station System' : effectiveFormat === 2 ? 'Studio Crasher' : 'Special Guest',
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
      effectiveFormat === 3
        ? `Special Guest Larry · ${cast.host1.name}, ${cast.host2.name} & Larry`
        : `${topic.subtitle} · ${cast.host1.name} & ${cast.host2.name}`,
    sourceUrl: topic.sourceUrl || 'https://nixfred.com',
    sourceLabel: topic.sourceLabel || 'NIX/FM Studio',
    durationSec: Number(durationSec.toFixed(1)),
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    ...(artRes
      ? {
          artUrl: artRes.artUrl,
          artRenderSec: artRes.renderSec,
          artModel: artRes.model,
          artStamp: artRes.stampLabel,
        }
      : {}),
    hosts,
    lines: timeline,
    takeover: {
      format: effectiveFormat,
      label: `${FORMAT_LABELS[effectiveFormat]} (${effectiveScenario.title})`,
      persona: effectiveFormat === 2 ? inventedName : effectiveFormat === 3 ? 'Larry' : cast.host2.name,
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
    format: effectiveFormat,
    label: `${FORMAT_LABELS[effectiveFormat]} — ${effectiveScenario.title}`,
    conceptSummary: midSample,
    keyNames: [effectiveScenario.id, effectiveFormat === 2 ? inventedName : effectiveFormat === 3 ? 'Larry' : cast.host2.name, topic.title].filter(Boolean),
  };

  await scheduler.recordCompleted(entry, opts.advanceSchedule !== false);

  const sfxCount = parsedItems.filter((i) => i.kind === 'sfx').length;
  const curseCount = countCurses(parsedItems);
  console.log(
    `[producer] built TAKEOVER Format ${format} (${FORMAT_LABELS[format]}) ${id} (${durationSec.toFixed(1)}s, ${timeline.length} turns, ${sfxCount} SFX, ${curseCount} curses, cast=${cast.host1.name}/${cast.host2.name}/${hosts[2]!.name})`,
  );

  return { meta, entry };
}
