import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  capGimmickDialogue,
  GimmickEngine,
  parseGimmickDialogue,
  parseGimmickJsonCandidates,
  scrubGimmickMetaAnnouncements,
  WAVE_1_GIMMICKS,
} from './gimmick-engine.ts';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe('GimmickEngine (Self-Regenerating 10-Gimmick Deck)', () => {
  test('deals all 10 Wave 1 gimmicks without repeats and auto-generates Wave 2 via LLM on #10 completion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-gimmick-'));
    tmpDirs.push(dir);
    const engine = new GimmickEngine(dir, 3);
    await engine.load();

    expect(WAVE_1_GIMMICKS.length).toBe(10);
    expect(engine.isDue()).toBe(false);
    await engine.recordOtherTalk();
    await engine.recordOtherTalk();
    expect(engine.isDue()).toBe(false);
    await engine.recordOtherTalk();
    expect(engine.isDue()).toBe(true);

    const distinctMockTitles = [
      'The Rogue Cron Job Auction House',
      'Terminal Color Scheme Therapy Session',
      'Midnight DNS Cache Seance',
      'ZFS Pool Naming Olympics',
      'Keyboard Switch Decibel Court Martial',
      'Reverse Proxy Confession Hour',
      'Legacy Bash One-Liner Roast Battle',
      'Kernel Panic Haiku Slam',
      'USB-C Dongle Swap Meet',
      'Broken Systemd Timer Murder Mystery',
    ];
    let llmRolloverCalls = 0;
    const mockLlm = async (_sys: string, usr: string) => {
      llmRolloverCalls += 1;
      // Confirm all Wave 1 retired titles were passed as forbidden history
      expect(usr).toContain('PREVIOUSLY AIRED GIMMICKS');
      const wave2 = [
        {
          title: WAVE_1_GIMMICKS[0]!.title, // Duplicate should be auto-rejected!
          tagline: 'dup',
          format: 'comedy-bit',
          premise: 'Duplicate gimmick premise that must be filtered out automatically by Jaccard similarity.',
          twist: 'Should never be accepted into Wave 2.',
        },
        {
          title: 'Quantum Laser Heat Death Show', // Banned sci-fi/cliché should be auto-rejected!
          tagline: 'banned',
          format: 'comedy-bit',
          premise: 'Banned sci-fi laser heat death premise that must be rejected cleanly by validator.',
          twist: 'Should never pass validation.',
        },
        ...distinctMockTitles.map((title, i) => ({
          title,
          tagline: `Fresh chaos #${i + 1}`,
          format: 'comedy-bit',
          premise: `A totally fresh grounded studio comedy premise about ${title} with real Linux engineering receipts and host rivalry.`,
          twist: `Halfway through ${title} another host bursts in with contradictory logs.`,
          realTechAnchors: 'journalctl, systemd, TCP sockets',
          callbackSeed: `Hosts tease each other about ${title}`,
          artCue: `Neon Atlanta broadcast desk for ${title}`,
        })),
      ];
      return JSON.stringify(wave2);
    };

    const airedIds = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const g = await engine.nextGimmick({ llmChat: mockLlm });
      expect(g.wave).toBe(1);
      expect(airedIds.has(g.id)).toBe(false);
      airedIds.add(g.id);
      await engine.markAired(g, ['Devon', 'Vera'], { llmChat: mockLlm });
    }

    // On #10 completion, Wave 2 must have been automatically generated!
    expect(airedIds.size).toBe(10);
    expect(llmRolloverCalls).toBe(1);
    const st = engine.getStatus();
    expect(st.wave).toBe(2);
    expect(st.remainingInWave).toBe(10);
    expect(st.totalAired).toBe(10);
    expect(st.nextUp).toEqual(distinctMockTitles);
    expect(st.nextUp.some((t) => /heat death|quantum/i.test(t))).toBe(false);
  });

  test('falls back cleanly to Wave 2 reserve when LLM is unavailable at wave rollover', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-gimmick-fb-'));
    tmpDirs.push(dir);
    const engine = new GimmickEngine(dir, 2);
    await engine.load();

    const failingLlm = async () => {
      throw new Error('Ollama busy');
    };
    for (let i = 0; i < 10; i++) {
      const g = await engine.nextGimmick({ llmChat: failingLlm });
      await engine.markAired(g, ['Stuart', 'Anna'], { llmChat: failingLlm });
    }

    const st = engine.getStatus();
    expect(st.wave).toBe(2);
    expect(st.remainingInWave).toBe(10);
    expect(st.nextUp.length).toBe(10);
    // Zero overlap with Wave 1 titles
    const w1Set = new Set(WAVE_1_GIMMICKS.map((g) => g.title));
    for (const title of st.nextUp) {
      expect(w1Set.has(title)).toBe(false);
    }
  });

  test('parseGimmickDialogue handles bold headers, bracketed prefixes, numbered lines, next-line bodies, and SFX', () => {
    const raw = [
      '**NORA:**',
      'Look behind Rack 2, Devon — port fourteen is blinking amber right now!',
      '[SFX:KEY_CLACK]',
      '[DEVON:] Touch that cable and you are banned from the switch closet!',
      '3. **Nora (Detective):** I already ran lldpctl and you are sweating.',
      'Devon: That is purely thermal exhaust from the UPS.',
    ].join('\n');
    const items = parseGimmickDialogue(raw, 'Nora', 'Devon');
    const turns = items.filter((i) => i.kind === 'speech');
    const sfxs = items.filter((i) => i.kind === 'sfx');
    expect(turns.length).toBe(4);
    expect(sfxs.length).toBe(1);
    expect(turns[0]?.name).toBe('Nora');
    expect(turns[1]?.name).toBe('Devon');
    expect(turns[2]?.name).toBe('Nora');
    expect(turns[3]?.name).toBe('Devon');
  });

  test('capGimmickDialogue clamps runaway 76-turn scripts to <=18 turns while preserving opening AND closing outro', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 76; i++) {
      const host = i % 2 === 1 ? 'Devon' : 'Anna';
      if (i === 10 || i === 40) lines.push('[SFX:BUZZER_WRONG]');
      if (i === 76) {
        lines.push(`${host}: Wrap it up! Click the graphic to open the link, it's easy, and here comes Omarchy Radio!`);
      } else {
        lines.push(`${host}: Turn number ${i} roasting the cursed pull request and bad variable names in production.`);
      }
    }
    const parsed = parseGimmickDialogue(lines.join('\n'), 'Devon', 'Anna');
    expect(parsed.filter((x) => x.kind === 'speech').length).toBe(76);

    const capped = capGimmickDialogue(parsed, 18, 580);
    const speech = capped.filter((x) => x.kind === 'speech');
    expect(speech.length).toBeLessThanOrEqual(18);
    expect(speech.length).toBeGreaterThanOrEqual(10);
    // Opening turn and closing outro turn are both preserved!
    expect(speech[0]?.text).toContain('Turn number 1');
    expect(speech[speech.length - 1]?.text).toContain('Click the graphic to open the link');
  });

  test('scrubGimmickMetaAnnouncements strips meta gimmick intros so hosts jump straight into the bit', () => {
    expect(
      scrubGimmickMetaAnnouncements(
        'Hold everything Atlanta, it is NIX/FM Gimmick Time! Court is now in session for Devon.',
      ),
    ).toBe('Court is now in session for Devon.');

    expect(
      scrubGimmickMetaAnnouncements('Here comes a gimmick! Step right up to the terminal.'),
    ).toBe('Step right up to the terminal.');

    expect(
      scrubGimmickMetaAnnouncements("So we're here for another one of Fred's gimmes, right? Hand over your dotfiles."),
    ).toBe('Hand over your dotfiles.');

    expect(
      scrubGimmickMetaAnnouncements('NIX/FM Gimmick (W3 #10): Your container broke staging again.'),
    ).toBe('Your container broke staging again.');
  });

  test('parseGimmickJsonCandidates salvages valid objects when one sibling has malformed JSON', () => {
    const brokenArray = `[
      {"title":"The Kernel Panic Trivia Bowl","tagline":"Live panic","format":"quiz-show","premise":"Hosts quiz each other on real Linux kernel panic stack traces and dmesg clues.","twist":"One trace turns out to be from their own booth router."},
      {"title":"Broken Entry" missingColon "oops"},
      {"title":"Dotfile Speed Audit","tagline":"Clean configs","format":"speedrun-showdown","premise":"Hosts race to spot subtle bashrc and zshrc latency traps live on the air.","twist":"The slowest config belongs to whoever suggested the race."}
    ]`;
    const salvaged = parseGimmickJsonCandidates(brokenArray);
    expect(salvaged.length).toBe(2);
    expect(salvaged[0]?.title).toBe('The Kernel Panic Trivia Bowl');
    expect(salvaged[1]?.title).toBe('Dotfile Speed Audit');
  });

  test('upgradeRematchDeckIfNeeded replaces un-aired Reserve Rematches in-place while preserving already-aired slots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-gimmick-heal-'));
    tmpDirs.push(dir);
    const engine = new GimmickEngine(dir, 2);
    await engine.load();

    // Force a rematch wave fallback by running through Wave 1 & Wave 2 with an offline LLM
    const failing = async () => {
      throw new Error('offline');
    };
    for (let i = 0; i < 20; i++) {
      const g = await engine.nextGimmick({ llmChat: failing });
      await engine.markAired(g, ['Stuart', 'Anna'], { llmChat: failing });
    }
    const beforeHeal = engine.getStatus();
    expect(beforeHeal.wave).toBe(3);
    expect(beforeHeal.nextUp.filter((t) => /rematch/i.test(t)).length).toBe(10);

    // Air 2 rematch slots first so we verify aired slots stay preserved
    const a1 = await engine.nextGimmick();
    await engine.markAired(a1, ['Devon', 'Nora']);
    const a2 = await engine.nextGimmick();
    await engine.markAired(a2, ['Devon', 'Nora']);

    // Now supply a healthy LLM that returns 8 genuinely distinct fresh titles
    const freshTitles = [
      'The Phantom Cron Job Auction',
      'Wayland Clipboard Court Martial',
      'NVMe SMART Attribute Poker Night',
      'Systemd Unit File Haiku Slam',
      'BGP Route Flap Bingo Hall',
      'Mechanical Keycap Acoustic Tribunal',
      'Swap Partition Confessional Hour',
      'SSH Config Alias Roast Battle',
    ];
    const freshLlm = async () =>
      JSON.stringify(
        freshTitles.map((title, idx) => ({
          title,
          tagline: `Original chaos ${idx + 1}`,
          format: 'comedy-bit',
          premise: `Hosts compete in ${title} with live Linux homelab telemetry receipts and studio rivalry.`,
          twist: `Midway through ${title}, the studio switch alerts everyone.`,
        })),
      );
    const replaced = await engine.upgradeRematchDeckIfNeeded(freshLlm);
    expect(replaced).toBe(8);
    const afterHeal = engine.getStatus();
    expect(afterHeal.wave).toBe(3);
    expect(afterHeal.remainingInWave).toBe(8);
    expect(afterHeal.nextUp.filter((t) => /rematch/i.test(t)).length).toBe(0);
  });

  test('recordFailed resets talksSinceLast so a render throw never latches isDue permanently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-gimmick-fail-'));
    tmpDirs.push(dir);
    const engine = new GimmickEngine(dir, 2);
    await engine.load();
    await engine.recordOtherTalk();
    await engine.recordOtherTalk();
    expect(engine.isDue()).toBe(true);
    await engine.recordFailed();
    expect(engine.isDue()).toBe(false);
  });
});
