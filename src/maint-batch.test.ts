import { describe, expect, test } from 'bun:test';
import {
  compactSegmentForAudit,
  computeTelemetrySummary,
  extractJsonBlock,
  isColabSlotSafeToStart,
  packSegmentsWithinBudget,
  parseBatchArgs,
  renderMaintDossierHtml,
} from '../scripts/maint-batch.ts';

describe('NIX/FM off-peak Colab maintenance batch helpers', () => {
  test('parseBatchArgs enforces bounds and handles ssh/local/dry-run flags', () => {
    const def = parseBatchArgs([], new Date('2026-12-19T03:30:00'));
    expect(def.segments).toBe(160);
    expect(def.localMode).toBe(false);
    expect(def.pushVm).toBe(true);
    expect(def.outPath).toContain('nixfm-maint-20261219-0330.html');

    const custom = parseBatchArgs(['--segments', '999', '--local', '--dry-run', '--model', 'colab-coder-max']);
    expect(custom.segments).toBe(300);
    expect(custom.localMode).toBe(true);
    expect(custom.pushVm).toBe(false);
    expect(custom.dryRun).toBe(true);
    expect(custom.model).toBe('colab-coder-max');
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
        'colab-a100-qwen3-32b',
      ),
    ).toBe(false);
  });
});
