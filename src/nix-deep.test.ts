import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getSubseaPatrolClockContext,
  HYDROPHONE_LARRY_AF,
  LARRY_BARGE_GRIEVANCES,
  NixDeepScheduler,
  parseSubScript,
  pickLarryBargeGrievance,
  renderSubseaSfxWav,
  SUB_ARCS,
  SUB_EPISODES,
  SUB_MODULES,
  SUB_SECTORS,
} from './nix-deep.ts';
import { SUB_PREMIERE_SCRIPTS, type SubseaSfxKind } from './nix-deep-premiere.ts';
import {
  extractSeasonEpisodeCode,
  getActiveSeasonMeta,
  getActiveSeasonNumber,
  isSeason3DeepEnabled,
} from './season-engine.ts';
import {
  buildDeterministicPrompt,
  isSpaceStationArtThemeActive,
  isSubmarineArtThemeActive,
  pickSubmarineCameraShot,
  shouldScrapeSourceArt,
  SUBMARINE_CAMERA_SHOTS,
} from './segment-art.ts';

describe('NIX/FM Season Engine & Season 3 NIX-DEEP 1 Submarine Suite', () => {
  test('Season Engine defaults to Season 2 and switches cleanly to Season 3 via NIXFM_ACTIVE_SEASON=3', () => {
    expect(getActiveSeasonNumber({})).toBe(2);
    expect(getActiveSeasonMeta({}).name).toBe('STATION NIX-1');
    expect(isSeason3DeepEnabled({})).toBe(false);

    const s3Env = { NIXFM_ACTIVE_SEASON: '3' };
    expect(getActiveSeasonNumber(s3Env)).toBe(3);
    expect(isSeason3DeepEnabled(s3Env)).toBe(true);
    const meta = getActiveSeasonMeta(s3Env);
    expect(meta.name).toBe('NIX-DEEP 1');
    expect(meta.codePrefix).toBe('ND');
    expect(meta.badgePrefix).toBe('S3');
    expect(meta.blueprintPath).toBe('/sub');
    expect(meta.ogImagePath).toBe('/v2/og-nix-deep-1.jpg');
    expect(meta.pollTargetSeason).toBe(4);
    expect(meta.pollCandidates.map((c) => c.id)).toEqual(['train', 'vault', 'polar']);

    expect(extractSeasonEpisodeCode('000123-sub-nd-007-179765')).toBe('ND-007');
    expect(extractSeasonEpisodeCode('000123-station-nx-424-179765')).toBe('NX-424');
  });

  test('data/nix-deep-500.json contains 500 unique submarine episodes with zero cross-season leaks', () => {
    expect(SUB_EPISODES).toHaveLength(500);
    expect(SUB_MODULES).toHaveLength(6);
    expect(SUB_SECTORS).toHaveLength(16);
    expect(SUB_ARCS).toHaveLength(10);

    const ids = new Set(SUB_EPISODES.map((e) => e.id));
    const titles = new Set(SUB_EPISODES.map((e) => e.title));
    const hooks = new Set(SUB_EPISODES.map((e) => e.openingHook));
    expect(ids.size).toBe(500);
    expect(titles.size).toBe(500);
    expect(hooks.size).toBe(500);

    for (const ep of SUB_EPISODES) {
      expect(ep.includesFred).toBe(true);
      expect(ep.saveToLibrary).toBe(ep.epNum <= 10);
      expect(ep.handWritten).toBe(ep.epNum <= 10);
      // ND-001 is the intentional Station NIX-1 emergency bailout bridge; ND-002..ND-500 must have zero orbit/cruise leaks.
      if (ep.epNum > 1) {
        const blob = JSON.stringify(ep);
        expect(blob).not.toMatch(/Station NIX-1|Low Earth Orbit|SS Omarchy|Quindar|Cupola/i);
      }
    }
  });

  test('all 10 hand-written NIX-DEEP 1 Premiere scripts (ND-001..ND-010) satisfy standing laws', () => {
    for (let n = 1; n <= 10; n++) {
      const p = SUB_PREMIERE_SCRIPTS[n];
      expect(p).toBeDefined();
      expect(p!.code).toBe(`ND-${String(n).padStart(3, '0')}`);
      const turns = p!.items.filter((i): i is Extract<typeof i, { kind: 'turn' }> => i.kind === 'turn');
      expect(turns.length).toBeGreaterThanOrEqual(6);
      expect(turns.some((t) => t.host === 'fred')).toBe(true);
      expect(turns.some((t) => t.host === 'larry')).toBe(true);
      const fullText = turns.map((t) => t.text).join(' ');
      expect(fullText).toContain('NixFM.com');
      expect(fullText).not.toContain('radio.nixfred.com');
      expect(fullText).not.toMatch(/[—–]/);
      expect(fullText).not.toMatch(/\((?:two second delay|1\.8s delay|beep|ping)\)/i);
      for (const ft of turns.filter((t) => t.host === 'fred')) {
        expect(ft.text).not.toMatch(/\b(?:fuck|shit|damn|hell|crap|bitch|asshole|bastard)\b/i);
      }
    }
  });

  test('NixDeepScheduler enforces strict sequential 1..10 premiere order and 24 fresh Larry grievances', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nix-deep-test-'));
    try {
      const sched = new NixDeepScheduler(dir);
      await sched.load();
      for (let n = 1; n <= 10; n++) {
        const { episode } = sched.peekNextEpisode(new Date('2026-12-19T12:00:00Z'), ['Atlanta', 'Lisbon']);
        expect(episode.epNum).toBe(n);
        expect(episode.code).toBe(`ND-${String(n).padStart(3, '0')}`);
        await sched.recordCompleted(episode.id, true, ['Stuart']);
      }
      const afterPrem = sched.peekNextEpisode(new Date('2026-12-19T12:00:00Z'));
      expect(afterPrem.episode.epNum).toBeGreaterThan(10);
      expect(LARRY_BARGE_GRIEVANCES.length).toBe(24);
      expect(pickLarryBargeGrievance(11, 1)).not.toBe(pickLarryBargeGrievance(12, 1));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Subsea patrol clock & 16-shot submarine MOSS-Image prompts lock out orbit/cruise art', () => {
    const clk = getSubseaPatrolClockContext(new Date('2026-12-19T05:15:00Z'), ['Atlanta', 'Tokyo']);
    expect(clk.depthFeet).toBeGreaterThanOrEqual(6400);
    expect(clk.pressurePsi).toBeGreaterThan(2500);
    expect(clk.liveCityShoutout).toContain('Atlanta');

    const s3Env = { NIXFM_ACTIVE_SEASON: '3' };
    expect(isSubmarineArtThemeActive(s3Env)).toBe(true);
    expect(isSpaceStationArtThemeActive(s3Env)).toBe(false);
    expect(shouldScrapeSourceArt({ sourceUrl: 'https://example.com', kind: 'talk' }, s3Env)).toBe(false);
    expect(SUBMARINE_CAMERA_SHOTS).toHaveLength(16);

    const shotIds = new Set<string>();
    for (let i = 1; i <= 32; i += 2) {
      shotIds.add(pickSubmarineCameraShot(`${String(i).padStart(6, '0')}-sub-nd-001`).id);
    }
    expect(shotIds.size).toBe(16);

    const prompt = buildDeterministicPrompt(
      { segmentId: '000001-sub-nd-001', title: 'Live at the Azores Auction', kind: 'sub' },
      s3Env,
    );
    expect(prompt).toContain('NIX-DEEP 1');
    expect(prompt).not.toMatch(/Station NIX-1|SS Omarchy/i);
  });

  test('parseSubScript preserves wrapped multi-line turns and TAG:\\nbody lines without truncating endings', () => {
    const slots = [
      { tag: 'FRED', speaker: 'host2' as const, name: 'Fred', role: 'Captain', voice: 'fred_elevenlabs', diveHelmet: false, hydrophoneLarry: false },
      { tag: 'CLAIRE', speaker: 'host1' as const, name: 'Claire', role: 'Security', voice: 'fantine', diveHelmet: false, hydrophoneLarry: false },
    ];
    const raw = [
      'CLAIRE: Undocking complete, hatch relocked, and Marcus listing is blocked.',
      'Back to real builder radio at NixFM.com!',
      'FRED:',
      'Stay tuned for more deep sea engineering right here at NixFM.com.',
    ].join('\n');
    const parsed = parseSubScript(raw, slots);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.text).toContain('Back to real builder radio at NixFM.com!');
    expect(parsed[1]!.name).toBe('Fred');
    expect(parsed[1]!.text).toContain('deep sea engineering right here at NixFM.com.');
  });

  test('all 12 submarine FFmpeg DSP cues synthesize non-zero WAV audio cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nix-deep-sfx-'));
    const runCmd = async (cmd: string[]) => {
      const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      return { code, stdout, stderr };
    };
    const cues: SubseaSfxKind[] = [
      'SONAR_PING',
      'DIVE_KLAXON',
      'HULL_CREAK',
      'TORPEDO_LAUNCH',
      'BALLAST_FLOOD',
      'WHALE_SONG',
      'PIPE_DRIP',
      'PERISCOPE_WHINE',
      'UMBILICAL_TWANG',
      'REPEATER_THREE_CLICK',
      'ESCAPE_HATCH_KNOCK',
      'EMERGENCY_BLOW',
    ];
    try {
      for (const c of cues) {
        const out = join(dir, `${c.toLowerCase()}.wav`);
        const dur = await renderSubseaSfxWav(c, out, runCmd);
        expect(dur).toBeGreaterThan(0.5);
      }

      // Prove Hydrophone Larry loudness matches studio host leveling within <= 1.2 LUFS (was -7 dB too quiet!)
      const rawVoice = join(dir, 'raw-voice.wav');
      const studioOut = join(dir, 'studio-out.wav');
      const larryOut = join(dir, 'larry-out.wav');
      await runCmd([
        'ffmpeg', '-y', '-v', 'error', '-f', 'lavfi',
        '-i', "aevalsrc='0.22*sin(2*PI*220*t)+0.16*sin(2*PI*660*t)+0.12*sin(2*PI*1450*t)':s=44100:d=4.0",
        '-c:a', 'pcm_s16le', rawVoice,
      ]);
      await runCmd([
        'ffmpeg', '-y', '-v', 'error', '-i', rawVoice,
        '-af', 'highpass=f=85,pan=stereo|c0=0.54*c0|c1=0.46*c0,loudnorm=I=-16.5:TP=-1.8:LRA=6,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo',
        studioOut,
      ]);
      await runCmd([
        'ffmpeg', '-y', '-v', 'error', '-i', rawVoice,
        '-af', `${HYDROPHONE_LARRY_AF},pan=stereo|c0=0.50*c0|c1=0.50*c0,loudnorm=I=-16.0:TP=-1.8:LRA=6,aresample=44100,aformat=sample_fmts=s16:channel_layouts=stereo`,
        larryOut,
      ]);
      const measure = async (f: string) => {
        const r = await runCmd(['ffmpeg', '-hide_banner', '-nostats', '-i', f, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
        const m = /"input_i"\s*:\s*"([^"]+)"/.exec(r.stderr);
        return Number(m?.[1] || NaN);
      };
      const studioLufs = await measure(studioOut);
      const larryLufs = await measure(larryOut);
      expect(Number.isFinite(studioLufs)).toBe(true);
      expect(Number.isFinite(larryLufs)).toBe(true);
      expect(Math.abs(larryLufs - studioLufs)).toBeLessThanOrEqual(1.2);
      expect(larryLufs).toBeGreaterThanOrEqual(-17.2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
