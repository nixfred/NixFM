// NIX/FM "Fred's Going Live 3... 2... 1..." Studio Booth State Machine & Watchdog
// Phase 1 Foundation: Verified-Fred Go-Live Booth lifecycle, 3...2...1... countdown synchronization,
// dead-man heartbeat watchdog (zero dead-air guarantee), atomic disk persistence, and Liquidsoap
// harbor readiness hooks for Phase 2 live audio ingest & automatic Broadcast Library clipping.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type LiveBoothPhase = 'idle' | 'standby' | 'countdown' | 'live' | 'wrapping';
export type LiveBoothMode = 'drop-in' | 'builders-club' | 'breaking' | 'custom';

export interface LiveBoothPreset {
  mode: LiveBoothMode;
  label: string;
  defaultTitle: string;
  defaultSubtitle: string;
  defaultCountdownSec: number;
}

export const LIVE_BOOTH_PRESETS: Record<LiveBoothMode, LiveBoothPreset> = {
  'drop-in': {
    mode: 'drop-in',
    label: 'Quick Booth Drop-In',
    defaultTitle: 'Fred Live in the NIX/FM Booth',
    defaultSubtitle: 'Live Studio Mic Drop-In · Atlanta, GA',
    defaultCountdownSec: 3,
  },
  'builders-club': {
    mode: 'builders-club',
    label: 'Sunday Builders Club',
    defaultTitle: 'Sunday Builders Club — LIVE Simulcast',
    defaultSubtitle: 'Fred & Builders Live on NIX/FM · YouTube & X Simulcast',
    defaultCountdownSec: 10,
  },
  breaking: {
    mode: 'breaking',
    label: 'Breaking Studio Break-In',
    defaultTitle: 'BREAKING: Fred Stepping Into the Booth',
    defaultSubtitle: 'Live Emergency Tech & Station Update',
    defaultCountdownSec: 3,
  },
  custom: {
    mode: 'custom',
    label: 'Custom Live Segment',
    defaultTitle: 'Fred Live on NIX/FM',
    defaultSubtitle: 'Live from the Nix Universe Studio',
    defaultCountdownSec: 3,
  },
};

export interface LiveBoothHistoryEntry {
  sessionId: string;
  mode: LiveBoothMode;
  title: string;
  subtitle: string;
  startedAt: string;
  endedAt: string;
  durationSec: number;
  autoSaveToLibrary: boolean;
  rehearsalOnly: boolean;
  endReason: string;
}

export interface LiveBoothPublicState {
  phase: LiveBoothPhase;
  active: boolean;
  sessionId: string | null;
  hostName: string;
  mode: LiveBoothMode;
  title: string;
  subtitle: string;
  countdownSec: number;
  countdownRemainingMs: number;
  countdownRemainingSec: number;
  countdownNumber: number | null;
  goLiveAt: string | null;
  liveStartedAt: string | null;
  liveElapsedSec: number;
  autoSaveToLibrary: boolean;
  rehearsalOnly: boolean;
  audioBridgeReady: boolean;
  audioIngestConnected: boolean;
  videoActive: boolean;
  tvCamDelayMs: number;
  webCamDelayMs: number;
  lastSavedClipId: string | null;
  peakDb: number | null;
  serverNowMs: number;
  recentSessions: LiveBoothHistoryEntry[];
}

interface PersistedBoothState {
  phase: LiveBoothPhase;
  sessionId: string | null;
  sessionToken: string | null;
  hostName: string;
  mode: LiveBoothMode;
  title: string;
  subtitle: string;
  countdownSec: number;
  countdownStartedAtMs: number | null;
  goLiveAtMs: number | null;
  liveStartedAtMs: number | null;
  wrappingUntilMs: number | null;
  lastHeartbeatMs: number | null;
  autoSaveToLibrary: boolean;
  rehearsalOnly: boolean;
  audioIngestConnected: boolean;
  videoActive: boolean;
  tvCamDelayMs: number;
  webCamDelayMs: number;
  lastSavedClipId: string | null;
  peakDb: number | null;
  recentSessions: LiveBoothHistoryEntry[];
}

export interface LiveBoothStartOptions {
  mode?: string;
  title?: string;
  subtitle?: string;
  countdownSec?: number;
  autoSaveToLibrary?: boolean;
  rehearsalOnly?: boolean;
  sessionToken?: string;
  force?: boolean;
}

