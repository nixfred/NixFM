import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCruisePrompt,
  computeForecastAirDate,
  CRUISE_EPISODES,
  CRUISE_PARODY_CELEBS,
  CRUISE_PORTS,
  CRUISE_STORY_ARCS,
  decodeWmoWeatherCode,
  getCruiseClockContext,
  getCruiseTimeSlotForHour,
  guardCruiseSpeakerIdentity,
  OmarchyCruiseScheduler,
  rewriteEpisodeForFredCoLead,
  sanitizeCruiseSpokenLine,
} from './omarchy-cruise.ts';
import { prepareForTts } from './pronunciation.ts';

describe('The Omarchy World Cruise 2.0 (5 Big Arcs, 12 Parody Celebs, Exact IANA Time + Weather, 200 Scripts)', () => {
  test('catalog contains 200 unique scripts, 14 ports with IANA TZ + lat/lon, 5 Big Story Arcs, 12 Parody Celebs, and wild gimmicks', () => {
    expect(CRUISE_PORTS.length).toBe(14);
    expect(CRUISE_STORY_ARCS.length).toBe(5);
    expect(CRUISE_PARODY_CELEBS.length).toBe(12);
    expect(CRUISE_EPISODES.length).toBe(200);

    const ids = new Set(CRUISE_EPISODES.map((e) => e.id));
    const titles = new Set(CRUISE_EPISODES.map((e) => e.title));
    const roasts = new Set(CRUISE_EPISODES.map((e) => e.larryRoastLine));
    const cues = new Set(CRUISE_EPISODES.map((e) => e.gimmickCue));
    expect(ids.size).toBe(200);
    expect(titles.size).toBe(200);
    expect(roasts.size).toBe(200);
    // Every single one of the 200 episodes MUST have its own unique gimmick bit (zero copy-pasted $600/$640 receipts!)
    expect(cues.size).toBe(200);
    for (const ep of CRUISE_EPISODES) {
      expect(ep.gimmickCue).not.toMatch(/\$(?:600|640)|bar tab|seafood tower|receipt/i);
    }
    const activeCelebs = new Set(CRUISE_EPISODES.map((e) => e.parodyCeleb?.id).filter(Boolean));
    const activeCrashers = new Set(CRUISE_EPISODES.map((e) => e.drunkCrasher?.name).filter(Boolean));
    expect(activeCelebs.size).toBe(12);
    expect(activeCrashers.size).toBe(8);

    for (const p of CRUISE_PORTS) {
      expect(p.ianaTz.includes('/')).toBe(true);
      expect(Number.isFinite(p.lat)).toBe(true);
      expect(Number.isFinite(p.lon)).toBe(true);
    }

    const arcIds = new Set(CRUISE_STORY_ARCS.map((a) => a.id));
    let hotMicCount = 0;
    let drunkCrashCount = 0;
    let celebCount = 0;
    let furiousLarryCount = 0;
    for (const ep of CRUISE_EPISODES) {
      expect(arcIds.has(ep.storyArcId)).toBe(true);
      expect(ep.storyArcChapter).toBeGreaterThanOrEqual(1);
      expect(ep.gimmickCue.length).toBeGreaterThan(20);
      if (ep.gimmickType === 'hot-mic-roast-fred') hotMicCount++;
      if (ep.gimmickType === 'drunk-passenger-crash') drunkCrashCount++;
      if (ep.parodyCeleb) celebCount++;
      if (ep.angryLarryLevel === 'furious') furiousLarryCount++;
    }
    expect(hotMicCount).toBeGreaterThanOrEqual(25);
    expect(drunkCrashCount).toBeGreaterThanOrEqual(30);
    expect(celebCount).toBeGreaterThanOrEqual(40);
    expect(furiousLarryCount).toBeGreaterThanOrEqual(30);
  });

  test('computes exact DST-accurate IANA geographic local clocks across world ports (Tokyo vs Santorini vs Miami)', () => {
    const utcInstant = new Date('2026-12-14T05:00:00Z'); // Midnight EST in Miami!
    const miami = CRUISE_PORTS.find((p) => p.id === 'miami')!;
    const tokyo = CRUISE_PORTS.find((p) => p.id === 'tokyo')!;
    const santorini = CRUISE_PORTS.find((p) => p.id === 'santorini')!;

    const cMiami = getCruiseClockContext(utcInstant, miami);
    const cTokyo = getCruiseClockContext(utcInstant, tokyo);
    const cSantorini = getCruiseClockContext(utcInstant, santorini);

    expect(cMiami.etHour).toBe(0);
    expect(cMiami.portLocalHour).toBe(0); // Midnight in Miami (EST = UTC-5)
    expect(cTokyo.portLocalHour).toBe(14); // 2:00 PM in Tokyo (JST = UTC+9)
    expect(cSantorini.portLocalHour).toBe(7); // 7:00 AM in Santorini (EET = UTC+2)
    expect(cTokyo.portLocalSlot).toBe('afternoon');
    expect(cSantorini.portLocalSlot).toBe('morning');
    expect(cMiami.portLocalLabel).toContain('Eastern Standard Time');
    expect(cTokyo.portLocalLabel).toContain('Japan Standard Time');
    expect(cSantorini.portLocalLabel).toContain('Eastern European Time');
    // Zero raw GMT+X / GMT-X offsets across ALL 14 ports in both winter and summer!
    for (const p of CRUISE_PORTS) {
      for (const instant of [new Date('2026-12-14T12:00:00Z'), new Date('2026-07-15T12:00:00Z')]) {
        const ctx = getCruiseClockContext(instant, p);
        expect(ctx.portLocalLabel).not.toMatch(/GMT[+-]\d+/);
        expect(ctx.portTzAbbr).not.toMatch(/GMT[+-]\d+/);
      }
    }
    expect(decodeWmoWeatherCode(0, false)).toBe('clear starlit skies');
    expect(decodeWmoWeatherCode(95, true)).toContain('lightning');
  });

  test('scheduler exhausts all 200 scripts with zero duplicates, tracks recent callbacks, and matches late-night clock', async () => {
    expect(getCruiseTimeSlotForHour(23)).toBe('late-night');
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-cruise2-sched-'));
    try {
      const sched = new OmarchyCruiseScheduler(dir, 2);
      await sched.load();
      await sched.recordOtherTalk();
      expect(sched.isDue({ OMARCHY_CRUISE_ENABLED: '1' })).toBe(false);
      await sched.recordOtherTalk();
      expect(sched.isDue({ OMARCHY_CRUISE_ENABLED: '1' })).toBe(true);

      const lateNight = new Date('2026-12-14T04:00:00Z');
      const daytime = new Date('2026-12-14T16:00:00Z');
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const pick = sched.peekNextEpisode(i % 3 === 0 ? lateNight : daytime);
        expect(seen.has(pick.episode.id)).toBe(false);
        seen.add(pick.episode.id);
        await sched.recordCompleted(pick.episode.id);
      }
      expect(seen.size).toBe(200);
      expect(sched.getState().voyageNumber).toBe(2);
      expect(sched.getState().airedIds.length).toBe(0);
      expect(sched.getState().currentPortIdx).toBe(0); // Clean rollover back to Port 1 (Miami) for Voyage #2!
      expect(sched.getState().episodesAtCurrentPort).toBe(0);
      expect(sched.getCurrentPort().id).toBe('miami');
      expect(sched.getRecentCallbacks(4).length).toBe(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('buildCruisePrompt injects exact weather, IANA local time, story arc, callbacks, hot-mic/celeb gimmick, and angry Larry', () => {
    const celebEp = CRUISE_EPISODES.find((e) => e.parodyCeleb && e.gimmickType === 'parody-celeb-ambush')!;
    const port = CRUISE_PORTS.find((p) => p.id === celebEp.portId)!;
    const clock = getCruiseClockContext(new Date('2026-12-14T05:00:00Z'), port);
    const { system, user } = buildCruisePrompt(
      celebEp,
      port,
      clock,
      {
        slot1: { tag: 'HOST1', name: celebEp.hosts[0]!, role: 'Host' },
        slot2: { tag: 'HOST2', name: celebEp.hosts[1]!, role: 'Co-Host' },
      },
      {
        weather: {
          tempF: 79,
          tempC: 26,
          feelsLikeF: 81,
          windKnots: 11,
          condition: 'clear starlit skies',
          isDay: false,
          source: 'open-meteo',
          fetchedAt: new Date().toISOString(),
          spokenSummary: '79 degrees Fahrenheit (26 Celsius) with clear starlit skies and an 11-knot sea breeze',
        },
        recentCallbacks: [
          { code: 'OC-001', portCity: 'Miami', title: 'Miami Pier Check-In', arcTitle: 'Arc 1', gimmickType: 'hot-mic-roast-fred', airedAt: new Date().toISOString() },
        ],
      },
    );
    expect(system).toContain('79 degrees Fahrenheit');
    expect(system).toContain('PARODY TECH CELEBRITY CAMEO');
    expect(system).toContain('ACTIVE SEASON STORY ARC');
    expect(system).toContain('OC-001');
    expect(system).not.toMatch(/HOST1:\s*\(/);
    expect(user).toContain('MANDATORY GIMMICK');
  });

  test('sanitizeCruiseSpokenLine strips leaked speaker role parentheticals and SS Omarchy pronounces cleanly', () => {
    expect(
      sanitizeCruiseSpokenLine(
        '(Vera - SS Omarchy host on deck) It is Monday 1:10 AM EST local time in Miami.',
        ['Vera', 'Nora'],
      ),
    ).toBe('It is Monday 1:10 AM EST local time in Miami.');

    expect(
      sanitizeCruiseSpokenLine(
        '(Nora - SS Omarchy co-host) Vera: [laughing] Please do not crash the ship.',
        ['Vera', 'Nora'],
      ),
    ).toBe('Please do not crash the ship.');

    expect(
      sanitizeCruiseSpokenLine('**Larry - Atlanta Starlink:** I am stuck guarding hex!', ['Larry']),
    ).toBe('I am stuck guarding hex!');

    const ttsLine = prepareForTts('Welcome aboard the SS Omarchy live from Miami!');
    expect(ttsLine).toContain('S S omartchi');
    expect(ttsLine).not.toContain('Ss omartchi');
  });

  test('scheduler reloads external disk updates so two instances never duplicate an episode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-cruise2-sync-'));
    try {
      const daemonSched = new OmarchyCruiseScheduler(dir, 2);
      const cliSched = new OmarchyCruiseScheduler(dir, 2);
      await daemonSched.load();
      await cliSched.load();

      const now = new Date('2026-12-14T05:20:00Z');
      const firstPick = cliSched.peekNextEpisode(now);
      await cliSched.recordCompleted(firstPick.episode.id);

      await daemonSched.load();
      const secondPick = daemonSched.peekNextEpisode(now);
      expect(secondPick.episode.id).not.toBe(firstPick.episode.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('Fred co-lead speaker identity rewrite, post-parse guard, and male parody celeb voice sanity', () => {
    const oc145 = CRUISE_EPISODES.find((e) => e.code === 'OC-145')!;
    expect(oc145).toBeTruthy();
    const rewritten = rewriteEpisodeForFredCoLead(oc145, oc145.hosts[1]!);
    expect(rewritten.hosts).toContain('Fred');
    expect(rewritten.hosts).not.toContain(oc145.hosts[1]!);
    expect(rewritten.premise).not.toMatch(new RegExp(`\\b${oc145.hosts[1]!}\\b`, 'i'));

    // Guard catches vocative self-address ("It is a vulnerability, Marcus" spoken by Marcus to Fred -> "Fred")
    expect(
      guardCruiseSpeakerIdentity('It is a vulnerability, Marcus, and you are seeing things.', 'Marcus', 'Fred', 'Claire'),
    ).toBe('It is a vulnerability, Fred, and you are seeing things.');

    // Guard catches Fred accidentally calling Marcus by the replaced host's name ("Claire" -> "Marcus")
    expect(
      guardCruiseSpeakerIdentity('You are being so dramatic, Claire, it is just a toaster.', 'Fred', 'Marcus', 'Claire'),
    ).toBe('You are being so dramatic, Marcus, it is just a toaster.');

    // Guard catches leading vocative self-address ("Hey Marcus, ..." spoken by Marcus -> "Hey Fred, ...")
    expect(
      guardCruiseSpeakerIdentity('Hey Marcus, check out this rum cake.', 'Marcus', 'Fred', 'Claire'),
    ).toBe('Hey Fred, check out this rum cake.');

    // CRITICAL: rewriteEpisodeForFredCoLead must NEVER replace Larry on roast-larry Starlink episodes!
    const oc170 = CRUISE_EPISODES.find((e) => e.code === 'OC-170')!;
    expect(oc170.hosts).toContain('Larry');
    const safeOc170 = rewriteEpisodeForFredCoLead(oc170, 'Larry');
    expect(safeOc170.title).toContain('Larry');
    expect(safeOc170.hosts).toContain('Larry');
    expect(safeOc170.premise).not.toContain('Calls Fred');

    // Guard catches real OC-076 slip: Maya yelling "Larry, calm down, you are interrupting the demo!" at Fred when Larry is NOT on mic
    expect(
      guardCruiseSpeakerIdentity(
        'Larry, calm down, you are interrupting the demo!',
        'Maya',
        'Fred',
        'Devon',
        ['Maya', 'Fred', 'Eleni'],
      ),
    ).toBe('Fred, calm down, you are interrupting the demo!');

    // Guard catches calling Fred by ANY absent studio host name ("Hey Stuart," / ", Nora.")
    expect(
      guardCruiseSpeakerIdentity(
        'Hey Stuart, tell Eleni how that screenshot tool works, Nora!',
        'Maya',
        'Fred',
        'Devon',
        ['Maya', 'Fred', 'Eleni'],
      ),
    ).toBe('Hey Fred, tell Eleni how that screenshot tool works, Fred!');

    // Guard PRESERVES comma-separated crew roll-calls (never clones "Fred, Fred, Fred"!)
    const crewList = 'Maya, Marcus, Stuart, and Anna are all still on Deck 12.';
    expect(
      guardCruiseSpeakerIdentity(crewList, 'Devon', 'Fred', 'Vera', ['Devon', 'Fred']),
    ).toBe(crewList);

    // Guard PRESERVES genuine distant-Larry Atlanta roasts when Larry is not on mic
    const distantRoast = 'I would never do that, Larry, but I feel bad you are stuck guarding hex in Atlanta.';
    expect(
      guardCruiseSpeakerIdentity(distantRoast, 'Fred', 'Maya', 'Devon', ['Maya', 'Fred', 'Eleni']),
    ).toBe(distantRoast);

    // Prompt suppresses angry-larry-hijack mic intercept when Larry is NOT cast in slot3!
    const oc076 = CRUISE_EPISODES.find((e) => e.gimmickType === 'angry-larry-hijack' && !e.includesLarryStarlink)!;
    const port76 = CRUISE_PORTS.find((p) => p.id === oc076.portId)!;
    const prompt76 = buildCruisePrompt(
      oc076,
      port76,
      getCruiseClockContext(new Date('2026-12-14T16:00:00Z'), port76),
      {
        slot1: { tag: 'MAYA', name: 'Maya', role: 'Host' },
        slot2: { tag: 'FRED', name: 'Fred', role: 'Co-Lead' },
        slot3: { tag: 'ELENI', name: 'Eleni', role: 'Local Guest' },
      },
      { includesFred: true },
    );
    expect(prompt76.system).toContain('SHIP JUMBOTRON PRANK FROM ATLANTA');
    expect(prompt76.system).toContain('ABSENT HOSTS NOT ON MIC');
    expect(prompt76.system).not.toContain('ANGRY LARRY ATLANTA INTERCEPT');

    // All 12 male parody celebs must have non-female voices (no _f suffix!)
    for (const c of CRUISE_PARODY_CELEBS) {
      expect(c.accentVoice.endsWith('_f')).toBe(false);
    }
  });

  test('all 200 scripts and 5 story arcs agree canonically that Fred is ON the never-ending cruise (zero Fred-in-Atlanta contradictions)', () => {
    const forbiddenRe =
      /(?:stuck with Fred|Atlanta with Fred|with Fred guarding|Fred and Larry (?:are|back|keeping|holding)|Larry and Fred (?:are|back|in Atlanta)|Fred is (?:probably )?asleep in Atlanta|flying home tomorrow|Tell Fred we|sends love back to Fred|Fred’s Status Report via Larry|secretly sneaking aboard)/i;

    for (const arc of CRUISE_STORY_ARCS) {
      expect(arc.summary).not.toMatch(forbiddenRe);
      for (const m of arc.milestones) {
        expect(m).not.toMatch(forbiddenRe);
      }
    }
    for (const ep of CRUISE_EPISODES) {
      const blob = JSON.stringify(ep);
      expect(blob).not.toMatch(forbiddenRe);
    }

    const ep = CRUISE_EPISODES[0]!;
    const port = CRUISE_PORTS[0]!;
    const clock = getCruiseClockContext(new Date('2026-12-14T12:00:00Z'), port);
    const { system } = buildCruisePrompt(
      ep,
      port,
      clock,
      {
        slot1: { tag: 'MARCUS', name: 'Marcus', role: 'Host' },
        slot2: { tag: 'FRED', name: 'Fred', role: 'Founder & Permanent Team Member' },
      },
      { includesFred: true },
    );
    expect(system).toContain('FRED NIX IS ON THE CRUISE SHIP');
    expect(system).toContain('THE NEVER-ENDING CRUISE');
    expect(system).toContain('FRED NEVER CURSES');
  });

  test('computeForecastAirDate forecasts exact listener air time from FIFO queue lead + render floor + speaker delay', () => {
    const t0 = Date.parse('2026-12-14T11:43:00Z'); // 6:43:00 AM EST
    // Queue-bound case: 382.8s (~6m23s) queued ahead (> 70s render) -> airs at +395s (6:49:35 -> rounds to 6:50 AM EST!)
    const queued = computeForecastAirDate(t0, 382.8, 70, 12);
    expect(queued.offsetSec).toBe(395);
    const miami = CRUISE_PORTS.find((p) => p.id === 'miami')!;
    const clockQueued = getCruiseClockContext(queued.airDate, miami);
    expect(clockQueued.portLocalLabel).toContain('6:50 AM Eastern Standard Time');

    // Render-bound case: short 15s priority queue (< 70s render) -> airs when render finishes + 12s = +82s (6:44:22 -> 6:44 AM)
    const shortQ = computeForecastAirDate(t0, 15, 70, 12);
    expect(shortQ.offsetSec).toBe(82);
    const clockShort = getCruiseClockContext(shortQ.airDate, miami);
    expect(clockShort.portLocalLabel).toContain('6:44 AM Eastern Standard Time');
  });
});
