import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_TV_CAM_DELAY_MS,
  DEFAULT_WEB_CAM_DELAY_MS,
  LIVE_BOOTH_PRESETS,
  LiveBoothManager,
  clampCountdownSec,
  clampSyncDelayMs,
  normalizeLiveBoothMode,
} from './live-booth.ts';

describe('LiveBoothManager ("Fred\'s Going Live 3... 2... 1..." Core Engine)', () => {
  test('full 3...2...1... countdown -> live -> wrapping -> idle lifecycle with session history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-booth-'));
    try {
      const mgr = new LiveBoothManager({ stateDir: dir, heartbeatTimeoutMs: 10_000, wrappingDurationMs: 2_000 });
      const t0 = 1_800_000_000_000;

      // Starts idle and public state never leaks tokens
      const init = mgr.getPublicState(t0);
      expect(init.phase).toBe('idle');
      expect(init.active).toBe(false);
      expect((init as any).sessionToken).toBeUndefined();

      // Arm in standby (mic check — NOT publicly active yet)
      const armed = mgr.arm({ mode: 'builders-club', countdownSec: 3 }, t0);
      expect(armed.ok).toBe(true);
      expect(armed.sessionToken).toBeTruthy();
      expect(armed.state.phase).toBe('standby');
      expect(armed.state.active).toBe(false);
      expect(armed.state.title).toBe(LIVE_BOOTH_PRESETS['builders-club'].defaultTitle);

      // Trigger 3... 2... 1... countdown
      const cd = mgr.startCountdown({ sessionToken: armed.sessionToken, countdownSec: 3 }, t0 + 500);
      expect(cd.ok).toBe(true);
      expect(cd.state.phase).toBe('countdown');
      expect(cd.state.active).toBe(true);
      expect(cd.state.countdownRemainingSec).toBe(3);
      expect(cd.state.countdownNumber).toBe(3);

      // Tick through 3 -> 2 -> 1
      const at2 = mgr.getPublicState(t0 + 1_700);
      expect(at2.phase).toBe('countdown');
      expect(at2.countdownNumber).toBe(2);

      const at1 = mgr.getPublicState(t0 + 2_700);
      expect(at1.phase).toBe('countdown');
      expect(at1.countdownNumber).toBe(1);

      // Crosses 0 -> automatically transitions to LIVE!
      const live0 = mgr.getPublicState(t0 + 3_500);
      expect(live0.phase).toBe('live');
      expect(live0.active).toBe(true);
      expect(live0.countdownNumber).toBeNull();
      expect(live0.liveElapsedSec).toBe(0);

      // Heartbeat updates VU peakDb and keeps live session healthy
      const hb = mgr.heartbeat({ sessionToken: armed.sessionToken, peakDb: -11.4 }, t0 + 8_500);
      expect(hb.ok).toBe(true);
      expect(hb.state.peakDb).toBe(-11.4);
      expect(hb.state.liveElapsedSec).toBe(5);

      // Wrong token cannot heartbeat or end the live session
      const badHb = mgr.heartbeat({ sessionToken: 'wrong-token' }, t0 + 9_000);
      expect(badHb.ok).toBe(false);
      const badEnd = mgr.endLive({ sessionToken: 'wrong-token' }, t0 + 9_000);
      expect(badEnd.ok).toBe(false);

      // Valid End Live transitions to wrapping, archives session, then settles to idle
      const ended = mgr.endLive({ sessionToken: armed.sessionToken }, t0 + 18_500);
      expect(ended.ok).toBe(true);
      expect(ended.state.phase).toBe('wrapping');
      expect(ended.lastSession?.durationSec).toBe(15);
      expect(ended.lastSession?.endReason).toBe('studio-ended');

      const settled = mgr.getPublicState(t0 + 21_000);
      expect(settled.phase).toBe('idle');
      expect(settled.active).toBe(false);
      expect(settled.recentSessions.length).toBe(1);
      expect(settled.recentSessions[0]?.durationSec).toBe(15);

      // Persists across restart cleanly
      await mgr.flush();
      const mgr2 = new LiveBoothManager({ stateDir: dir });
      await mgr2.load(t0 + 22_000);
      expect(mgr2.getPublicState(t0 + 22_000).recentSessions.length).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('dead-man heartbeat watchdog auto-ends live booth cleanly if Fred browser drops', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-booth-wd-'));
    try {
      const mgr = new LiveBoothManager({ stateDir: dir, heartbeatTimeoutMs: 6_000 });
      const t0 = 1_800_000_000_000;

      const cd = mgr.startCountdown({ mode: 'drop-in', title: 'Quick Test', countdownSec: 3 }, t0);
      expect(cd.ok).toBe(true);
      expect(mgr.getPublicState(t0 + 3_000).phase).toBe('live');

      // Still alive within 6s timeout
      expect(mgr.getPublicState(t0 + 8_500).phase).toBe('live');

      // Past timeout with zero heartbeats -> automatically hands back to AI station!
      const recovered = mgr.getPublicState(t0 + 9_500);
      expect(recovered.phase).toBe('idle');
      expect(recovered.active).toBe(false);
      expect(recovered.recentSessions[0]?.endReason).toBe('heartbeat-timeout');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('aborting countdown returns immediately to idle without logging a live broadcast', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-booth-abort-'));
    try {
      const mgr = new LiveBoothManager({ stateDir: dir });
      const t0 = 1_800_000_000_000;
      const cd = mgr.startCountdown({ countdownSec: 10, title: 'Aborted Test' }, t0);
      expect(cd.state.phase).toBe('countdown');

      const aborted = mgr.cancel({ sessionToken: cd.sessionToken }, t0 + 2_000);
      expect(aborted.ok).toBe(true);
      expect(aborted.state.phase).toBe('idle');
      expect(aborted.state.recentSessions.length).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('helpers clamp countdown bounds and normalize preset modes safely', () => {
    expect(clampCountdownSec(1)).toBe(3);
    expect(clampCountdownSec(999)).toBe(60);
    expect(clampCountdownSec('nope', 10)).toBe(10);
    expect(normalizeLiveBoothMode('builders')).toBe('builders-club');
    expect(normalizeLiveBoothMode('breaking')).toBe('breaking');
    expect(normalizeLiveBoothMode('custom')).toBe('custom');
    expect(normalizeLiveBoothMode('anything-else')).toBe('drop-in');
    expect(clampSyncDelayMs(-500)).toBe(0);
    expect(clampSyncDelayMs(99_999)).toBe(10_000);
    expect(clampSyncDelayMs('bad', 3900)).toBe(3900);
  });

  test('persists A/V lip-sync delay offsets across endLive, idle transitions, and disk reloads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-booth-sync-'));
    try {
      const mgr = new LiveBoothManager({ stateDir: dir });
      const t0 = 1_800_000_000_000;
      expect(mgr.getSyncConfig()).toEqual({
        tvCamDelayMs: DEFAULT_TV_CAM_DELAY_MS,
        webCamDelayMs: DEFAULT_WEB_CAM_DELAY_MS,
      });

      const updated = mgr.setSyncConfig({ tvCamDelayMs: 4150, webCamDelayMs: 4750 }, t0);
      expect(updated.tvCamDelayMs).toBe(4150);
      expect(updated.webCamDelayMs).toBe(4750);

      // Survives countdown -> live -> endLive -> wrapping -> idle
      const cd = mgr.startCountdown({ countdownSec: 3 }, t0);
      mgr.getPublicState(t0 + 3_500);
      const ended = mgr.endLive({ sessionToken: cd.sessionToken }, t0 + 10_000);
      expect(ended.state.phase).toBe('wrapping');
      expect(ended.state.tvCamDelayMs).toBe(4150);
      expect(ended.state.webCamDelayMs).toBe(4750);
      // Wrapping window stays open long enough to drain delayed video frames
      expect(mgr.getPublicState(t0 + 14_000).phase).toBe('wrapping');
      const idle = mgr.getPublicState(t0 + 17_000);
      expect(idle.phase).toBe('idle');
      expect(idle.tvCamDelayMs).toBe(4150);
      expect(idle.webCamDelayMs).toBe(4750);

      await mgr.flush();
      const mgr2 = new LiveBoothManager({ stateDir: dir });
      await mgr2.load(t0 + 18_000);
      expect(mgr2.getSyncConfig()).toEqual({ tvCamDelayMs: 4150, webCamDelayMs: 4750 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('server routes gate all live-booth mutations behind Verified Fred Studio Mode and UI scripts parse cleanly', () => {
    const serverTs = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8');
    for (const ep of [
      '/api/live-booth/arm',
      '/api/live-booth/countdown',
      '/api/live-booth/heartbeat',
      '/api/live-booth/cancel',
      '/api/live-booth/end',
      '/api/live-booth/sync',
    ]) {
      const idx = serverTs.indexOf(`if (path === '${ep}' && req.method === 'POST')`);
      expect(idx).toBeGreaterThan(0);
      expect(serverTs.slice(idx, idx + 320)).toContain('!isDirectVerifiedFred(req, peerIp)');
      expect(serverTs.slice(idx, idx + 320)).toContain('status: 403');
    }
    expect(serverTs).toContain('liveBooth: liveBooth.getPublicState()');
    expect(serverTs).toContain("if (path === '/internal/live-booth/harbor' && req.method === 'POST')");
    expect(serverTs).toContain("if (path === '/api/live-booth/ws' && req.method === 'GET')");
    expect(serverTs).toContain('!isDirectVerifiedFred(req, peerIp) || !liveBooth.verifySessionToken(token)');
    expect(serverTs).toContain("if (path === '/api/live-booth/cam.mjpg' && req.method === 'GET')");
    expect(serverTs).toContain("if (path === '/api/live-booth/cam.jpg' && req.method === 'GET')");

    const radioLiq = readFileSync(join(import.meta.dir, '../radio.liq'), 'utf8');
    expect(radioLiq).toContain('settings.harbor.bind_addrs.set(["127.0.0.1"])');
    expect(radioLiq).toContain('live_booth = input.harbor(');
    expect(radioLiq).toContain('[live_booth, shows, buffer_music, fallback_bumpers, blank(duration=2.0)]');

    const edgeNginx = readFileSync(join(import.meta.dir, '../deploy/edge/nginx-nixfm-edge.conf'), 'utf8');
    expect(edgeNginx).toContain('location = /api/live-booth/ws');
    expect(edgeNginx).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(edgeNginx).toContain('location = /api/live-booth/cam.mjpg');

    const indexHtml = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
    expect(indexHtml).toContain('id="liveBoothBtn"');
    expect(indexHtml).toContain('id="liveBoothModal"');
    expect(indexHtml).toContain('id="liveBoothCountdownStage"');
    expect(indexHtml).toContain('id="liveBoothOnAirBar"');
    expect(indexHtml).toContain('id="lbMicSelect"');
    expect(indexHtml).toContain('id="lbCamSelect"');
    expect(indexHtml).toContain('id="lbOutSelect"');
    expect(indexHtml).toContain('System Default Microphone');
    expect(indexHtml).toContain('System Default Camera');
    expect(indexHtml).toContain('System Default Sound Output');
    expect(indexHtml).toContain('id="liveBoothHeroCam"');
    expect(indexHtml).toContain('setSinkId');
    expect(indexHtml).toContain('body.tv-mode #liveBoothBtn');
    expect(indexHtml).toContain('body.has-live-booth .shell');
    for (const m of indexHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
    }

    const teslaHtml = readFileSync(join(import.meta.dir, '../public/v2/tesla.html'), 'utf8');
    expect(teslaHtml).toContain("FRED'S GOING LIVE IN");
    expect(teslaHtml).toContain('id="tLiveCam"');
    expect(teslaHtml).toContain('d.liveBooth');
    for (const m of teslaHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
    }
  });
});
