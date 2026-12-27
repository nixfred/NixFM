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

  test('seeds 12 ongoing host beefs (10 Rated-R), captures moments/traits (zero heat-death clichés), filters boring intros, and builds hours-later continuity briefs', () => {
    const store = new RgmsStore(':memory:');
    try {
      const initial = store.listBeefs();
      expect(initial.length).toBe(12);
      expect(initial.filter((b) => b.heatLevel === 'rated-r').length).toBe(10);
      const dv = initial.find((b) => b.id === 'devon-vs-vera')!;
      expect(dv.heatLevel).toBe('rated-r');
      const dvPrompt = store.buildBeefPromptForHosts(['Devon', 'Vera']);
      expect(dvPrompt).toContain('RATED-R STUDIO BLOOD FEUD');
      expect(dvPrompt).toContain('Devon');
      expect(dvPrompt).toContain('Vera');

      const traits = store.listHostTraits();
      expect(traits.length).toBe(9);
      const stuartTrait = traits.find((t) => t.host === 'Stuart')!;
      expect(stuartTrait.archetype).toContain('Existential Dread');
      expect(stuartTrait.voiceStyle.toLowerCase()).not.toContain('drifting toward heat death');
      expect(traits.find((t) => t.host === 'Anna')?.archetype).toContain('Upbeat');
      expect(traits.find((t) => t.host === 'Nora')?.archetype).toContain('ALWAYS Right');

      const dmBefore = initial.find((b) => b.id === 'devon-vs-maya')!;
      expect(dmBefore.roundsCount).toBe(1);
      expect(dmBefore.heatLevel).toBe('rated-r');

      // Ingest a Devon & Maya show with a boring intro + real spicy jab -> should record ONLY the spicy jab!
      const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
      const ing = store.ingestSegment({
        id: '005200-talk-test',
        type: 'talk',
        title: 'Waybar Blur Showdown',
        airedAt: threeHoursAgo,
        hosts: ['Devon', 'Maya'],
        lines: [
          { name: 'Devon', text: 'Welcome back to NIX/FM, Maya is joining me today.' },
          { name: 'Maya', text: 'Careful Devon, your tmux config still looks like a goddamn 1989 airport terminal.' },
          { name: 'Devon', text: 'At least my terminal does not burn forty megs of fucking VRAM on glass blur.' },
          { name: 'Maya', text: 'Keep coping on bare metal, buddy.' },
        ],
      });
      expect(ing.beefUpdated).toBe('devon-vs-maya');

      const dmAfter = store.listBeefs().find((b) => b.id === 'devon-vs-maya')!;
      expect(dmAfter.roundsCount).toBe(2);
      const latestEv = dmAfter.recentEvents.find((e) => e.segmentId === '005200-talk-test')!;
      expect(latestEv.jab).not.toContain('Welcome back');

      // Ingest a Stuart + Anna show -> captures Stuart's fresh existential dread (bit-rot!) AND Anna's upbeat joy!
      const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
      store.ingestSegment({
        id: '005201-talk-dread',
        type: 'talk',
        title: 'Local Audio Mastering on hex',
        airedAt: twoHoursAgo,
        hosts: ['Stuart', 'Anna'],
        lines: [
          { name: 'Stuart', text: 'Every time I stare at this red ON-AIR light, Anna, I think about silent bit-rot quietly flipping bytes in unverified archives while we talk.' },
          { name: 'Anna', text: 'Hold everything Stuart, that actually rips! Look how genuinely slick these local benchmark numbers are!' },
          { name: 'Stuart', text: 'Benchmarks will not stop the Year 2038 cliff, Anna, though the -16 LUFS curve is clean.' },
          { name: 'Anna', text: 'Yay!! I LOVE this studio so much!' },
        ],
      });

      const dreadMoments = store.listMoments({ kind: 'dread' });
      expect(dreadMoments.length).toBeGreaterThanOrEqual(1);
      expect(dreadMoments[0]!.speaker).toBe('Stuart');
      expect(dreadMoments[0]!.quote).toContain('bit-rot');

      const bubblyMoments = store.listMoments({ kind: 'bubbly' });
      expect(bubblyMoments.length).toBeGreaterThanOrEqual(1);
      expect(bubblyMoments[0]!.speaker).toBe('Anna');

      // Head-to-head booth prompt includes round #3 and past jabs
      const headToHead = store.buildBeefPromptForHosts(['Devon', 'Maya']);
      expect(headToHead).toContain('RATED-R STUDIO BLOOD FEUD');
      expect(headToHead).toContain('Round 3');

      // Solo rival prompt (non-direct pair Maya + Anna) bleeds through an active beef receipt
      const solo = store.buildBeefPromptForHosts(['Maya', 'Anna']);
      expect(solo).toContain('ACTIVE STUDIO BEEF BLEED-THROUGH');

      // Ingest a Nora + Marcus show -> captures Nora's always-right conspiracy drop AND feeds hours-later vindication to other hosts!
      const oneHourAgo = new Date(Date.now() - 1 * 3_600_000).toISOString();
      store.ingestSegment({
        id: '005202-talk-nora-conspiracy',
        type: 'talk',
        title: 'Cloud Printer Telemetry & Lock-In',
        airedAt: oneHourAgo,
        hosts: ['Nora', 'Marcus'],
        lines: [
          { name: 'Nora', text: 'Go ahead, hand me the tinfoil hat Marcus, but look at this Wireshark packet capture: that cloud firmware update is phoning home telemetry every thirty seconds for lock-in!' },
          { name: 'Marcus', text: 'Oh crap... I was about to tell you to put the red yarn away, and you actually brought the damn packet capture.' },
        ],
      });
      const conspiracyMoments = store.listMoments({ kind: 'conspiracy' });
      expect(conspiracyMoments.length).toBeGreaterThanOrEqual(1);
      expect(conspiracyMoments[0]!.speaker).toBe('Nora');
      expect(conspiracyMoments[0]!.quote).toContain('packet capture');

      // Hours-later continuity brief for Nora + Marcus includes Nora's payoff rule, Rated-R beef, Devon/Maya beef, AND Stuart's dread!
      const continuity = store.buildContinuityBrief({ hosts: ['Nora', 'Marcus'], topic: 'Omarchy Desktop Tools' });
      expect(continuity).toContain('RGMS LIVING HOST PERSONALITIES');
      expect(continuity).toContain('NORA');
      expect(continuity).toContain('NORA CONSPIRACY PAYOFF RULE');
      expect(continuity).toContain('MARCUS');
      expect(continuity).toContain('RGMS LIVE STUDIO RECEIPTS & HOURS-LATER GOSSIP');
      expect(continuity).toContain('bit-rot');
      expect(continuity).toContain('about 3 hours ago');
      expect(continuity).toContain('RGMS EARLIER BROADCASTS TO TIE THE STATION TOGETHER');

      // Completely different hosts hours later (Devon + Vera) hear about Nora's vindicated conspiracy!
      const otherHostsBrief = store.buildContinuityBrief({ hosts: ['Devon', 'Vera'], topic: 'Local-First Tools' });
      expect(otherHostsBrief).toContain('Nora dropped a conspiracy theory');
      expect(otherHostsBrief).toContain('AND TURNED OUT RIGHT');

      // Stuart + Anna continuity brief triggers the special comedy collision cue!
      const stuartAnnaBrief = store.buildContinuityBrief({ hosts: ['Stuart', 'Anna'], topic: 'Linux Kernels' });
      expect(stuartAnnaBrief).toContain('COMEDY COLLISION IN THIS BOOTH');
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

      const changed = { id: '003001-talk-old', type: 'talk', title: 'Changed Blip iMessage title',
        lines: [{ name: 'Claire', text: 'New Blip iMessage archive record.' }] };
      await writeFile(join(dir, 'transcripts', '2026-11-30.jsonl'),
        JSON.stringify(changed) + '\n' + JSON.stringify({ ...changed, id: '003002-talk-other' }) + '\n');
      const startup = await store.backfillFromStateDir(dir, { onlyMissing: true });
      expect(startup.transcriptSegments).toBe(1);
      expect(startup.fredComments).toBe(0);
      const titles = () => store.recall({ query: 'Blip iMessage' }).segments.map(s => s.segment.title);
      expect(titles()).toContain('Old Show About Blip iMessage Bridge');
      expect(titles()).toContain(changed.title);
      expect((await store.backfillFromStateDir(dir, { onlyMissing: true })).transcriptSegments).toBe(0);
      await store.backfillFromStateDir(dir);
      expect(titles()).not.toContain('Old Show About Blip iMessage Bridge');
      store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
