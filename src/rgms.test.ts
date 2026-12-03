import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RgmsStore } from './rgms.ts';

describe('RGMS — Radio Global Memory System (SQLite FTS5 + vectors + Host Beefs)', () => {
  test('ingests multi-day segments, recalls past shows via FTS5 + vectors, and resolves clip- prefixed IDs', () => {
    const store = new RgmsStore(':memory:');
    try {
      store.ingestSegment({
        id: '004900-talk-1795999000000',
        type: 'talk',
        title: 'Omarchy Auto Dock & Waybar Benchmarks',
        subtitle: 'Devon & Maya debate glass blur on Omarchy 4.6rc1',
        sourceUrl: 'https://github.com/basecamp/omarchy/pull/21145',
        airedAt: '2026-11-29T18:30:00Z',
        durationSec: 215,
        hosts: ['Devon', 'Maya'],
        lines: [
          { name: 'Devon', text: 'I benchmarked Auto Dock on hex and Maya is burning 40 megs of VRAM on desktop wallpaper cosplay.' },
          { name: 'Maya', text: 'Devon, your tmux palette looks like a 1989 airport departures board, calm down.' },
          { name: 'Devon', text: 'Clean kernel performance beats blurry glass shelves every single day.' },
          { name: 'Maya', text: 'Tell that to everyone who actually loves opening their laptop.' },
        ],
        embedding: [0.9, 0.1, 0.0, 0.2],
      });

      store.ingestSegment({
        id: '005100-talk-1796100000000',
        type: 'talk',
        title: 'Colibri Hierarchical MoE Inference on hex',
        sourceUrl: 'https://github.com/JustVugg/colibri',
        airedAt: '2026-12-01T21:00:00Z',
        durationSec: 180,
        hosts: ['Vera', 'Larry'],
        lines: [
          { name: 'Vera', text: 'Fred dropped github.com/JustVugg/colibri on the studio line!' },
          { name: 'Larry', text: 'Colibri pins hot MoE experts on Radeon 8060S Vulkan GPU and streams cold experts from NVMe.' },
        ],
        embedding: [0.1, 0.9, 0.2, 0.0],
      });

      // Skips bumpers cleanly
      const bump = store.ingestSegment({
        id: '005101-bumper-1796100100000',
        type: 'bumper',
        title: 'Omarchy Party',
        lines: [{ name: 'Music', text: 'bumper' }],
      });
      expect(bump.inserted).toBe(false);

      // FTS5 recall from 3 days ago
      const rec1 = store.recall({ query: 'What did Devon and Maya say about Auto Dock VRAM?' });
      expect(rec1.segments.length).toBeGreaterThanOrEqual(1);
      expect(rec1.segments[0]!.segment.id).toBe('004900-talk-1795999000000');
      expect(rec1.segments[0]!.snippet).toContain('VRAM');

      // Vector recall matches Colibri
      const rec2 = store.recall({ query: 'hierarchical moe', queryVec: [0.08, 0.92, 0.18, 0.0] });
      expect(rec2.segments[0]!.segment.id).toBe('005100-talk-1796100000000');

      // clip- ID resolution for Broadcast Library commenting
      const byClip = store.getSegmentById('clip-004900-talk-1795999000000');
      expect(byClip?.title).toBe('Omarchy Auto Dock & Waybar Benchmarks');
      expect(byClip?.lines.length).toBe(4);
    } finally {
      store.close();
    }
  });

  test('seeds 4 ongoing host beefs (including Rated-R Devon vs Vera), evolves rounds automatically, and builds booth prompts', () => {
    const store = new RgmsStore(':memory:');
    try {
      const initial = store.listBeefs();
      expect(initial.length).toBe(4);
      const dv = initial.find((b) => b.id === 'devon-vs-vera')!;
      expect(dv.heatLevel).toBe('rated-r');
      const dvPrompt = store.buildBeefPromptForHosts(['Devon', 'Vera']);
      expect(dvPrompt).toContain('RATED-R STUDIO BLOOD FEUD');
      expect(dvPrompt).toContain('Devon');
      expect(dvPrompt).toContain('Vera');

      const dmBefore = initial.find((b) => b.id === 'devon-vs-maya')!;
      expect(dmBefore.roundsCount).toBe(1);

      // Ingest a new Devon & Maya show with a fresh jab -> should auto-advance Round 2!
      const ing = store.ingestSegment({
        id: '005200-talk-test',
        type: 'talk',
        title: 'Waybar Blur Showdown',
        airedAt: '2026-12-02T22:00:00Z',
        hosts: ['Devon', 'Maya'],
        lines: [
          { name: 'Devon', text: 'Welcome back everyone, Maya is in the booth today.' },
          { name: 'Maya', text: 'Careful Devon, your tmux config still looks like a 1989 airport terminal.' },
          { name: 'Devon', text: 'At least my terminal does not burn forty megs of VRAM on blur.' },
          { name: 'Maya', text: 'Keep coping on bare metal, buddy.' },
        ],
      });
      expect(ing.beefUpdated).toBe('devon-vs-maya');

      const dmAfter = store.listBeefs().find((b) => b.id === 'devon-vs-maya')!;
      expect(dmAfter.roundsCount).toBe(2);
      expect(dmAfter.recentEvents.some((e) => e.segmentId === '005200-talk-test')).toBe(true);

      // Head-to-head booth prompt includes round #3 and past jabs
      const headToHead = store.buildBeefPromptForHosts(['Devon', 'Maya']);
      expect(headToHead).toContain('ONGOING STUDIO RIVALRY');
      expect(headToHead).toContain('Round 3');
      expect(headToHead).toContain('Devon');
      expect(headToHead).toContain('Maya');

      // Solo rival prompt offers optional light side-eye
      const solo = store.buildBeefPromptForHosts(['Stuart', 'Anna']);
      expect(solo).toContain('OPTIONAL STUDIO BEEF SIDE-EYE');
      expect(solo).toContain('Larry');
    } finally {
      store.close();
    }
  });

  test('backfills existing transcripts JSONL, saved clips, and fred-memory.jsonl cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-rgms-bf-'));
    try {
      await mkdir(join(dir, 'transcripts'), { recursive: true });
      await mkdir(join(dir, 'clips'), { recursive: true });
      await writeFile(
        join(dir, 'transcripts', '2026-11-30.jsonl'),
        [
          JSON.stringify({
            id: '003001-talk-old',
            type: 'talk',
            title: 'Old Show About Blip iMessage Bridge',
            airedAtIso: '2026-11-30T15:00:00Z',
            hosts: [{ name: 'Stuart' }, { name: 'Claire' }],
            lines: [
              { name: 'Stuart', text: 'Today we are breaking down Blip on Omarchy Linux.' },
              { name: 'Claire', text: 'Zero public ports, pure Tailscale security.' },
            ],
          }),
          JSON.stringify({ id: 'buffer-song-123', type: 'bumper', title: 'Skip Me', lines: [] }),
        ].join('\n') + '\n',
      );
      await writeFile(
        join(dir, 'fred-memory.jsonl'),
        JSON.stringify({
          id: 'fm-1',
          at: '2026-12-01T10:00:00Z',
          source: 'studio-line',
          comment: 'Love the Blip breakdown guys!',
          urls: [],
          hosts: ['Stuart', 'Larry'],
        }) + '\n',
      );

      const store = new RgmsStore(join(dir, 'rgms.sqlite'));
      const bf = await store.backfillFromStateDir(dir);
      expect(bf.transcriptSegments).toBe(1);
      expect(bf.fredComments).toBe(1);

      const rec = store.recall({ query: 'Blip iMessage bridge' });
      expect(rec.segments.length).toBe(1);
      expect(rec.segments[0]!.segment.title).toBe('Old Show About Blip iMessage Bridge');
      expect(rec.fredComments.length).toBe(1);
      store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
