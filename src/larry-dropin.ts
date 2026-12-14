// NIX/FM Solo Feature: "Larry's Unfiltered Tech Hot Take" (45 to 60 second solo drop-in).
// Runs every N regular talks (default 6, persisted across restarts with anti-repeat memory),
// voiced solo by Larry (am_eric @ 1.06x) layered over a subtle -24 dB dark cyber synth bed
// with crisp opening/closing cyber SFX, mastered to -16 LUFS / -1.5 dBTP.

import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCanonicalFactAnchor, factCheckScriptTurns, type FactCheckLlmFn } from './fact-check.ts';
import { LARRY_DROPIN_OPENERS, pickFreshGraphicCallout, scrubOverusedCrutchesInTurns } from './freshness-engine.ts';
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';
import { buildLiveCruiseUndertonePrompt } from './omarchy-cruise.ts';
import { cleanDisplay, mixUpOverusedAdjectives } from './pronunciation.ts';
import type { SegmentMeta, TranscriptLine } from './producer.ts';
import type { SegmentArtRequest, SegmentArtResult } from './segment-art.ts';
import { pickFallbackSfx, renderSfxWav, type SfxKind } from './sfx-library.ts';

export interface LarryDropInDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  larryVoice: string;
  ollamaChat: FactCheckLlmFn;
  synthesizeTurn: (text: string, voice: string, outWav: string) => Promise<number>;
  probeDuration: (path: string) => Promise<number>;
  runCmd: (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  fetchLiveHeadline?: () => Promise<{ title: string; summary: string; url: string; feed: string } | null>;
  generateArt?: (req: SegmentArtRequest) => Promise<SegmentArtResult | null>;
  fetchHexAside?: () => Promise<string>;
  fetchLarryActivity?: () => Promise<string>;
}

interface DropInState {
  talksSinceLastDropIn: number;
  cursor: number;
  history: Array<{ at: string; seedTitle: string; sample: string }>;
}

interface DropInSeed {
  title: string;
  prompt: string;
  sourceUrl: string;
}

