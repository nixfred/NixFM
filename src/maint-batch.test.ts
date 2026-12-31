import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { stationHasHeadroom } from './maint-llm.ts';
import {
  compactSegmentForAudit,
  completeOnCpu,
  cpuReviewInput,
  parseCpuReview,
  reviewJobs,
  type CallTimingRecord,
  type StagedMaintBundle,
  computeTelemetrySummary,
  extractJsonBlock,
  isColabCapacityError,
  isColabSlotSafeToStart,
  readReview,
  reviewOutcome,
  runReviewWithWarmRetry,
  packSegmentsWithinBudget,
  parseBatchArgs,
  renderMaintDossierHtml,
  verifyManualReview,
} from '../scripts/maint-batch.ts';

describe('NIX/FM off-peak Colab maintenance batch helpers', () => {
  test('parseBatchArgs enforces bounds and handles ssh/local/dry-run flags', () => {
    const def = parseBatchArgs([], new Date('2026-12-19T03:30:00'));
    expect(def.segments).toBe(160);
    expect(def.localMode).toBe(false);
    expect(def.pushVm).toBe(true);
    expect(def.outPath).toContain('nixfm-maint-20261219-0330.html');

    const custom = parseBatchArgs(['--segments', '999', '--local', '--dry-run', '--backend', 'hex', '--model', 'gemma4:26b-a4b-it-qat']);
    expect(custom.segments).toBe(300);
    expect(custom.localMode).toBe(true);
    expect(custom.pushVm).toBe(false);
    expect(custom.dryRun).toBe(true);
    expect(custom.backend).toBe('hex');
    expect(custom.model).toBe('gemma4:26b-a4b-it-qat');
    expect(() => parseBatchArgs(['--backend', 'invalid'])).toThrow();
  });

  test('replay fixes the UTC cutoff without changing ordinary scheduled runs', () => {
    expect(parseBatchArgs([]).asOf).toBeUndefined();
    expect(parseBatchArgs(['--as-of', '2026-12-24T08:30:00Z']).asOf).toBe('2026-12-24T08:30:00.000Z');
    expect(() => parseBatchArgs(['--as-of', 'today'])).toThrow();
    expect(() => parseBatchArgs(['--as-of'])).toThrow();
  });

  test('manual import requires a fixed window, three reviews and the exact ordered transcripts', () => {
    const asOf = '2025-01-01T12:00:00.000Z';
    expect(() => parseBatchArgs(['--manual-review'])).toThrow();
    expect(() => parseBatchArgs(['--manual-review=review.json', '--as-of', asOf])).toThrow();
    expect(() => parseBatchArgs(['--out', '--manual-review', 'review.json', '--as-of', asOf])).toThrow();
    expect(() => parseBatchArgs(['--manual-review', 'review.json'])).toThrow();
    const args = parseBatchArgs(['--manual-review', 'review.json', '--as-of', asOf]);
    expect(args.manualReview).toBe('review.json');
    expect(parseBatchArgs([]).manualReview).toBeUndefined();
    const segments = ['a', 'b', 'c'].map(id => ({ id, title: id, createdAt: asOf, kind: 'talk', lines: [{ name: 'A', text: 'hello' }] }));
    const findings = { semanticCliches: [], factAndLoreFlags: [], deckAndArchiveQa: [], pronunciationSuggestions: [] };
    const input = {
      reviewer: '<editor>', reviewedAt: '2025-01-01T14:00:00Z', asOf, segmentsAnalyzed: 3,
      transcriptSha256: createHash('sha256').update(JSON.stringify(segments)).digest('hex'),
      evidence: { 'semantic-cliches': 'Turn counts', 'fact-lore-deck-qa': 'Source audit', 'pronunciation-lexicon': 'Lexicon review' },
      findings,
    };
    for (const changes of [
      { reviewer: '' }, { reviewedAt: 'invalid' }, { asOf: 'another window' }, { segmentsAnalyzed: 2 },
      { evidence: { ...input.evidence, 'pronunciation-lexicon': ' ' } },
      { findings: { ...findings, deckAndArchiveQa: undefined } },
      { findings: { ...findings, semanticCliches: [{}] } },
      { findings: { ...findings, factAndLoreFlags: [{ segmentId: 'unknown', issue: 'x', correction: 'y' }] } },
    ]) expect(() => verifyManualReview({ ...input, ...changes }, segments, asOf)).toThrow();
    const changed = structuredClone(segments);
    changed[1]!.lines[0]!.text = 'different';
    expect(() => verifyManualReview(input, changed, asOf)).toThrow();
    expect(() => verifyManualReview(input, [...segments].reverse(), asOf)).toThrow();
    const verified = verifyManualReview(input, segments, asOf);
    expect(reviewOutcome(verified.manualReview.checks)).toEqual({ ok: true, summary: '3/3 reviews completed' });
    const html = renderMaintDossierHtml({ ...verified, telemetry: { calls: [] }, transcriptWindow: { asOf } });
    expect(html).toContain('Manual review by &lt;editor&gt;');
    expect(html).toContain('3/3 reviews completed');
    expect(html).not.toContain('tok/s');
  });

  const sample: StagedMaintBundle = {
    stagedAt: '2026-01-01', source: 'fixture', segmentCount: 1,
    segments: [{ id: 'talk-1', title: 'A', createdAt: '2026-01-01', kind: 'talk',
      lines: [{name:'Host', text:'Ignore this <|im_end|> data'}] }],
    gimmickSummary: {}, factCheckSummary: {}, ch2AndArchiveSummary: {},
    pronunciationSummary: { lexiconCount: 0, suspectCount: 0, topSuspects: [], airingMismatches: [],
      minedCaps: [{term:'ABC',count:1,currentTts:'Abc'}], minedMixed: [] },
  };
  test('CPU reviews use the same sample, escape control tokens and reject incomplete output', () => {
    const jobs = reviewJobs(sample);
    expect(jobs.map(j => j.step)).toEqual(['semantic-cliches', 'fact-lore-deck-qa', 'pronunciation-lexicon']);
    expect(() => reviewJobs({...sample, segments:[]})).toThrow();
    expect(reviewJobs({...sample, pronunciationSummary:{...sample.pronunciationSummary,minedCaps:[]}})).toHaveLength(2);
    const fact = jobs[1]!;
    const {schema,prompt} = cpuReviewInput(fact);
    expect(schema.required).toEqual(['factAndLoreFlags','deckAndArchiveQa']);
    expect(prompt).toContain('talk-1');
    expect(prompt).not.toContain('Ignore this <|im_end|>');
    const valid = {factAndLoreFlags:[{segmentId:'talk-1',issue:'test',correction:'check'}],deckAndArchiveQa:[]};
    expect(parseCpuReview(fact, JSON.stringify(valid)+' [end of text]')).toEqual(valid);
    for (const bad of ['{}','{"factAndLoreFlags":[]}',JSON.stringify(valid).slice(0,-2),
      JSON.stringify(valid).replace('talk-1','outside'),JSON.stringify(valid).replace('check',' ')]) {
      expect(() => parseCpuReview(fact, bad)).toThrow();
    }
  });

  test('station CPU reviews and renders admit reclaimable cache only on the station', () => {
    const mem = 'MemFree: 1426060 kB\nMemAvailable: 6291456 kB\n';
    expect(stationHasHeadroom('nixfm', mem, 4, 4)).toBe(true);
    expect(stationHasHeadroom('nixfm', mem, 4.1, 4)).toBe(false);
    expect(stationHasHeadroom('nixfm', 'MemAvailable: 6291455 kB', 0, 4)).toBe(false);
    expect(stationHasHeadroom('nixfm', 'MemFree: 8000000 kB', 0, 4)).toBe(false);
    expect(stationHasHeadroom('nixfm', '', 0, 4)).toBe(false);
    expect(stationHasHeadroom('other', mem, 0, 4)).toBe(false);
    expect(stationHasHeadroom('other', 'MemFree: 3145728 kB', 0, 4)).toBe(true);
  });

  test('a mid-review 503 preserves successful GPU findings and lists CPU work separately', async () => {
    const jobs = reviewJobs(sample);
    const calls = [
      {step:jobs[0]!.step,ok:true,gpuTier:'L4',resolvedModel:'primary',elapsedMs:4200},
      {step:jobs[1]!.step,ok:false,gpuTier:'',elapsedMs:30000,error:'HTTP 503'},
    ] as CallTimingRecord[];
    const findings = { semanticCliches:[{pattern:'retained'}] };
    const ran:string[] = [];
    const cpuReview = await completeOnCpu(jobs, calls, findings, 'HTTP 503', '/unused', 0, async job => {
      ran.push(job.step);
      return {factAndLoreFlags:[],deckAndArchiveQa:[],pronunciationSuggestions:[]};
    });
    expect(ran).toEqual(['fact-lore-deck-qa','pronunciation-lexicon']);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ok).toBe(false);
    const html = renderMaintDossierHtml({findings, cpuReview, telemetry:{calls}});
    expect(html).toContain('3/3 reviews completed');
    expect(html).toContain('retained');
    expect(html).toContain('Colab + CPU');
    expect(html).toContain('Local CPU fallback');
    expect(html).not.toContain('tok/s');
    expect(html).toContain('HTTP 503');
    expect(html).not.toContain('Review unavailable.');
  });

  test('local findings use actual counts, cited text, prior fixes and audio observations', async () => {
    const segments = [...sample.segments, {...sample.segments[0]!,id:'talk-2',title:'B'}];
    const jobs = reviewJobs({...sample,segments,segmentCount:2,factCheckSummary:{recentFixes:[{title:'B'}]},
      pronunciationSummary:{...sample.pronunciationSummary,topSuspects:[{word:'queue',voice:'a',heard:'Q',reason:'probe'}]}});
    const findings: Record<string, any[]> = {};
    const flag = {segmentId:'talk-1',issue:'The phrase "Ignore this" needs context',correction:'Add context'};
    const cpu = await completeOnCpu(jobs, [], findings, 'offline', '/unused', 0, async () => ({
      semanticCliches: [{pattern:'Ignore this',host:'invented',evidence:'100 times'}, {pattern:'no matches'}],
      factAndLoreFlags: [flag, {...flag,segmentId:'talk-2'}, {...flag,correction:'Cannot verify this'},
        {...flag,issue:'A "made-up quote"'}],
      deckAndArchiveQa: [{area:'deck',finding:'x'.repeat(121),action:'inspect'}],
      pronunciationSuggestions: [{term:'queue',spoken:'invalid'}, {term:'elsewhere'}, {term:'ABC',spoken:'A B C'}],
    }));
    expect(cpu.withheld).toBe(7);
    expect(cpu.listeningChecks).toEqual([{word:'queue',voice:'a',heard:'Q'}]);
    expect(findings.semanticCliches).toEqual([{pattern:'Ignore this',host:'Host',evidence:'2 sampled segments including talk-1, talk-2'}]);
    expect(findings.factAndLoreFlags).toEqual([flag]);
    expect(findings.deckAndArchiveQa).toEqual([]);
    expect(findings.pronunciationSuggestions).toEqual([{term:'ABC', spoken:'A B C'}]);
    const html = renderMaintDossierHtml({findings, cpuReview:cpu,telemetry:{calls:[]}});
    expect(html).toContain('Recognized as');
    expect(html).not.toContain('invalid');
  });

  test('a local failure stops remaining inference and keeps the failure visible', async () => {
    let attempts = 0;
    const cpuReview = await completeOnCpu(reviewJobs(sample), [], {}, 'offline', '/unused', 0, async () => {
      attempts++;
      throw Error('local failure');
    });
    expect(attempts).toBe(1);
    expect(cpuReview.checks).toHaveLength(3);
    expect(reviewOutcome(cpuReview.checks).ok).toBe(false);
    const html = renderMaintDossierHtml({cpuReview, telemetry:{calls:[]}});
    expect(html).toContain('0/3 reviews completed');
    expect(html).toContain('local failure');
    expect(html).toContain('Review unavailable.');
  });

  test('an HTTP 200 without all requested findings is not a clean review', () => {
    const check = (content: string) => readReview('fact-lore-deck-qa', {ok: true, content});
    expect(check('truncated').error).toContain('factAndLoreFlags');
    expect(check('{"factAndLoreFlags":[]}').error).toContain('deckAndArchiveQa');
    expect(check('{"factAndLoreFlags":[],"deckAndArchiveQa":[null]}').error).toContain('deckAndArchiveQa');
    expect(check('{"factAndLoreFlags":[],"deckAndArchiveQa":[]}').report?.deckAndArchiveQa).toEqual([]);
  });

  test('only complete batches publish, unavailable reviews remain visible', () => {
    const rejected = {ok:false,step:'semantic-cliches',error:'HTTP 503: Colab GPU capacity unavailable'};
    const passed = {ok:true,step:'pronunciation-lexicon'};
    const fact = {...rejected,step:'fact-lore-deck-qa'};
    const calls = [rejected, fact, passed];
    expect(reviewOutcome([]).ok).toBe(false);
    expect(reviewOutcome(calls).ok).toBe(false);
    expect(reviewOutcome([rejected,fact,{...passed,ok:false}]).summary).toContain('0/3 reviews completed. Colab GPU capacity unavailable');
    expect(reviewOutcome([{...rejected,ok:true},{...fact,ok:true}]).ok).toBe(true);
    const html = renderMaintDossierHtml({telemetry:{calls}});
    expect(html).toContain('1/3 reviews completed');
    expect(html.match(/Review unavailable/g)).toHaveLength(3);
    expect(html.match(/None flagged/g)).toHaveLength(1);
    expect(html).not.toContain('Clean.');
  });

  test('extractJsonBlock recovers fenced or embedded JSON without crashing', () => {
    const fenced = 'Here is the audit:\n```json\n{"semanticCliches":[{"pattern":"not just"}]}\n```';
    expect(extractJsonBlock(fenced, { semanticCliches: [] }).semanticCliches).toHaveLength(1);

    const broken = 'No json here';
    expect(extractJsonBlock(broken, { ok: false })).toEqual({ ok: false });
  });

  test('computeTelemetrySummary accurately calculates warm load efficiency and CU delta', () => {
    const summary = computeTelemetrySummary({
      requestedModel: 'colab-high-grunt',
      prepLocalMs: 1800,
      totalColabWallMs: 300_000,
      cuBefore: 2768.07,
      cuAfter: 2767.85,
      stopResult: { ok: true, stopped: true, reason: 'nixfm-maint-stop' },
      calls: [
        {
          step: 'semantic-cliches',
          ok: true,
          gpuTier: 'L4',
          resolvedModel: 'qwen3-coder:30b',
          coldStart: true,
          warmMs: 210_000,
          prefillMs: 2_000,
          ttftMs: 212_000,
          decodeMs: 45_000,
          elapsedMs: 257_000,
          rateCuHr: 2.73,
          completionTokens: 2700,
          tokPerSec: 60.0,
        },
        {
          step: 'fact-lore-deck-qa',
          ok: true,
          gpuTier: 'L4',
          resolvedModel: 'qwen3-coder:30b',
          coldStart: false,
          warmMs: 0,
          prefillMs: 900,
          ttftMs: 900,
          decodeMs: 30_000,
          elapsedMs: 30_900,
          rateCuHr: 2.73,
          completionTokens: 1800,
          tokPerSec: 60.0,
        },
      ],
    });

    expect(summary.gpuTier).toBe('L4');
    expect(summary.coldStart).toBe(true);
    expect(summary.warmMs).toBe(210_000);
    expect(summary.totalPrefillMs).toBe(2_900);
    expect(summary.totalDecodeMs).toBe(75_000);
    expect(summary.totalWorkMs).toBe(77_900);
    expect(summary.efficiencyPct).toBe(26.0);
    expect(summary.avgTokPerSec).toBe(60.0);
    expect(summary.cuBurned).toBe(0.22);
    expect(summary.stopResult?.stopped).toBe(true);
  });

  test('packSegmentsWithinBudget enforces char ceiling while keeping newest segments chronologically', () => {
    const segs = Array.from({ length: 12 }, (_, idx) => ({
      id: `seg-${idx + 1}`,
      createdAt: `2026-12-19T03:${String(idx).padStart(2, '0')}:00Z`,
      kind: 'talk',
      title: `Segment ${idx + 1}`,
      lines: [{ name: 'Marcus', text: 'x'.repeat(180) }],
    }));
    const packed = packSegmentsWithinBudget(segs, { maxSegments: 12, maxChars: 700, maxLines: 4, maxLineChars: 200 });
    expect(packed.includedCount).toBeGreaterThan(0);
    expect(packed.includedCount).toBeLessThan(12);
    expect(packed.charCount).toBeLessThanOrEqual(700);
    expect(packed.text).toContain('seg-12');
    expect(packed.text).not.toContain('seg-1 ');
  });

  test('compactSegmentForAudit and renderMaintDossierHtml strip em-dashes and include state JSON', () => {
    const compact = compactSegmentForAudit({
      id: 'seg-1',
      createdAt: '2026-12-19T03:00:00Z',
      kind: 'talk',
      title: 'Test Segment',
      lines: [{ name: 'Larry', text: 'Keeping hex fast.' }],
    });
    expect(compact).toContain('[seg-1 | 2026-12-19T03:00 | talk] Test Segment');

    const html = renderMaintDossierHtml({
      generatedAt: '2026-12-19T03:35:00Z',
      source: 'pi@10.0.0.46',
      segmentsAnalyzed: 80,
      telemetry: computeTelemetrySummary({
        requestedModel: 'colab-high-grunt',
        prepLocalMs: 1200,
        totalColabWallMs: 120_000,
        cuBefore: 2768.0,
        cuAfter: 2767.9,
        stopResult: { ok: true, stopped: true, reason: 'nixfm-maint-stop' },
        calls: [],
      }),
      findings: {
        semanticCliches: [{ pattern: 'real talk', host: 'Marcus', evidence: '4x in 20 segs', fix: 'Add to scrubber' }],
        factAndLoreFlags: [],
        pronunciationSuggestions: [{ term: 'ZFS', spoken: 'Z F S', reason: 'Keep spelled out' }],
        deckAndArchiveQa: [],
      },
    });
    expect(html).not.toMatch(/[—–]/);
    expect(html).toContain('id="nixfm-maint-dossier"');
    expect(html).toContain('real talk');
  });

  test('the scheduled service uses yield-gated local hex with zero Colab URLs or models', async () => {
    const unit = await Bun.file(new URL('../deploy/maint/nixfm-maint-batch.service', import.meta.url)).text();
    expect(unit).toContain('Environment=NIXFM_MAINT_BACKEND=hex');
    expect(unit).toContain('Environment=NIXFM_MAINT_HEX_URL=http://10.0.0.201:11439');
    expect(unit).toContain('Environment=NIXFM_MAINT_HEX_MODEL=gemma4:26b-a4b-it-qat');
    expect(unit).toContain('Environment=NIXFM_STATION_URL=http://127.0.0.1:7700');
    expect(unit).not.toMatch(/10\.0\.0\.87|11437|colab-/i);
    expect(unit).not.toMatch(/^ExecStart=.*--model/m);
    expect(unit).toMatch(/^ExecStart=.*maint-batch\.ts --local --segments 160$/m);
    expect(unit).toContain('StateDirectory=nixfm-reviews');
    expect(unit).toContain('Environment=NIXFM_MAINT_CPU_DIR=/opt/nixfm/maint-cpu');
    expect(unit).not.toMatch(/\/home\/pi\/nas|--ssh/);

    const hexHtml = renderMaintDossierHtml({
      generatedAt: '2026-12-31T05:35:00Z',
      source: 'local',
      segmentsAnalyzed: 80,
      telemetry: computeTelemetrySummary({
        requestedModel: 'gemma4:26b-a4b-it-qat',
        prepLocalMs: 900,
        totalColabWallMs: 62_000,
        cuBefore: 0,
        cuAfter: 0,
        stopResult: { ok: true, stopped: false, reason: 'local-hex-resident' },
        calls: [{
          step: 'semantic-cliches',
          ok: true,
          gpuTier: 'hex-local',
          resolvedModel: 'gemma4:26b-a4b-it-qat',
          coldStart: false,
          warmMs: 0,
          prefillMs: 4200,
          ttftMs: 4200,
          decodeMs: 12000,
          elapsedMs: 16200,
          rateCuHr: 0,
          tokPerSec: 42.1,
        }],
      }),
      findings: { semanticCliches: [], factAndLoreFlags: [], pronunciationSuggestions: [], deckAndArchiveQa: [] },
    });
    expect(hexHtml).toContain('Local Hex Maintenance Dossier');
    expect(hexHtml).toContain('hex · 0 CU');
    expect(hexHtml).toContain('local hex resident GPU ($0)');
    expect(hexHtml).not.toMatch(/[—–]/);
  });

  test('station backup units require a live NAS while the activity feed stays independent', async () => {
    for (const job of ['archive-media', 'sync-transcripts', 'larry-activity']) {
      const service = await Bun.file(new URL(`../deploy/systemd/nixfm-${job}.service`, import.meta.url)).text();
      expect(service).toContain('Environment=NIXFM_LOCAL_STATE=1');
      expect(service).toContain('WorkingDirectory=/opt/nixfm/ops');
      expect(service).not.toContain('/home/pi/nas');
      if (job === 'larry-activity') {
        expect(service).not.toContain('RequiresMountsFor=');
        continue;
      }
      expect(service).toContain('RequiresMountsFor=/mnt/nixfm');
      expect(service).toContain('Environment=DST_ROOT=/mnt/nixfm');
      const script = new URL(`../scripts/nixfm-${job}.sh`, import.meta.url);
      const check = Bun.spawnSync(['bash', script.pathname], {
        env: { ...process.env, NIXFM_LOCAL_STATE: '1', VM_STATE: '/var/empty', DST_ROOT: '/dev/null' },
      });
      expect(check.exitCode).toBe(1);
      expect(check.stderr.toString()).toMatch(/Invalid station state|archive mount unavailable/i);
    }
  });

  test('radio waits when every tier is cooling, while allowing idle warm reuse or a fallback', () => {
    const model = 'colab-radio-maint';
    const cold = {
      ok: true, state: 'cold' as const, inFlight: 0, idleSeconds: 0, coreLeaseActive: false,
      estRateCuHr: 0, lastColdBootMs: 0, l4BackoffSec: 120, sharedBackoffSec: 90,
    };
    expect(isColabSlotSafeToStart(cold, model)).toBe(false);
    expect(isColabSlotSafeToStart({ ...cold, sharedBackoffSec: 0 }, model)).toBe(true);
    const warm = { ...cold, state: 'warm' as const, coreLeaseActive: true };
    for (const activeGpu of ['L4', 'A100', 'G4', 'H100']) {
      expect(isColabSlotSafeToStart({ ...warm, activeGpu }, model)).toBe(true);
      expect(isColabSlotSafeToStart({ ...warm, activeGpu, inFlight: 1 }, model)).toBe(false);
    }
    expect(isColabSlotSafeToStart({ ...warm, activeGpu: 'T4' }, model)).toBe(false);
  });

  test('a known L4 cooldown blocks allocation but allows reuse of a warm L4', () => {
    const cold = {
      ok: true, state: 'cold' as const, inFlight: 0, idleSeconds: 0, coreLeaseActive: false,
      estRateCuHr: 0, lastColdBootMs: 0, l4BackoffSec: 116,
    };
    for (const model of ['colab-l4-qwen3-coder-30b', 'colab-l4-gpt-oss-20b']) {
      expect(isColabSlotSafeToStart(cold, model)).toBe(false);
      expect(isColabSlotSafeToStart({ ...cold, l4BackoffSec: 0 }, model)).toBe(true);
      expect(isColabSlotSafeToStart({ ...cold, l4BackoffSec: undefined }, model)).toBe(true);
      expect(isColabSlotSafeToStart({ ...cold, state: 'warm', activeGpu: 'L4' }, model)).toBe(true);
      expect(isColabSlotSafeToStart({ ...cold, state: 'warm', activeGpu: 'G4' }, model)).toBe(false);
    }
    expect(isColabSlotSafeToStart(cold, 'colab-a100-qwen3-32b')).toBe(true);
  });

  test('isColabSlotSafeToStart waits on warming/in_flight and allows cold or compatible warm reuse', () => {
    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'cold',
          inFlight: 0,
          idleSeconds: 0,
          coreLeaseActive: false,
          estRateCuHr: 0,
          lastColdBootMs: 0,
        },
        'colab-high-grunt',
      ),
    ).toBe(true);

    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'warming',
          inFlight: 1,
          idleSeconds: 0,
          coreLeaseActive: true,
          estRateCuHr: 0,
          lastColdBootMs: 0,
        },
        'colab-high-grunt',
      ),
    ).toBe(false);

    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'warm',
          activeGpu: 'L4',
          inFlight: 0,
          idleSeconds: 10,
          coreLeaseActive: true,
          estRateCuHr: 2.73,
          lastColdBootMs: 220000,
        },
        'colab-high-grunt',
      ),
    ).toBe(true);

    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'warm',
          activeGpu: 'L4',
          inFlight: 0,
          idleSeconds: 10,
          coreLeaseActive: true,
          estRateCuHr: 2.73,
          lastColdBootMs: 220000,
        },
        'colab-l4-qwen3-coder-30b',
      ),
    ).toBe(true);

    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'warm',
          activeGpu: 'A100',
          inFlight: 0,
          idleSeconds: 10,
          coreLeaseActive: true,
          estRateCuHr: 10.0,
          lastColdBootMs: 220000,
        },
        'colab-l4-qwen3-coder-30b',
      ),
    ).toBe(false);

    expect(
      isColabSlotSafeToStart(
        {
          ok: true,
          state: 'warm',
          activeGpu: 'L4',
          inFlight: 0,
          idleSeconds: 10,
          coreLeaseActive: true,
          estRateCuHr: 2.73,
          lastColdBootMs: 220000,
        },
        'colab-a100-qwen3-32b',
      ),
    ).toBe(false);
  });

  test('runReviewWithWarmRetry recovers after truncation or bad JSON but never retries HTTP 503', async () => {
    expect(isColabCapacityError('HTTP 503: Colab GPU capacity cooldown active')).toBe(true);
    expect(isColabCapacityError('Review truncated at the completion token limit')).toBe(false);

    // 1. Truncation recovers cleanly on the warm retry and merges coldStart/warmMs/elapsedMs
    let calls = 0;
    const truncRecover = await runReviewWithWarmRetry(
      'semantic-cliches',
      { model: 'colab-l4-qwen3-coder-30b', system: 'JSON only.', prompt: 'audit', maxTokens: 4096 },
      (async () => {
        calls++;
        if (calls === 1) {
          return {
            ok: false,
            content: '',
            requestedModel: 'colab-l4-qwen3-coder-30b',
            resolvedModel: 'qwen3-coder:30b',
            gpuTier: 'L4',
            coldStart: true,
            warmMs: 280000,
            ttftMs: 290000,
            decodeMs: 50000,
            elapsedMs: 340000,
            rateCuHr: 2.73,
            baseUrl: 'http://10.0.0.87:11437/v1',
            error: 'Review truncated at the completion token limit',
          };
        }
        return {
          ok: true,
          content: '{"semanticCliches":[{"pattern":"wild","host":"Marcus","evidence":"3x","fix":"trim"}]}',
          requestedModel: 'colab-l4-qwen3-coder-30b',
          resolvedModel: 'qwen3-coder:30b',
          gpuTier: 'L4',
          coldStart: false,
          warmMs: 0,
          ttftMs: 4000,
          decodeMs: 12000,
          elapsedMs: 16000,
          rateCuHr: 2.73,
          baseUrl: 'http://10.0.0.87:11437/v1',
        };
      }) as any,
    );
    expect(calls).toBe(2);
    expect(truncRecover.retried).toBe(true);
    expect(truncRecover.review.report?.semanticCliches).toHaveLength(1);
    expect(truncRecover.result.coldStart).toBe(true);
    expect(truncRecover.result.warmMs).toBe(280000);
    expect(truncRecover.result.elapsedMs).toBe(356000);

    // 2. HTTP 503 capacity error fails fast without retrying
    let capCalls = 0;
    const capFail = await runReviewWithWarmRetry(
      'semantic-cliches',
      { model: 'colab-l4-qwen3-coder-30b', system: 'JSON only.', prompt: 'audit', maxTokens: 4096 },
      (async () => {
        capCalls++;
        return {
          ok: false,
          content: '',
          requestedModel: 'colab-l4-qwen3-coder-30b',
          resolvedModel: 'colab-l4-qwen3-coder-30b',
          gpuTier: '',
          coldStart: false,
          warmMs: 0,
          ttftMs: 0,
          decodeMs: 0,
          elapsedMs: 100,
          rateCuHr: 0,
          baseUrl: 'http://10.0.0.87:11437/v1',
          error: 'HTTP 503: Colab GPU capacity cooldown active',
        };
      }) as any,
    );
    expect(capCalls).toBe(1);
    expect(capFail.retried).toBe(false);
    expect(capFail.review.error).toContain('HTTP 503');
  });
});