export interface LiveBoothConfig {
  stateDir: string;
  heartbeatTimeoutMs?: number;
  standbyTimeoutMs?: number;
  wrappingDurationMs?: number;
  audioBridgeReady?: boolean;
}

const DEFAULT_HEARTBEAT_TIMEOUT_MS = 15_000;
const DEFAULT_STANDBY_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_WRAPPING_DURATION_MS = 4_000;
const MAX_HISTORY_ENTRIES = 20;
// Calibrated live:
//   - YT/X (?tv=1): Liquidsoap input.harbor (1450ms) + Edge Icecast -> nixfm-youtube FFmpeg (2400ms) - video paint (~100ms) = 3750ms.
//   - Web (radio.nixfred.com): harbor (1450ms) + Edge Icecast 65KB burst (2730ms) + Chrome <audio> buffer (2310ms) + ingest/playback (~510ms) = 7000ms.
export const DEFAULT_TV_CAM_DELAY_MS = 3750;
export const DEFAULT_WEB_CAM_DELAY_MS = 7000;

export function clampSyncDelayMs(raw: unknown, fallback = DEFAULT_TV_CAM_DELAY_MS): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(10_000, Math.max(0, Math.round(n)));
}

function cleanLine(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeLiveBoothMode(raw: unknown): LiveBoothMode {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'builders-club' || s === 'builders' || s === 'sunday') return 'builders-club';
  if (s === 'breaking' || s === 'alert') return 'breaking';
  if (s === 'custom') return 'custom';
  return 'drop-in';
}

export function clampCountdownSec(raw: unknown, fallback = 3): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(60, Math.max(3, Math.round(n)));
}

