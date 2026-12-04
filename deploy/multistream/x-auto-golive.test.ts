import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkProfileLock,
  defaultAutoGoLiveState,
  evaluateRecoveryDecision,
  runStudioPilot,
  type GuardConfig,
} from './x-auto-golive.ts';

const GUARD_CFG: GuardConfig = {
  enabled: true,
  requiredDeadChecks: 3,
  cooldownSec: 1800,
  maxPerDay: 2,
};

describe('evaluateRecoveryDecision (watchdog circuit breaker)', () => {
  test('skips when disabled or relay is unhealthy', () => {
    const base = defaultAutoGoLiveState('2026-12-03');
    const now = Date.parse('2026-12-03T18:00:00Z');

    const d1 = evaluateRecoveryDecision(base, 'TIMED_OUT', now, { ...GUARD_CFG, enabled: false });
    expect(d1.action).toBe('skip');
    expect(d1.nextState.consecutiveDeadChecks).toBe(0);

    const d2 = evaluateRecoveryDecision(
      { ...base, consecutiveDeadChecks: 2 },
      'TIMED_OUT',
      now,
      GUARD_CFG,
      { xLiveStreaming: false, xLiveQuickDrops: 0 },
    );
    expect(d2.action).toBe('skip');
    expect(d2.nextState.consecutiveDeadChecks).toBe(0);

    const d3 = evaluateRecoveryDecision(
      { ...base, consecutiveDeadChecks: 2 },
      'TIMED_OUT',
      now,
      GUARD_CFG,
      { xLiveStreaming: true, xLiveQuickDrops: 1 },
    );
    expect(d3.action).toBe('skip');
    expect(d3.nextState.consecutiveDeadChecks).toBe(0);
  });

  test('ignores transient UNKNOWN without incrementing dead checks and resets on RUNNING', () => {
    const now = Date.parse('2026-12-03T18:00:00Z');
    const s1 = { ...defaultAutoGoLiveState('2026-12-03'), consecutiveDeadChecks: 1 };

    const u = evaluateRecoveryDecision(s1, 'UNKNOWN', now, GUARD_CFG);
    expect(u.action).toBe('skip');
    expect(u.nextState.consecutiveDeadChecks).toBe(1);

    const ok = evaluateRecoveryDecision(u.nextState, 'RUNNING', now, GUARD_CFG);
    expect(ok.action).toBe('skip');
    expect(ok.nextState.consecutiveDeadChecks).toBe(0);
  });

  test('requires 3 consecutive TIMED_OUT checks, then respects cooldown and daily cap', () => {
    const t0 = Date.parse('2026-12-03T18:00:00Z');
    let state = defaultAutoGoLiveState('2026-12-03');

    const c1 = evaluateRecoveryDecision(state, 'TIMED_OUT', t0, GUARD_CFG);
    expect(c1.action).toBe('skip');
    expect(c1.nextState.consecutiveDeadChecks).toBe(1);

    const c2 = evaluateRecoveryDecision(c1.nextState, 'TIMED_OUT', t0 + 120_000, GUARD_CFG);
    expect(c2.action).toBe('skip');
    expect(c2.nextState.consecutiveDeadChecks).toBe(2);

    const c3 = evaluateRecoveryDecision(c2.nextState, 'TIMED_OUT', t0 + 240_000, GUARD_CFG);
    expect(c3.action).toBe('trigger');
    expect(c3.nextState.consecutiveDeadChecks).toBe(3);

    // Simulate attempt recorded -> inside 30m cooldown must skip
    const afterAttempt = { ...c3.nextState, lastAttemptAtMs: t0 + 240_000, attemptsToday: 1 };
    const cool = evaluateRecoveryDecision(afterAttempt, 'TIMED_OUT', t0 + 360_000, GUARD_CFG);
    expect(cool.action).toBe('skip');
    expect(cool.reason).toContain('cooldown');

    // Past cooldown and at daily cap -> skip
    const capped = evaluateRecoveryDecision(
      { ...afterAttempt, attemptsToday: 2 },
      'TIMED_OUT',
      t0 + 3_000_000,
      GUARD_CFG,
    );
    expect(capped.action).toBe('skip');
    expect(capped.reason).toContain('daily');

    // Next Eastern day resets daily cap -> trigger
    const nextDayMs = Date.parse('2026-12-04T15:00:00Z');
    const nextDay = evaluateRecoveryDecision(
      { ...afterAttempt, attemptsToday: 2, consecutiveDeadChecks: 2 },
      'ENDED',
      nextDayMs,
      GUARD_CFG,
    );
    expect(nextDay.action).toBe('trigger');
    expect(nextDay.nextState.attemptsToday).toBe(0);
  });

  test('latches off on needsLoginLatched unless forced', () => {
    const now = Date.parse('2026-12-03T18:00:00Z');
    const latched = {
      ...defaultAutoGoLiveState('2026-12-03'),
      consecutiveDeadChecks: 3,
      needsLoginLatched: true,
    };
    const skip = evaluateRecoveryDecision(latched, 'TIMED_OUT', now, GUARD_CFG);
    expect(skip.action).toBe('skip');
    expect(skip.nextState.lastAction).toBe('latched_needs_login');

    const forced = evaluateRecoveryDecision(latched, 'TIMED_OUT', now, GUARD_CFG, {
      force: true,
      xLiveStreaming: true,
      xLiveQuickDrops: 0,
    });
    expect(forced.action).toBe('trigger');
  });
});