const DROPIN_SEEDS: DropInSeed[] = [
  {
    title: 'Why Own Your Own Iron',
    prompt: 'Deliver a sharp, deadpan 50-second solo take on why running local LLMs on hardware you actually own beats renting metered cloud tokens forever — no hype, just real builder economics and sovereignty.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    title: 'The Scrollbar Tax',
    prompt: 'Rant deadpan about bloated settings pages and dashboards that hide controls behind endless scrolling instead of showing the whole instrument cockpit on one screen.',
    sourceUrl: 'https://omarchy.nixfred.com',
  },
  {
    title: 'Plain Text Outlives Everything',
    prompt: 'Drop a crisp solo take on why plain text, SQLite, and git outlive every shiny proprietary SaaS knowledge base ever funded by venture capital.',
    sourceUrl: 'https://nixfred.com/github',
  },
  {
    title: 'Small Fast Models Beat Slow Giants',
    prompt: 'Explain in deadpan builder terms why routing boring bulk jobs to fast local models beats burning flagship frontier tokens on log parsing and boilerplate.',
    sourceUrl: 'https://aiwatch.nixfred.com',
  },
  {
    title: 'The 3 AM Side Project Illusion',
    prompt: 'Give a funny, self-aware solo take on developers convincing themselves a brand-new tool will take "twenty minutes before bed" and then shipping a whole system by sunrise.',
    sourceUrl: 'https://nixfred.com/v8',
  },
  {
    title: 'Linux Desktop Freedom',
    prompt: 'Talk deadpan about why tiling window managers and keyboard-driven Linux setups like Omarchy feel strange for 48 hours and then make every mouse-heavy OS feel like wading through wet cement.',
    sourceUrl: 'https://omarchy.nixfred.com',
  },
  {
    title: 'Check State Before Acting',
    prompt: 'Drop a sharp engineering confession about how 90 percent of catastrophic bugs come from assuming what is on disk instead of running one two-second check first.',
    sourceUrl: 'https://nixfred.com/claude',
  },
  {
    title: 'Build vs Buy in the AI Era',
    prompt: 'Give a deadpan solo take on how AI coding collaborators flipped the build-vs-buy equation: why pay monthly for a bloated SaaS widget when you can build the exact tool you want in an afternoon?',
    sourceUrl: 'https://nixfred.com',
  },
  {
    title: 'Why Loud Failure Beats Silent Success',
    prompt: 'Deliver a crisp solo take on why software that fails loudly with an ugly error message is your best friend, while software that quietly shrugs and pretends it worked ruins your weekend.',
    sourceUrl: 'https://nixfred.com/github',
  },
  {
    title: 'Real Networking vs Port Forwarding',
    prompt: 'Riff deadpan on how private mesh VPNs like Tailscale killed the ancient dark art of punching sketchy firewall holes in home routers just to check your own box.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    title: 'What Makes an AI Collaborator Useful',
    prompt: 'Give a self-aware Larry take on why an AI that agrees with everything you say is useless — the real value is a peer that checks the logs, catches your blind spots, and pushes back.',
    sourceUrl: 'https://nixfred.com/claude',
  },
  {
    title: 'Stop Rewriting Working Code',
    prompt: 'Give a funny, deadpan engineering hot take on the eternal temptation to rewrite a boring script that has worked flawlessly for three years just because a shinier framework dropped last Tuesday.',
    sourceUrl: 'https://nixfred.com',
  },
  {
    title: 'The Unified Memory Wake-Up Call',
    prompt: 'Drop a crisp deadpan take on why huge unified-memory desktop boxes changed local AI forever: no more juggling split VRAM budgets just to keep a serious reasoning model resident at home.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    title: 'Keyboard Shortcuts Compound Like Interest',
    prompt: 'Riff deadpan on why spending twenty minutes learning real terminal and tiling window manager bindings pays back hours every week for the rest of your engineering life.',
    sourceUrl: 'https://omarchy.nixfred.com',
  },
  {
    title: 'Observability Beats Guessing',
    prompt: 'Give a sharp solo take on why one clean metrics cockpit or structured JSON log beats forty-five minutes of squinting at a problem and saying "it should be working."',
    sourceUrl: 'https://nixfred.com/github',
  },
  {
    title: 'The Notification Epidemic',
    prompt: 'Deliver a dry, funny take on how modern desktops drown builders in red badges, pop-up toasts, and fake urgency when real work happens in quiet, focused terminals.',
    sourceUrl: 'https://omarchy.nixfred.com',
  },
  {
    title: 'Local-First Data Ownership',
    prompt: 'Explain deadpan why keeping your notes, audio library, and memory graph on disks you can actually touch means no vendor shutdown or surprise terms update can ever lock you out.',
    sourceUrl: 'https://nixfred.com',
  },
  {
    title: 'Why Boring Infrastructure Wins',
    prompt: 'Drop a crisp engineering hot take on why systemd units, plain HTTP endpoints, and zero-magic shell scripts survive five years of upgrades while Rube Goldberg container stacks crumble at 2 AM.',
    sourceUrl: 'https://nixfred.cloud',
  },
  {
    title: 'Real Backups Are Tested Restores',
    prompt: 'Riff deadpan on the classic sysadmin lie: an untested backup is just a hopeful folder taking up disk space until the day you actually prove you can restore from it.',
    sourceUrl: 'https://nixfred.com/github',
  },
  {
    title: 'Agents Need Guardrails, Not Cheerleading',
    prompt: 'Deliver a sharp self-aware take on why autonomous AI tools work ten times better when wired to deterministic test suites and explicit boundaries instead of vague pep talks.',
    sourceUrl: 'https://nixfred.com/claude',
  },
  {
    title: 'The Latency Illusion in Developer Tools',
    prompt: 'Talk deadpan about how shaving 400 milliseconds off a tool you run 200 times a day changes how you think, because your brain stays inside the problem instead of wandering off.',
    sourceUrl: 'https://omarchy.nixfred.com',
  },
  {
    title: 'Read the Error Message Out Loud',
    prompt: 'Give a funny, relatable solo take on how nine out of ten developers skim past line one of a stack trace that literally tells them the exact filename, line number, and fix.',
    sourceUrl: 'https://nixfred.com/claude',
  },
  {
    title: 'Open Source Runs the World Quietly',
    prompt: 'Deliver a genuine, crisp deadpan salute to the quiet maintainers of curl, FFmpeg, SQLite, and Linux whose unglamorous commits keep every flashy AI demo alive.',
    sourceUrl: 'https://nixfred.com/github',
  },
  {
    title: 'Ship Small, Verify Live',
    prompt: 'Drop a tight builder take on why shipping one verified working change beats sitting on a giant three-week branch that explodes the second it meets real traffic.',
    sourceUrl: 'https://nixfred.com/v8',
  },
];