function safeTokenEq(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function emptyState(
  tvCamDelayMs = clampSyncDelayMs(process.env.LIVE_BOOTH_TV_CAM_DELAY_MS, DEFAULT_TV_CAM_DELAY_MS),
  webCamDelayMs = clampSyncDelayMs(process.env.LIVE_BOOTH_WEB_CAM_DELAY_MS, DEFAULT_WEB_CAM_DELAY_MS),
): PersistedBoothState {
  return {
    phase: 'idle',
    sessionId: null,
    sessionToken: null,
    hostName: 'Fred',
    mode: 'drop-in',
    title: '',
    subtitle: '',
    countdownSec: 3,
    countdownStartedAtMs: null,
    goLiveAtMs: null,
    liveStartedAtMs: null,
    wrappingUntilMs: null,
    lastHeartbeatMs: null,
    autoSaveToLibrary: true,
    rehearsalOnly: true,
    audioIngestConnected: false,
    videoActive: false,
    tvCamDelayMs,
    webCamDelayMs,
    lastSavedClipId: null,
    peakDb: null,
    recentSessions: [],
  };
}

export class LiveBoothManager {
  private readonly statePath: string;
  private readonly heartbeatTimeoutMs: number;
  private readonly standbyTimeoutMs: number;
  private readonly wrappingDurationMs: number;
  private readonly customWrappingDuration: boolean;
  private readonly audioBridgeReady: boolean;
  private state: PersistedBoothState = emptyState();
  private persistChain: Promise<void> = Promise.resolve();
  private audioDisconnectedAtMs: number | null = null;

  constructor(cfg: LiveBoothConfig) {
    this.statePath = join(cfg.stateDir, 'live-booth-state.json');
    this.heartbeatTimeoutMs = Math.max(3_000, Number(cfg.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS));
    this.standbyTimeoutMs = Math.max(30_000, Number(cfg.standbyTimeoutMs ?? DEFAULT_STANDBY_TIMEOUT_MS));
    this.customWrappingDuration = cfg.wrappingDurationMs !== undefined;
    this.wrappingDurationMs = Math.max(500, Number(cfg.wrappingDurationMs ?? DEFAULT_WRAPPING_DURATION_MS));
    this.audioBridgeReady = Boolean(cfg.audioBridgeReady);
  }

  async load(nowMs = Date.now()): Promise<void> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedBoothState>;
      if (parsed && typeof parsed === 'object') {
        const base = emptyState();
        this.state = {
          ...base,
          ...parsed,
          // A newly started server process has zero live audio WebSocket/FFmpeg bridge yet!
          // Never inherit stale audioIngestConnected=true across restarts or phase='live' can stick forever.
          audioIngestConnected: false,
          videoActive: false,
          tvCamDelayMs: clampSyncDelayMs(parsed.tvCamDelayMs, base.tvCamDelayMs),
          webCamDelayMs: clampSyncDelayMs(parsed.webCamDelayMs, base.webCamDelayMs),
          recentSessions: Array.isArray(parsed.recentSessions)
            ? parsed.recentSessions.slice(0, MAX_HISTORY_ENTRIES)
            : [],
        };
        if (this.state.phase === 'live' && this.audioBridgeReady) {
          this.audioDisconnectedAtMs = this.state.lastHeartbeatMs ?? nowMs;
        }
      }
    } catch {
      this.state = emptyState();
    }
    this.reconcile(nowMs);
  }

  private queuePersist(): void {
    const snapshot = JSON.stringify(this.state, null, 2);
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    this.persistChain = this.persistChain
      .then(async () => {
        await mkdir(dirname(this.statePath), { recursive: true });
        await writeFile(tmpPath, snapshot, 'utf8');
        await rename(tmpPath, this.statePath);
      })
      .catch(() => {});
  }

  async flush(): Promise<void> {
    await this.persistChain;
  }

  private archiveSession(nowMs: number, endReason: string): void {
    if (!this.state.sessionId || !this.state.liveStartedAtMs) return;
    const durationSec = Math.max(0, Math.round((nowMs - this.state.liveStartedAtMs) / 1000));
    const entry: LiveBoothHistoryEntry = {
      sessionId: this.state.sessionId,
      mode: this.state.mode,
      title: this.state.title || LIVE_BOOTH_PRESETS[this.state.mode].defaultTitle,
      subtitle: this.state.subtitle || LIVE_BOOTH_PRESETS[this.state.mode].defaultSubtitle,
      startedAt: new Date(this.state.liveStartedAtMs).toISOString(),
      endedAt: new Date(nowMs).toISOString(),
      durationSec,
      autoSaveToLibrary: this.state.autoSaveToLibrary,
      rehearsalOnly: this.state.rehearsalOnly,
      endReason,
    };
    this.state.recentSessions = [entry, ...this.state.recentSessions].slice(0, MAX_HISTORY_ENTRIES);
  }

  private resetToIdle(keepHistory = true): void {
    const hist = keepHistory ? this.state.recentSessions : [];
    const tvDelay = this.state.tvCamDelayMs;
    const webDelay = this.state.webCamDelayMs;
    this.audioDisconnectedAtMs = null;
    this.state = { ...emptyState(tvDelay, webDelay), recentSessions: hist };
  }

  reconcile(nowMs = Date.now()): boolean {
    let changed = false;
    const s = this.state;

    if (s.phase === 'standby') {
      if (s.lastHeartbeatMs && nowMs - s.lastHeartbeatMs > this.standbyTimeoutMs) {
        this.resetToIdle();
        changed = true;
      }
    } else if (s.phase === 'countdown') {
      if (s.lastHeartbeatMs && nowMs - s.lastHeartbeatMs > this.heartbeatTimeoutMs * 2) {
        // Studio console vanished before reaching 0 — abort cleanly rather than going live unattended.
        this.resetToIdle();
        changed = true;
      } else if (s.goLiveAtMs && nowMs >= s.goLiveAtMs) {
        s.phase = 'live';
        s.liveStartedAtMs = s.goLiveAtMs;
        s.lastHeartbeatMs = nowMs;
        changed = true;
      }
    } else if (s.phase === 'live') {
      const hbTimedOut = Boolean(
        !s.audioIngestConnected && s.lastHeartbeatMs && nowMs - s.lastHeartbeatMs > this.heartbeatTimeoutMs,
      );
      const audioTimedOut = Boolean(
        this.audioBridgeReady &&
          !s.audioIngestConnected &&
          this.audioDisconnectedAtMs !== null &&
          nowMs - this.audioDisconnectedAtMs > this.heartbeatTimeoutMs,
      );
      if (hbTimedOut || audioTimedOut) {
        this.archiveSession(nowMs, hbTimedOut ? 'heartbeat-timeout' : 'audio-timeout');
        this.resetToIdle();
        changed = true;
      }
    } else if (s.phase === 'wrapping') {
      if (!s.wrappingUntilMs || nowMs >= s.wrappingUntilMs) {
        this.resetToIdle();
        changed = true;
      }
    }

    if (changed) this.queuePersist();
    return changed;
  }

  verifySessionToken(token: string | null | undefined): boolean {
    if (!this.state.sessionToken) return false;
    return safeTokenEq(this.state.sessionToken, token);
  }

  arm(opts: LiveBoothStartOptions = {}, nowMs = Date.now()): {
    ok: boolean;
    error?: string;
    sessionToken?: string;
    state: LiveBoothPublicState;
  } {
    this.reconcile(nowMs);
    if ((this.state.phase === 'countdown' || this.state.phase === 'live') && !opts.force) {
      if (!safeTokenEq(this.state.sessionToken, opts.sessionToken)) {
        return {
          ok: false,
          error: `Booth is already ${this.state.phase}. End or cancel the current session first.`,
          state: this.getPublicState(nowMs),
        };
      }
    }

    const mode = normalizeLiveBoothMode(opts.mode ?? this.state.mode);
    const preset = LIVE_BOOTH_PRESETS[mode];
    const title = cleanLine(opts.title, 120) || preset.defaultTitle;
    const subtitle = cleanLine(opts.subtitle, 180) || preset.defaultSubtitle;
    const countdownSec = clampCountdownSec(opts.countdownSec, preset.defaultCountdownSec);
    const autoSaveToLibrary = opts.autoSaveToLibrary !== false;
    const rehearsalOnly = this.audioBridgeReady ? Boolean(opts.rehearsalOnly) : true;

    const reuseSession =
      this.state.phase === 'standby' &&
      this.state.sessionId &&
      this.state.sessionToken &&
      (opts.force || safeTokenEq(this.state.sessionToken, opts.sessionToken));

    const sessionId = reuseSession ? this.state.sessionId! : `booth-${nowMs}-${randomBytes(3).toString('hex')}`;
    const sessionToken = reuseSession ? this.state.sessionToken! : randomBytes(24).toString('hex');

    this.state = {
      ...this.state,
      phase: 'standby',
      sessionId,
      sessionToken,
      hostName: 'Fred',
      mode,
      title,
      subtitle,
      countdownSec,
      countdownStartedAtMs: null,
      goLiveAtMs: null,
      liveStartedAtMs: null,
      wrappingUntilMs: null,
      lastHeartbeatMs: nowMs,
      autoSaveToLibrary,
      rehearsalOnly,
      audioIngestConnected: false,
      peakDb: null,
    };
    this.queuePersist();
    return { ok: true, sessionToken, state: this.getPublicState(nowMs) };
  }

  startCountdown(opts: LiveBoothStartOptions = {}, nowMs = Date.now()): {
    ok: boolean;
    error?: string;
    sessionToken?: string;
    state: LiveBoothPublicState;
  } {
    this.reconcile(nowMs);
    if (this.state.phase === 'live' && !opts.force) {
      return {
        ok: false,
        error: 'Fred is already LIVE in the booth. End the live session before starting another countdown.',
        state: this.getPublicState(nowMs),
      };
    }
    if (this.state.phase === 'countdown' && !opts.force && !safeTokenEq(this.state.sessionToken, opts.sessionToken)) {
      return {
        ok: false,
        error: 'A Go-Live countdown is already running.',
        state: this.getPublicState(nowMs),
      };
    }

    const mode = normalizeLiveBoothMode(opts.mode ?? this.state.mode);
    const preset = LIVE_BOOTH_PRESETS[mode];
    const title = cleanLine(opts.title, 120) || (this.state.phase === 'standby' && this.state.title) || preset.defaultTitle;
    const subtitle =
      cleanLine(opts.subtitle, 180) || (this.state.phase === 'standby' && this.state.subtitle) || preset.defaultSubtitle;
    const countdownSec = clampCountdownSec(opts.countdownSec, preset.defaultCountdownSec);
    const autoSaveToLibrary =
      opts.autoSaveToLibrary !== undefined ? Boolean(opts.autoSaveToLibrary) : this.state.autoSaveToLibrary;
    const rehearsalOnly = this.audioBridgeReady ? Boolean(opts.rehearsalOnly) : true;

    const keepSession =
      this.state.sessionId &&
      this.state.sessionToken &&
      (this.state.phase === 'standby' || this.state.phase === 'countdown') &&
      (opts.force || safeTokenEq(this.state.sessionToken, opts.sessionToken));

    const sessionId = keepSession ? this.state.sessionId! : `booth-${nowMs}-${randomBytes(3).toString('hex')}`;
    const sessionToken = keepSession ? this.state.sessionToken! : randomBytes(24).toString('hex');

    this.state = {
      ...this.state,
      phase: 'countdown',
      sessionId,
      sessionToken,
      hostName: 'Fred',
      mode,
      title,
      subtitle,
      countdownSec,
      countdownStartedAtMs: nowMs,
      goLiveAtMs: nowMs + countdownSec * 1000,
      liveStartedAtMs: null,
      wrappingUntilMs: null,
      lastHeartbeatMs: nowMs,
      autoSaveToLibrary,
      rehearsalOnly,
      videoActive: false,
      lastSavedClipId: null,
    };
    this.queuePersist();
    return { ok: true, sessionToken, state: this.getPublicState(nowMs) };
  }

  heartbeat(
    opts: { sessionToken?: string; peakDb?: number | null; audioIngestConnected?: boolean },
    nowMs = Date.now(),
  ): { ok: boolean; error?: string; state: LiveBoothPublicState } {
    this.reconcile(nowMs);
    if (this.state.phase === 'idle' || this.state.phase === 'wrapping') {
      return { ok: false, error: 'No active booth session.', state: this.getPublicState(nowMs) };
    }
    if (!safeTokenEq(this.state.sessionToken, opts.sessionToken)) {
      return { ok: false, error: 'Invalid booth session token.', state: this.getPublicState(nowMs) };
    }
    this.state.lastHeartbeatMs = nowMs;
    if (typeof opts.peakDb === 'number' && Number.isFinite(opts.peakDb)) {
      this.state.peakDb = Math.max(-96, Math.min(0, Number(opts.peakDb.toFixed(1))));
    }
    if (typeof opts.audioIngestConnected === 'boolean' && this.audioBridgeReady) {
      const wasConnected = this.state.audioIngestConnected;
      this.state.audioIngestConnected = opts.audioIngestConnected;
      if (opts.audioIngestConnected) {
        this.audioDisconnectedAtMs = null;
      } else if (wasConnected || this.audioDisconnectedAtMs === null) {
        this.audioDisconnectedAtMs = nowMs;
      }
    }
    // Check if countdown crossed 0 on this tick
    this.reconcile(nowMs);
    return { ok: true, state: this.getPublicState(nowMs) };
  }

  cancel(
    opts: { sessionToken?: string; force?: boolean } = {},
    nowMs = Date.now(),
  ): { ok: boolean; error?: string; state: LiveBoothPublicState } {
    this.reconcile(nowMs);
    if (this.state.phase === 'idle') {
      return { ok: true, state: this.getPublicState(nowMs) };
    }
    if (this.state.phase === 'live') {
      return this.endLive({ sessionToken: opts.sessionToken, force: opts.force, reason: 'studio-ended' }, nowMs);
    }
    if (!opts.force && this.state.sessionToken && !safeTokenEq(this.state.sessionToken, opts.sessionToken)) {
      return { ok: false, error: 'Invalid booth session token.', state: this.getPublicState(nowMs) };
    }
    this.resetToIdle();
    this.queuePersist();
    return { ok: true, state: this.getPublicState(nowMs) };
  }

  endLive(
    opts: { sessionToken?: string; force?: boolean; reason?: string } = {},
    nowMs = Date.now(),
  ): { ok: boolean; error?: string; lastSession?: LiveBoothHistoryEntry; state: LiveBoothPublicState } {
    this.reconcile(nowMs);
    if (this.state.phase === 'idle') {
      return { ok: true, state: this.getPublicState(nowMs) };
    }
    if (!opts.force && this.state.sessionToken && !safeTokenEq(this.state.sessionToken, opts.sessionToken)) {
      return { ok: false, error: 'Invalid booth session token.', state: this.getPublicState(nowMs) };
    }
    const wasLive = this.state.phase === 'live';
    const endReason = cleanLine(opts.reason, 48) || 'studio-ended';
    if (wasLive) {
      const prevVideoActive = this.state.videoActive;
      const prevSessionId = this.state.sessionId;
      const tvDelay = this.state.tvCamDelayMs;
      const webDelay = this.state.webCamDelayMs;
      const wrapMs = this.customWrappingDuration
        ? this.wrappingDurationMs
        : Math.max(this.wrappingDurationMs, Math.max(tvDelay, webDelay) + 1_000);
      this.archiveSession(nowMs, endReason);
      const lastSession = this.state.recentSessions[0];
      this.state = {
        ...emptyState(tvDelay, webDelay),
        phase: 'wrapping',
        sessionId: prevSessionId,
        videoActive: prevVideoActive,
        title: lastSession?.title || '',
        subtitle: lastSession?.subtitle || '',
        wrappingUntilMs: nowMs + wrapMs,
        recentSessions: this.state.recentSessions,
      };
      this.queuePersist();
      return { ok: true, lastSession, state: this.getPublicState(nowMs) };
    }
    this.resetToIdle();
    this.queuePersist();
    return { ok: true, state: this.getPublicState(nowMs) };
  }

  setVideoActive(active: boolean): void {
    this.state.videoActive = Boolean(active);
  }

  getSyncConfig(): { tvCamDelayMs: number; webCamDelayMs: number } {
    return {
      tvCamDelayMs: this.state.tvCamDelayMs,
      webCamDelayMs: this.state.webCamDelayMs,
    };
  }

  setSyncConfig(
    opts: { tvCamDelayMs?: number; webCamDelayMs?: number },
    nowMs = Date.now(),
  ): LiveBoothPublicState {
    if (opts.tvCamDelayMs !== undefined) {
      this.state.tvCamDelayMs = clampSyncDelayMs(opts.tvCamDelayMs, this.state.tvCamDelayMs);
    }
    if (opts.webCamDelayMs !== undefined) {
      this.state.webCamDelayMs = clampSyncDelayMs(opts.webCamDelayMs, this.state.webCamDelayMs);
    }
    this.queuePersist();
    return this.getPublicState(nowMs);
  }

  setLastSavedClipId(clipId: string | null): void {
    this.state.lastSavedClipId = clipId;
    this.queuePersist();
  }

  setHarborConnected(connected: boolean, nowMs = Date.now()): LiveBoothPublicState {
    this.reconcile(nowMs);
    this.state.audioIngestConnected = Boolean(connected);
    if (connected) {
      this.audioDisconnectedAtMs = null;
      this.state.lastHeartbeatMs = nowMs;
      if (this.state.phase === 'countdown') {
        this.state.phase = 'live';
        this.state.liveStartedAtMs = nowMs;
      }
    } else if (this.state.phase === 'live' && this.audioDisconnectedAtMs === null) {
      this.audioDisconnectedAtMs = nowMs;
    }
    this.queuePersist();
    return this.getPublicState(nowMs);
  }

  getPublicState(nowMs = Date.now()): LiveBoothPublicState {
    this.reconcile(nowMs);
    const s = this.state;
    const countdownRemainingMs =
      s.phase === 'countdown' && s.goLiveAtMs ? Math.max(0, s.goLiveAtMs - nowMs) : 0;
    const countdownRemainingSec = countdownRemainingMs > 0 ? Math.ceil(countdownRemainingMs / 1000) : 0;
    const countdownNumber =
      s.phase === 'countdown' && countdownRemainingSec >= 1 && countdownRemainingSec <= 3
        ? countdownRemainingSec
        : null;
    const liveElapsedSec =
      s.phase === 'live' && s.liveStartedAtMs ? Math.max(0, Math.floor((nowMs - s.liveStartedAtMs) / 1000)) : 0;

    return {
      phase: s.phase,
      active: s.phase === 'countdown' || s.phase === 'live',
      sessionId: s.sessionId,
      hostName: s.hostName,
      mode: s.mode,
      title: s.title,
      subtitle: s.subtitle,
      countdownSec: s.countdownSec,
      countdownRemainingMs,
      countdownRemainingSec,
      countdownNumber,
      goLiveAt: s.goLiveAtMs ? new Date(s.goLiveAtMs).toISOString() : null,
      liveStartedAt: s.liveStartedAtMs ? new Date(s.liveStartedAtMs).toISOString() : null,
      liveElapsedSec,
      autoSaveToLibrary: s.autoSaveToLibrary,
      rehearsalOnly: s.rehearsalOnly,
      audioBridgeReady: this.audioBridgeReady,
      audioIngestConnected: s.audioIngestConnected,
      videoActive: s.videoActive,
      tvCamDelayMs: s.tvCamDelayMs,
      webCamDelayMs: s.webCamDelayMs,
      lastSavedClipId: s.lastSavedClipId,
      peakDb: s.peakDb,
      serverNowMs: nowMs,
      recentSessions: s.recentSessions.slice(0, 8),
    };
  }
}