// Build a realistic mock of studio.x.com/live modeling the verified X Live Studio DOM
function renderMockStudioHtml(scenario: string): string {
  if (scenario === 'login') {
    return `<!doctype html><html><body><h1>Sign in to X</h1><form><input name="text" /><input name="password" type="password" /></form></body></html>`;
  }
  if (scenario === 'challenge') {
    return `<!doctype html><html><body><h1>Verify you are human</h1><p>Complete the challenge to continue.</p><iframe title="Arkose challenge" src="about:blank" width="300" height="200"></iframe></body></html>`;
  }

  const alreadyLive = scenario === 'already_live';
  const gusOnly = scenario === 'gus_only';
  const sourceOff = scenario === 'source_off';
  const newBroadcastId = '1vAxR9kLmN2pQ';

  return `<!doctype html>
<html>
<head>
<style>
  body { font-family: sans-serif; margin: 0; display: flex; }
  nav { width: 160px; padding: 12px; }
  main { flex: 1; padding: 16px; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  .dot.green { background: rgb(16, 185, 129); }
  .dot.grey { background: rgb(148, 163, 184); }
  .hidden { display: none; }
</style>
</head>
<body>
  <!-- Sidebar nav has a literal "Live" item to prove we NEVER false-positive on nav! -->
  <nav role="navigation">
    <a href="/library">Library</a>
    <a href="/live"><span>Live</span></a>
    <a href="/live/sources">Sources</a>
  </nav>
  <main>
    <h1>Livestreams</h1>
    <button id="newBtn">New Livestream</button>
    <div id="list">
      ${
        alreadyLive
          ? `<div class="row"><a href="/live/2onKAWbrLoWPbe">NIX/FM 2.0 Live</a> <span class="badge">Live</span></div>`
          : `<div class="row"><a href="/live/9oldDead12345">NIX/FM 2.0 Live</a> <span class="badge">Ended</span></div>`
      }
    </div>
    <div id="dlg" role="dialog" aria-label="Create Livestream" class="hidden">
      <h2>Create Livestream</h2>
      <button aria-label="Close" id="closeBtn">Close</button>
      <div role="tablist">
        <button role="tab" aria-selected="true" data-tab="details">Details</button>
        <button role="tab" aria-selected="false" data-tab="audience">Audience</button>
        <button role="tab" aria-selected="false" data-tab="post">Post</button>
      </div>
      <div id="pane-details">
        <input id="broadcast-title" placeholder="Enter a title..." value="" />
        <button id="sourceCombo" role="combobox" aria-label="Source">
          <span class="dot ${gusOnly ? 'green' : 'grey'}"></span>Gus
        </button>
        <div id="sourceMenu" class="hidden">
          <div role="option" data-name="Gus" data-green="${gusOnly ? '1' : '0'}">
            <span class="dot ${gusOnly ? 'green' : 'grey'}"></span>Gus
          </div>
          ${
            gusOnly
              ? ''
              : `<div role="option" data-name="NIXFM" data-green="${sourceOff ? '0' : '1'}">
                   <span class="dot ${sourceOff ? 'grey' : 'green'}"></span>NIXFM
                 </div>`
          }
        </div>
      </div>
      <div id="pane-audience" class="hidden">
        <div role="radiogroup" aria-label="Visibility">
          <span role="radio" aria-label="Public" aria-checked="true">Public</span>
          <span role="radio" aria-label="Private" aria-checked="false">Private</span>
        </div>
      </div>
      <div id="pane-post" class="hidden">
        <textarea aria-label="Post text" id="postText"></textarea>
      </div>
      <button id="goLiveBtn" disabled aria-describedby="goReason">Go Live</button>
      <span id="goReason">Add a title to go live.</span>
    </div>
  </main>
  <script>
    window.__goLiveClicks = 0;
    const state = {
      title: '',
      postText: '',
      source: 'Gus',
      sourceGreen: ${gusOnly ? 'true' : 'false'},
      visibility: 'public',
      tab: 'details'
    };
    const dlg = document.getElementById('dlg');
    const titleEl = document.getElementById('broadcast-title');
    const postEl = document.getElementById('postText');
    const combo = document.getElementById('sourceCombo');
    const menu = document.getElementById('sourceMenu');
    const goBtn = document.getElementById('goLiveBtn');
    const goReason = document.getElementById('goReason');

    function sync() {
      ['details', 'audience', 'post'].forEach(t => {
        document.getElementById('pane-' + t).classList.toggle('hidden', state.tab !== t);
        document.querySelector('[data-tab="' + t + '"]').setAttribute('aria-selected', state.tab === t ? 'true' : 'false');
      });
      combo.innerHTML = '<span class="dot ' + (state.sourceGreen ? 'green' : 'grey') + '"></span>' + state.source;
      if (!state.title.trim()) {
        goBtn.disabled = true;
        goReason.textContent = 'Add a title to go live.';
      } else if (!state.sourceGreen) {
        goBtn.disabled = true;
        goReason.textContent = 'Your source must be on to go live.';
      } else {
        goBtn.disabled = false;
        goReason.textContent = '';
      }
    }

    document.getElementById('newBtn').addEventListener('click', () => { dlg.classList.remove('hidden'); sync(); });
    document.getElementById('closeBtn').addEventListener('click', () => { dlg.classList.add('hidden'); });
    titleEl.addEventListener('input', () => { state.title = titleEl.value; sync(); });
    postEl.addEventListener('input', () => { state.postText = postEl.value; sync(); });

    document.querySelectorAll('[role=tab]').forEach(btn => {
      btn.addEventListener('click', () => { state.tab = btn.dataset.tab; sync(); });
    });
    document.querySelectorAll('[role=radio]').forEach(rad => {
      rad.addEventListener('click', () => {
        document.querySelectorAll('[role=radio]').forEach(r => r.setAttribute('aria-checked', 'false'));
        rad.setAttribute('aria-checked', 'true');
        state.visibility = rad.getAttribute('aria-label').toLowerCase();
      });
    });
    combo.addEventListener('click', () => { menu.classList.toggle('hidden'); });
    menu.querySelectorAll('[role=option]').forEach(opt => {
      opt.addEventListener('click', () => {
        state.source = opt.dataset.name;
        state.sourceGreen = opt.dataset.green === '1';
        menu.classList.add('hidden');
        sync();
      });
    });
    goBtn.addEventListener('click', () => {
      if (goBtn.disabled) return;
      window.__goLiveClicks++;
      fetch('/_event/golive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      }).then(() => {
        history.pushState({}, '', '/live/${newBroadcastId}');
        dlg.classList.add('hidden');
      });
    });
    sync();
  </script>
</body>
</html>`;
}