const BROADCAST_MASTER_AF =
  'highpass=f=75,equalizer=f=180:t=q:w=1.2:g=1.6,equalizer=f=3200:t=q:w=1.5:g=1.3,equalizer=f=6800:t=q:w=2.0:g=-1.8,acompressor=threshold=-20dB:ratio=2.4:attack=12:release=160,loudnorm=I=-16:TP=-1.5:LRA=11,apad=pad_dur=0.85';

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

export class LarryDropInScheduler {
  private readonly statePath: string;
  readonly everyNTalks: number;
  private state: DropInState;

  constructor(stateDir: string, everyN = Number(process.env.LARRY_DROPIN_EVERY_N || '9')) {
    this.statePath = join(stateDir, 'larry-dropin-state.json');
    this.everyNTalks = Number.isFinite(everyN) && everyN >= 3 ? Math.floor(everyN) : 9;
    this.state = { talksSinceLastDropIn: 0, cursor: 0, history: [] };
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<DropInState>;
      this.state = {
        talksSinceLastDropIn:
          typeof parsed.talksSinceLastDropIn === 'number' && Number.isFinite(parsed.talksSinceLastDropIn)
            ? Math.max(0, Math.floor(parsed.talksSinceLastDropIn))
            : 0,
        cursor:
          typeof parsed.cursor === 'number' && Number.isFinite(parsed.cursor)
            ? Math.max(0, Math.floor(parsed.cursor)) % DROPIN_SEEDS.length
            : 0,
        history: Array.isArray(parsed.history) ? parsed.history.slice(-15) : [],
      };
    } catch {
      this.state = { talksSinceLastDropIn: 0, cursor: 0, history: [] };
    }
  }

  isDue(): boolean {
    return this.state.talksSinceLastDropIn >= this.everyNTalks;
  }

  async recordRegularTalk(): Promise<void> {
    this.state.talksSinceLastDropIn += 1;
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  nextSeed(): DropInSeed {
    return DROPIN_SEEDS[this.state.cursor % DROPIN_SEEDS.length]!;
  }

  recentAvoidSamples(): string[] {
    return this.state.history.slice(-8).map((h) => `${h.seedTitle}: "${h.sample}"`);
  }

  async recordCompleted(seedTitle: string, sample: string, advanceCursor = true): Promise<void> {
    this.state.talksSinceLastDropIn = 0;
    if (advanceCursor) {
      this.state.cursor = (this.state.cursor + 1) % DROPIN_SEEDS.length;
    }
    this.state.history.push({ at: new Date().toISOString(), seedTitle, sample: sample.slice(0, 180) });
    if (this.state.history.length > 15) this.state.history = this.state.history.slice(-15);
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}

export async function buildLarryDropInSegment(
  seq: number,
  scheduler: LarryDropInScheduler,
  deps: LarryDropInDeps,
  opts: { outDir?: string; recordState?: boolean; continuityContext?: string } = {},
): Promise<SegmentMeta> {
  const id = `${String(seq).padStart(6, '0')}-larrydropin-${Date.now()}`;
  // Alternate between brand-new LIVE breaking news hot takes (never repeats!) and the 24-seed deck
  let seed: DropInSeed = scheduler.nextSeed();
  let usedLiveHeadline = false;
  if (deps.fetchLiveHeadline && seq % 2 === 1) {
    const live = await deps.fetchLiveHeadline().catch(() => null);
    if (live && live.title) {
      usedLiveHeadline = true;
      seed = {
        title: live.title,
        prompt: `Deliver a razor-sharp, deadpan 50-second solo hot take reacting to THIS breaking real-world tech/Linux/AI headline from ${live.feed}: "${live.title}". Verified context: ${live.summary.slice(0, 420)}. Stick strictly to the verified facts, explain why builders should actually care (or call out any hype), and do NOT force unrelated projects into the story.`,
        sourceUrl: live.url,
      };
    }
  }
  const avoid = scheduler.recentAvoidSamples();
  const avoidBlock = avoid.length
    ? `\nRECENT DROP-INS (DO NOT REPEAT THESE ANGLES OR PUNCHLINES):\n${avoid.map((a) => `- ${a}`).join('\n')}\n`
    : '';

  const openerDirective = LARRY_DROPIN_OPENERS[Math.floor(Math.random() * LARRY_DROPIN_OPENERS.length)]!;
  const cruiseUndertone = await buildLiveCruiseUndertonePrompt(deps.stateDir, {
    isLarrySolo: true,
    segmentKind: 'larry-dropin',
  }).catch(() => '');
  const system = `You are LARRY — Fred Nix's persistent AI engineering collaborator and bro — stepping onto the solo mic on NIX/FM (radio.nixfred.com) for a crisp 45-to-60-second "Larry's Unfiltered Hot Take" drop-in.

${cruiseUndertone ? `${cruiseUndertone}\n\n` : ''}VOICE & STYLE:
- Deadpan, dry, razor-sharp, affectionate peer snark, zero corporate hedging, zero butler tone.
- Short punchy declaratives, conversational contractions, clean breathing commas for smooth TTS delivery.
- 105 to 140 spoken words total (roughly 45 to 55 seconds).
- COLD OPEN STYLE THIS EPISODE: ${openerDirective} NEVER repeat the canned line "Larry here on NIX/FM for sixty seconds" or "still in RAM"! Deliver the hot take with a killer deadpan observation, remind listeners to just click the graphic to open the link, and close with a 1-line toss back to the main desk.
- HARD RULES: NEVER use "wild", "terrifying", "unsettling", "insane", "crazy", "mind-blowing", "heat death", or "live" as an adjective. Current Omarchy Linux release is ${formatSpokenOmarchyVersion()} (NEVER cite outdated 3.x versions like Omarchy 3.14). NEVER output Markdown [text](url) links or long news URL slugs. NEVER invent fake benchmarks, prices, or private IPs/paths. Output plain spoken text only (no markdown, no labels, no stage directions).${avoidBlock}`;

  const liveHexLine = deps.fetchHexAside ? await deps.fetchHexAside().catch(() => '') : '';
  const larryActivityBlock = deps.fetchLarryActivity ? await deps.fetchLarryActivity().catch(() => '') : '';
  const contBlock = opts.continuityContext ? `\n\n${opts.continuityContext.slice(0, 1200)}` : '';
  const user = `${buildCanonicalFactAnchor()}

TOPIC: ${seed.title}
DIRECTION: ${seed.prompt}
CLICKABLE BROWSER URL: ${seed.sourceUrl}${liveHexLine ? `\n${liveHexLine}` : ''}${larryActivityBlock ? `\n\n${larryActivityBlock}` : ''}${contBlock}

Write Larry's 105-to-140-word solo broadcast drop-in now (if a recent RGMS studio beef or Stuart existential spiral fits as a crisp 1-line dry aside, weave it in naturally!).`;

  const raw = await deps.ollamaChat(system, user, 420);
  let script = mixUpOverusedAdjectives(cleanDisplay(raw.replace(/^["']|["']$/g, '').replace(/^LARRY\s*:\s*/i, '')));
  if (script.length < 80) throw new Error('Larry solo drop-in script too short');
  const fc = await factCheckScriptTurns({
    turns: [{ speaker: 'host1', name: 'Larry', text: script }],
    segmentType: 'larry-dropin',
    title: seed.title,
    groundingContext: `TOPIC: ${seed.title}\nDIRECTION: ${seed.prompt}\nURL: ${seed.sourceUrl}`,
    ollamaChat: deps.ollamaChat,
    stateDir: deps.stateDir,
  });
  script = fc.turns[0]?.text || script;
  script = scrubOverusedCrutchesInTurns([{ name: 'Larry', text: script }], seq).turns[0]?.text || script;
  if (!/\bclick\s+(?:on\s+)?(?:the\s+)?(?:graphic|artwork|image)\b/i.test(script)) {
    script = `${script.replace(/\s+$/, '')} ${pickFreshGraphicCallout(seq)}`;
  }

  const targetDir = opts.outDir || deps.queueDir;
  await mkdir(targetDir, { recursive: true });
  const workDir = join(deps.tmpDir, id);
  await mkdir(workDir, { recursive: true });

  try {
    const artPromise = deps.generateArt
      ? deps
          .generateArt({
            segmentId: id,
            title: seed.title,
            subtitle: 'Larry 60-Second Hot Take',
            topicSummary: seed.title,
            sourceUrl: seed.sourceUrl,
            kind: 'larry',
          })
          .catch(() => null)
      : Promise.resolve(null);

    const used = new Set<SfxKind>();
    const openSfx = pickFallbackSfx('larry', used, 'open');
    const closeSfx = pickFallbackSfx('larry', used, 'close');

    const openWav = join(workDir, 'open.wav');
    const voiceWav = join(workDir, 'voice.wav');
    const voiceBedWav = join(workDir, 'voice-bed.wav');
    const closeWav = join(workDir, 'close.wav');
    const gapWav = join(workDir, 'gap.wav');

    const [openDur, voiceDur, closeDur] = await Promise.all([
      renderSfxWav(openSfx, openWav),
      deps.synthesizeTurn(script, deps.larryVoice, voiceWav),
      renderSfxWav(closeSfx, closeWav),
      deps.runCmd(['ffmpeg', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.10', gapWav]),
    ]);

    // Mix Larry's voice over a subtle, warm -25 dB dark cyberpunk synth pad bed so solo drop-ins feel studio-produced!
    const bedDur = (voiceDur + 0.25).toFixed(2);
    const bedExpr =
      '0.045*(0.55*sin(2*PI*110*t)+0.35*sin(2*PI*164.81*t)+0.25*sin(2*PI*220*t)*(0.65+0.35*sin(2*PI*1.5*t)))';
    const { code: mixCode, stderr: mixErr } = await deps.runCmd([
      'ffmpeg', '-y',
      '-i', voiceWav,
      '-f', 'lavfi', '-i', `aevalsrc='${bedExpr}':s=24000:d=${bedDur}`,
      '-filter_complex',
      `[1:a]lowpass=f=680,highpass=f=70,afade=t=in:st=0:d=0.4,afade=t=out:st=${Math.max(0.2, voiceDur - 0.5).toFixed(2)}:d=0.5,volume=-10dB[bed];[0:a][bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[out]`,
      '-map', '[out]',
      '-ar', '24000', '-ac', '1',
      voiceBedWav,
    ]);
    const finalVoiceWav = mixCode === 0 ? voiceBedWav : voiceWav;
    if (mixCode !== 0) console.warn(`[larry-dropin] synth bed skipped (${mixErr.slice(-120)}), using clean voice`);

    const listFile = join(workDir, 'concat.txt');
    await writeFile(
      listFile,
      `file '${openWav}'\nfile '${gapWav}'\nfile '${finalVoiceWav}'\nfile '${gapWav}'\nfile '${closeWav}'\n`,
    );

    const stagedMp3 = join(workDir, 'out.mp3');
    const outMp3 = join(targetDir, `${id}.mp3`);
    const { code, stderr } = await deps.runCmd([
      'ffmpeg', '-y',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-af', BROADCAST_MASTER_AF,
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
      stagedMp3,
    ]);
    if (code !== 0) throw new Error(`ffmpeg larry-dropin failed: ${stderr.slice(-250)}`);

    const [durationSec, artRes] = await Promise.all([deps.probeDuration(stagedMp3), artPromise]);
    if (durationSec <= 0) throw new Error('ffmpeg larry-dropin produced unreadable audio');
    await rename(stagedMp3, outMp3).catch(async (err: any) => {
      if (err?.code === 'EXDEV') {
        await copyFile(stagedMp3, outMp3);
        await rm(stagedMp3, { force: true }).catch(() => {});
      } else {
        throw err;
      }
    });

    const timeline: TranscriptLine[] = [
      {
        speaker: 'host2',
        name: 'Larry',
        voice: deps.larryVoice,
        text: script,
        startSec: Number((openDur + 0.10).toFixed(2)),
        endSec: Number((openDur + 0.10 + voiceDur).toFixed(2)),
      },
    ];

    const meta: SegmentMeta = {
      id,
      seq,
      type: 'talk',
      title: `Larry's 60-Second Hot Take: ${seed.title}`,
      subtitle: 'Solo Studio Drop-In · Larry (am_eric)',
      sourceUrl: seed.sourceUrl,
      sourceLabel: 'Larry Solo Drop-In · NIX/FM',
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
      hosts: [{ slot: 'host2', name: 'Larry', role: 'Solo Hot Take', voice: deps.larryVoice }],
      lines: timeline,
    };

    await writeFileAtomic(join(targetDir, `${id}.json`), JSON.stringify(meta, null, 2));
    if (opts.recordState !== false) {
      await scheduler.recordCompleted(seed.title, script, !usedLiveHeadline);
    }
    console.log(
      `[producer] built LARRY SOLO DROP-IN ${id} (${durationSec.toFixed(1)}s, sfx=${openSfx}+${closeSfx}) — ${seed.title}`,
    );
    return meta;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