describe('runStudioPilot (live headless Chromium CDP against mock X Studio)', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = '';
  let tmpRoot = '';
  let goLiveEvents: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'nixfm-xpilot-test-'));
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/_event/golive' && req.method === 'POST') {
          goLiveEvents.push((await req.json()) as Record<string, unknown>);
          return new Response('ok');
        }
        if (url.pathname === '/i/flow/login') {
          return new Response(renderMockStudioHtml('login'), {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        const scenario = url.searchParams.get('s') || 'happy';
        if (scenario === 'redirect_login') {
          return Response.redirect(`${baseUrl}/i/flow/login`, 302);
        }
        return new Response(renderMockStudioHtml(scenario), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    server?.stop(true);
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  });

  test(
    'happy path: opens New Livestream, sets Title + Public + Post text + selects NIXFM (not Gus), clicks Go Live, resolves tweet_id',
    async () => {
      goLiveEvents = [];
      const profileDir = join(tmpRoot, 'prof-happy');
      const res = await runStudioPilot(
        {
          studioUrl: `${baseUrl}/live?s=happy`,
          profileDir,
          chromiumBin: '/usr/bin/chromium',
          title: 'NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!',
          postText: 'NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!',
          sourceName: 'NIXFM',
          visibility: 'public',
          dryRun: false,
          checkDialogOnDryRun: false,
          tickMs: 80,
          maxWaitMs: 12_000,
          sourceWaitMs: 6_000,
          verifyBroadcastIds: true,
        },
        {
          verifyBroadcasts: async (ids) =>
            Object.fromEntries(ids.map((id) => [id, { broadcastId: id, state: 'ENDED', tweetId: '', status: '' }])),
          waitBroadcastTweet: async (id) => ({
            broadcastId: id,
            state: 'RUNNING',
            tweetId: '2129999999999999999',
            status: 'NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!',
          }),
        },
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe('went_live');
      expect(res.broadcastId).toBe('1vAxR9kLmN2pQ');
      expect(res.tweetId).toBe('2129999999999999999');
      expect(res.tweetUrl).toBe('https://x.com/NixFred/status/2129999999999999999');
      expect(res.source).toBe('NIXFM');
      expect(res.sourceGreen).toBe(true);
      expect(goLiveEvents.length).toBe(1);
      expect(goLiveEvents[0].title).toBe('NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!');
      expect(goLiveEvents[0].postText).toBe('NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!');
      expect(goLiveEvents[0].source).toBe('NIXFM');
      expect(goLiveEvents[0].visibility).toBe('public');
    },
    30_000,
  );

  test(
    'dry-run completes full form check and closes dialog WITHOUT clicking Go Live',
    async () => {
      goLiveEvents = [];
      const profileDir = join(tmpRoot, 'prof-dry');
      const res = await runStudioPilot(
        {
          studioUrl: `${baseUrl}/live?s=happy`,
          profileDir,
          chromiumBin: '/usr/bin/chromium',
          title: 'NIX/FM Dry Run',
          postText: 'NIX/FM Dry Run Post',
          sourceName: 'NIXFM',
          visibility: 'public',
          dryRun: true,
          checkDialogOnDryRun: true,
          tickMs: 80,
          maxWaitMs: 12_000,
          sourceWaitMs: 6_000,
          verifyBroadcastIds: false,
        },
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe('dry_run_ready');
      expect(res.source).toBe('NIXFM');
      expect(res.sourceGreen).toBe(true);
      expect(res.postText).toBe('NIX/FM Dry Run Post');
      expect(goLiveEvents.length).toBe(0);
    },
    30_000,
  );

  test(
    'aborts with already_live when an existing broadcast is RUNNING (zero duplicate created)',
    async () => {
      goLiveEvents = [];
      const profileDir = join(tmpRoot, 'prof-already');
      const res = await runStudioPilot(
        {
          studioUrl: `${baseUrl}/live?s=already_live`,
          profileDir,
          chromiumBin: '/usr/bin/chromium',
          title: 'NIX/FM',
          postText: 'NIX/FM',
          sourceName: 'NIXFM',
          visibility: 'public',
          dryRun: false,
          checkDialogOnDryRun: false,
          tickMs: 80,
          maxWaitMs: 12_000,
          sourceWaitMs: 6_000,
          verifyBroadcastIds: true,
        },
        {
          verifyBroadcasts: async () => ({
            '2onKAWbrLoWPbe': {
              broadcastId: '2onKAWbrLoWPbe',
              state: 'RUNNING',
              tweetId: '2128713127466250478',
              status: 'NIX/FM 2.0',
            },
          }),
        },
      );

      expect(res.ok).toBe(true);
      expect(res.status).toBe('already_live');
      expect(res.broadcastId).toBe('2onKAWbrLoWPbe');
      expect(res.tweetId).toBe('2128713127466250478');
      expect(goLiveEvents.length).toBe(0);
    },
    30_000,
  );

  test(
    'refuses to hijack MOBS Gus source when NIXFM is missing',
    async () => {
      goLiveEvents = [];
      const profileDir = join(tmpRoot, 'prof-wrong-src');
      const res = await runStudioPilot({
        studioUrl: `${baseUrl}/live?s=gus_only`,
        profileDir,
        chromiumBin: '/usr/bin/chromium',
        title: 'NIX/FM',
        postText: '',
        sourceName: 'NIXFM',
        visibility: 'public',
        dryRun: false,
        checkDialogOnDryRun: false,
        tickMs: 80,
        maxWaitMs: 12_000,
        sourceWaitMs: 6_000,
        verifyBroadcastIds: false,
      });

      expect(res.ok).toBe(false);
      expect(res.status).toBe('source_not_found');
      expect(goLiveEvents.length).toBe(0);
    },
    30_000,
  );

  test(
    'stops immediately on login redirect and CAPTCHA/challenge without retrying or bypassing',
    async () => {
      const loginRes = await runStudioPilot({
        studioUrl: `${baseUrl}/live?s=redirect_login`,
        profileDir: join(tmpRoot, 'prof-login'),
        chromiumBin: '/usr/bin/chromium',
        title: 'NIX/FM',
        postText: '',
        sourceName: 'NIXFM',
        visibility: 'public',
        dryRun: false,
        checkDialogOnDryRun: false,
        tickMs: 80,
        maxWaitMs: 8_000,
        sourceWaitMs: 4_000,
        verifyBroadcastIds: false,
      });
      expect(loginRes.ok).toBe(false);
      expect(loginRes.status).toBe('needs_login');

      const challengeRes = await runStudioPilot({
        studioUrl: `${baseUrl}/live?s=challenge`,
        profileDir: join(tmpRoot, 'prof-challenge'),
        chromiumBin: '/usr/bin/chromium',
        title: 'NIX/FM',
        postText: '',
        sourceName: 'NIXFM',
        visibility: 'public',
        dryRun: false,
        checkDialogOnDryRun: false,
        tickMs: 80,
        maxWaitMs: 8_000,
        sourceWaitMs: 4_000,
        verifyBroadcastIds: false,
      });
      expect(challengeRes.ok).toBe(false);
      expect(challengeRes.status).toBe('challenge_blocked');
    },
    30_000,
  );

  test(
    'reports source_offline cleanly if NIXFM stays grey past sourceWaitMs',
    async () => {
      goLiveEvents = [];
      const res = await runStudioPilot({
        studioUrl: `${baseUrl}/live?s=source_off`,
        profileDir: join(tmpRoot, 'prof-src-off'),
        chromiumBin: '/usr/bin/chromium',
        title: 'NIX/FM',
        postText: 'NIX/FM',
        sourceName: 'NIXFM',
        visibility: 'public',
        dryRun: true,
        checkDialogOnDryRun: true,
        tickMs: 80,
        maxWaitMs: 6_000,
        sourceWaitMs: 600,
        verifyBroadcastIds: false,
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe('source_offline');
      expect(res.reason).toContain('source must be on');
      expect(goLiveEvents.length).toBe(0);
    },
    30_000,
  );

  test('checkProfileLock detects live PID and cleans up stale SingletonLock', async () => {
    const liveDir = await mkdtemp(join(tmpRoot, 'lock-live-'));
    await symlink(`testhost-${process.pid}`, join(liveDir, 'SingletonLock'));
    const liveLock = await checkProfileLock(liveDir);
    expect(liveLock.locked).toBe(true);
    expect(liveLock.pid).toBe(process.pid);

    const staleDir = await mkdtemp(join(tmpRoot, 'lock-stale-'));
    await symlink('testhost-99999999', join(staleDir, 'SingletonLock'));
    const staleLock = await checkProfileLock(staleDir);
    expect(staleLock.locked).toBe(false);
  });
});
