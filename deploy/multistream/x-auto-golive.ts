// NIX/FM 2.0 Hands-Free X Live Auto-Go-Live Pilot + Watchdog Guard
//
// Recovers X Live broadcasts automatically after long WAN/modem outages where X
// permanently terminates the old broadcast (`TIMED_OUT` / `ENDED`) while
// `nixfm-x-live.service` is already back to pushing live RTMPS video+audio.
//
// Modes:
//   bun x-auto-golive.ts run [--dry-run] [--check-dialog] [--profile <dir>] [--source <name>] ...
//   bun x-auto-golive.ts check-broadcast <broadcastId>
//   bun x-auto-golive.ts watchdog-check [--force]
//
// Design invariants:
//   - Drives Chromium over native loopback CDP WebSocket (zero npm deps, `--disable-gpu`,
//     `--password-store=basic` so desktop login and headless SSH share the exact same profile).
//   - Reuses MOBS's battle-tested React DOM helper (`xstudio-pilot.js` selectors & pointer/value
//     synthesis), extended with Post text entry (`textarea[aria-label="Post text"]`),
//     authoritative `broadcasts/show.json` already-live protection, and strict source matching
//     (never hijacks another source like MOBS "Gus").
//   - NEVER bypasses login walls, 2FA, or CAPTCHAs: exits immediately with `needs_login` or
//     `challenge_blocked`, latches off to stop retry spam, and alerts Fred via `larry-report`.

import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

export const PUBLIC_WEB_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
export const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const DEFAULT_STUDIO_URL = 'https://studio.x.com/live';

export const DEAD_BROADCAST_STATES = new Set([
  'TIMED_OUT',
  'ENDED',
  'TERMINATED',
  'STOPPED',
  'NOT_FOUND',
]);

export interface BroadcastInfo {
  broadcastId: string;
  state: string;
  tweetId: string;
  status: string;
}

export interface StudioLook {
  path: string;
  host: string;
  complete: boolean;
  live: string;
  toast: string;
  signedOut: boolean;
  challenge: string;
  newButton: '' | 'on' | 'off';
  emptyList: boolean;
  dialog: boolean;
  tab?: string;
  title?: string | null;
  postText?: string | null;
  source?: string;
  sourceGreen?: boolean | null;
  goLive?: '' | 'on' | 'off';
  reason?: string;
  visibility?: '' | 'public' | 'private';
  options?: Array<{ name: string; green: boolean | null }>;
  other: string;
  existingLiveBadge: boolean;
  candidateLiveIds: string[];
  error?: string;
  missing?: boolean;
}

export type PilotStatus =
  | 'went_live'
  | 'dry_run_ready'
  | 'already_live'
  | 'needs_login'
  | 'challenge_blocked'
  | 'source_not_found'
  | 'source_offline'
  | 'modal_blocked'
  | 'profile_in_use'
  | 'failed';

export interface PilotRunConfig {
  studioUrl: string;
  profileDir: string;
  chromiumBin: string;
  title: string;
  postText: string;
  sourceName: string;
  visibility: 'public' | 'private';
  dryRun: boolean;
  checkDialogOnDryRun: boolean;
  tickMs: number;
  maxWaitMs: number;
  sourceWaitMs: number;
  verifyBroadcastIds: boolean;
}

export interface PilotRunResult {
  ok: boolean;
  status: PilotStatus;
  broadcastId: string;
  tweetId: string;
  tweetUrl: string;
  broadcastState: string;
  title: string;
  source: string;
  sourceGreen: boolean | null;
  visibility: string;
  postText: string;
  availableSources: Array<{ name: string; green: boolean | null }>;
  reason: string;
  steps: string[];
}

export interface AutoGoLiveState {
  dayKey: string;
  attemptsToday: number;
  consecutiveDeadChecks: number;
  consecutiveErrors: number;
  lastAttemptAtMs: number;
  lastSuccessAtMs: number;
  lastBroadcastId: string;
  lastTweetId: string;
  needsLoginLatched: boolean;
  lastError: string;
  lastAction: string;
  updatedAt: string;
}

export interface GuardConfig {
  enabled: boolean;
  requiredDeadChecks: number;
  cooldownSec: number;
  maxPerDay: number;
}

export interface GuardDecision {
  action: 'skip' | 'trigger';
  reason: string;
  nextState: AutoGoLiveState;
}

// Page-side React DOM pilot injected into studio.x.com/live.
// Selectors & pointer/value synthesis are verified against X Live Studio's real DOM (MOBS xstudio-pilot.js).
export const STUDIO_PILOT_JS = `(function () {
  if (window.__nixfmStudioPilot && window.__nixfmStudioPilot.version === 2) return 'ready';

  var D = document;
  function all(selector, root) { return Array.prototype.slice.call((root || D).querySelectorAll(selector)); }
  function words(e) { return ((e && (e.innerText || e.textContent)) || '').replace(/\\s+/g, ' ').trim(); }
  function shown(e) {
    if (!e || !e.getBoundingClientRect) return false;
    var r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity || '1') > 0;
  }
  function off(button) { return !!(button && (button.disabled || button.getAttribute('aria-disabled') === 'true')); }
  function press(e) {
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (type) {
      var Kind = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
      e.dispatchEvent(new Kind(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 0,
        buttons: type === 'pointerdown' || type === 'mousedown' ? 1 : 0,
        pointerId: 1,
        isPrimary: true
      }));
    });
  }
  function setValue(input, value) {
    var proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function buttonWithWords(pattern, root) {
    return all('button, [role=button]', root).filter(function (b) {
      return shown(b) && pattern.test(words(b) || b.getAttribute('aria-label') || '');
    })[0] || null;
  }
  function dialogs() { return all('[role=dialog]').filter(shown); }
  function createDialog() {
    return dialogs().filter(function (d) {
      return /create livestream/i.test(d.getAttribute('aria-label') || words(d).slice(0, 80));
    })[0] || null;
  }
  function dotIsGreen(root) {
    var found = null;
    all('*', root).some(function (e) {
      var r = e.getBoundingClientRect();
      if (r.width < 4 || r.width > 14 || Math.abs(r.width - r.height) > 1) return false;
      var cs = getComputedStyle(e);
      if (parseFloat(cs.borderRadius) < r.width / 2 - 1 && cs.borderRadius.indexOf('%') < 0) return false;
      try {
        var c = D.createElement('canvas'); c.width = c.height = 1;
        var g = c.getContext('2d', { willReadFrequently: true });
        g.fillStyle = cs.backgroundColor;
        g.fillRect(0, 0, 1, 1);
        var px = g.getImageData(0, 0, 1, 1).data;
        found = px[3] > 100 && px[1] - px[0] > 40 && px[1] - px[2] > 20;
      } catch (err) {
        found = null;
      }
      return true;
    });
    return found;
  }
  function reasonOf(dialog, go) {
    var ids = go ? (go.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean) : [];
    var named = ids.map(function (id) { var e = D.getElementById(id); return e ? words(e) : ''; }).filter(Boolean)[0];
    if (named) return named.slice(0, 140);
    var parts = words(dialog).split(/Go Live/);
    var tail = parts.length > 1 ? parts[parts.length - 1].trim() : '';
    return tail.length > 0 && tail.length <= 140 ? tail : '';
  }
  function tabOf(dialog) {
    var t = all('button[role=tab]', dialog).filter(function (b) { return b.getAttribute('aria-selected') === 'true'; })[0];
    return t ? words(t).toLowerCase() : '';
  }
  function parseBroadcastId(hrefOrPath) {
    var m = /(?:^|\\/)live\\/([A-Za-z0-9]{8,24})(?:[\\/?#]|$)/.exec(String(hrefOrPath || ''));
    return m && /\\d/.test(m[1]) && /[A-Za-z]/.test(m[1]) ? m[1] : '';
  }
  function livestreamIdFromAddress() {
    return parseBroadcastId(location.pathname + location.hash);
  }
  function toastText() {
    var t = all('[role=alert], [role=status], [data-sonner-toast], [class*=toast i]').filter(shown).map(words).filter(Boolean)[0];
    return t ? t.slice(0, 160) : '';
  }
  function detectChallenge(bodyText) {
    var challengeFrame = all('iframe').filter(shown).filter(function (f) {
      var src = (f.getAttribute('src') || '').toLowerCase();
      var title = (f.getAttribute('title') || '').toLowerCase();
      return /arkose|funcaptcha|captcha|turnstile|recaptcha|hcaptcha/.test(src + ' ' + title);
    })[0];
    if (challengeFrame) return 'CAPTCHA/verification iframe detected';
    var sample = bodyText.slice(0, 1200);
    if (/verify you are human|complete the challenge|unusual login activity|enter verification code|two-factor|authenticate your account|confirm your identity|suspicious activity/i.test(sample)) {
      return sample.slice(0, 160);
    }
    return '';
  }
  function detectExistingLive(dlg) {
    var candidateIds = [];
    var seenIds = {};
    all('a[href*="/live/"]').filter(shown).forEach(function (a) {
      if (dlg && dlg.contains(a)) return;
      var id = parseBroadcastId(a.getAttribute('href') || '');
      if (id && !seenIds[id]) {
        seenIds[id] = true;
        candidateIds.push(id);
      }
    });
    var hasBadge = false;
    var root = D.querySelector('main') || D.body;
    all('span, div, p, strong', root).some(function (el) {
      if (!shown(el) || el.children.length > 0) return false;
      if (dlg && dlg.contains(el)) return false;
      if (el.closest('nav, aside, header, [role=navigation], [role=tablist], button, [role=button]')) return false;
      var anchor = el.closest('a');
      if (anchor) {
        var href = anchor.getAttribute('href') || '';
        if (/^\\/?live(?:\\/(?:sources|settings))?\\/?$/i.test(href)) return false;
      }
      var t = words(el);
      if (/^(live|live now|broadcasting|on air)$/i.test(t)) {
        hasBadge = true;
        return true;
      }
      return false;
    });
    return { existingLiveBadge: hasBadge, candidateLiveIds: candidateIds.slice(0, 5) };
  }
  function postTextarea(dlg) {
    return dlg && (dlg.querySelector('textarea[aria-label="Post text"]') || dlg.querySelector('textarea'));
  }
  function say(o) { return JSON.stringify(o); }

  var api = {
    version: 2,
    look: function () {
      var bodyText = words(D.body);
      var dlg = createDialog();
      var liveInfo = detectExistingLive(dlg);
      var out = {
        path: location.pathname + location.hash,
        host: location.host,
        complete: D.readyState === 'complete',
        live: livestreamIdFromAddress(),
        toast: toastText(),
        signedOut: /^\\/(login|i\\/flow\\/login|i\\/flow\\/signup)/.test(location.pathname) ||
          (all('input[name=password], input[autocomplete="current-password"]').some(shown) && /sign in|log in/i.test(bodyText.slice(0, 600))),
        challenge: detectChallenge(bodyText),
        newButton: '',
        emptyList: /no livestreams yet/i.test(bodyText),
        dialog: !!dlg,
        other: '',
        existingLiveBadge: liveInfo.existingLiveBadge,
        candidateLiveIds: liveInfo.candidateLiveIds
      };
      var newButton = buttonWithWords(/^new livestream$/i);
      out.newButton = newButton ? (off(newButton) ? 'off' : 'on') : '';
      if (dlg) {
        var title = dlg.querySelector('#broadcast-title') || dlg.querySelector('input[placeholder^="Enter a title"]');
        var combo = dlg.querySelector('button[role=combobox]');
        var go = buttonWithWords(/^go live$/i, dlg);
        var postEl = postTextarea(dlg);
        out.tab = tabOf(dlg);
        out.title = title ? title.value : null;
        out.postText = postEl ? postEl.value : null;
        out.source = combo ? words(combo) : '';
        out.sourceGreen = combo ? dotIsGreen(combo) : null;
        out.goLive = go ? (off(go) ? 'off' : 'on') : '';
        out.reason = reasonOf(dlg, go);
        var pub = dlg.querySelector('[role=radiogroup][aria-label=Visibility] [role=radio][aria-label=Public]');
        var priv = dlg.querySelector('[role=radiogroup][aria-label=Visibility] [role=radio][aria-label=Private]');
        out.visibility = pub && pub.getAttribute('aria-checked') === 'true' ? 'public'
          : priv && priv.getAttribute('aria-checked') === 'true' ? 'private' : '';
        out.options = all('[role=option]').filter(shown).map(function (o) {
          return { name: words(o).slice(0, 60), green: dotIsGreen(o) };
        });
      }
      var other = dialogs().filter(function (d) { return d !== dlg; })[0];
      out.other = other ? words(other).slice(0, 200) : '';
      return say(out);
    },
    openNew: function () {
      var b = buttonWithWords(/^new livestream$/i);
      if (!b || off(b)) return say({ ok: false });
      press(b);
      return say({ ok: true });
    },
    setTitle: function (text) {
      var dlg = createDialog();
      var input = dlg && (dlg.querySelector('#broadcast-title') || dlg.querySelector('input[placeholder^="Enter a title"]'));
      if (!input) return say({ ok: false });
      if (input.value !== text) setValue(input, text);
      return say({ ok: input.value === text });
    },
    setPostText: function (text) {
      var dlg = createDialog();
      var ta = postTextarea(dlg);
      if (!ta) return say({ ok: false });
      if (ta.value !== text) setValue(ta, text);
      return say({ ok: ta.value === text });
    },
    tab: function (name) {
      var dlg = createDialog();
      var tab = dlg && all('button[role=tab]', dlg).filter(function (b) {
        return words(b).toLowerCase() === String(name).toLowerCase();
      })[0];
      if (!tab) return say({ ok: false });
      if (tab.getAttribute('aria-selected') !== 'true') press(tab);
      return say({ ok: true });
    },
    setVisibility: function (kind) {
      var dlg = createDialog();
      var group = dlg && dlg.querySelector('[role=radiogroup][aria-label=Visibility]');
      var radio = group && group.querySelector('[role=radio][aria-label=' + (kind === 'private' ? 'Private' : 'Public') + ']');
      if (!radio) return say({ ok: false });
      if (radio.getAttribute('aria-checked') !== 'true') press(radio);
      return say({ ok: true });
    },
    openSources: function () {
      var dlg = createDialog();
      var combo = dlg && dlg.querySelector('button[role=combobox]');
      if (!combo) return say({ ok: false });
      if (!all('[role=option]').some(shown)) press(combo);
      return say({ ok: true });
    },
    chooseSource: function (name) {
      var options = all('[role=option]').filter(shown);
      var wanted = String(name).toLowerCase();
      var pick = options.filter(function (o) { return words(o).toLowerCase() === wanted; })[0] || null;
      if (!pick) return say({ ok: false, count: options.length, names: options.map(function (o) { return words(o).slice(0, 60); }) });
      press(pick);
      return say({ ok: true });
    },
    goLive: function () {
      var dlg = createDialog();
      var b = dlg && buttonWithWords(/^go live$/i, dlg);
      if (!b || off(b)) return say({ ok: false });
      press(b);
      return say({ ok: true });
    },
    closeDialog: function () {
      var dlg = createDialog() || dialogs()[0];
      var b = dlg && (dlg.querySelector('button[aria-label=Close]') || buttonWithWords(/^(close|cancel)$/i, dlg));
      if (b) { press(b); return say({ ok: true }); }
      var target = D.activeElement || D.body;
      ['keydown', 'keyup'].forEach(function (k) {
        target.dispatchEvent(new KeyboardEvent(k, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      });
      return say({ ok: false });
    }
  };
  window.__nixfmStudioPilot = api;
  return 'ready';
})()`;

export function getEasternDayKey(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function defaultAutoGoLiveState(dayKey = getEasternDayKey()): AutoGoLiveState {
  return {
    dayKey,
    attemptsToday: 0,
    consecutiveDeadChecks: 0,
    consecutiveErrors: 0,
    lastAttemptAtMs: 0,
    lastSuccessAtMs: 0,
    lastBroadcastId: '',
    lastTweetId: '',
    needsLoginLatched: false,
    lastError: '',
    lastAction: 'init',
    updatedAt: new Date().toISOString(),
  };
}

// Pure circuit-breaker + debounce policy (unit-tested directly)
export function evaluateRecoveryDecision(
  prev: AutoGoLiveState,
  broadcastState: string,
  nowMs: number,
  cfg: GuardConfig,
  opts: { force?: boolean; xLiveStreaming: boolean; xLiveQuickDrops: number } = {
    xLiveStreaming: true,
    xLiveQuickDrops: 0,
  },
): GuardDecision {
  const today = getEasternDayKey(new Date(nowMs));
  const next: AutoGoLiveState = {
    ...prev,
    dayKey: today,
    attemptsToday: prev.dayKey === today ? prev.attemptsToday : 0,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (!cfg.enabled && !opts.force) {
    next.lastAction = 'disabled';
    return { action: 'skip', reason: 'auto-go-live disabled', nextState: next };
  }

  if (!opts.xLiveStreaming || opts.xLiveQuickDrops > 0) {
    next.consecutiveDeadChecks = 0;
    next.lastAction = 'relay_not_ready';
    return {
      action: 'skip',
      reason: `x-live relay not streaming cleanly (streaming=${opts.xLiveStreaming}, quickDrops=${opts.xLiveQuickDrops})`,
      nextState: next,
    };
  }

  const normalized = String(broadcastState || 'UNKNOWN').toUpperCase();

  if (normalized === 'RUNNING' || normalized === 'NOT_STARTED') {
    next.consecutiveDeadChecks = 0;
    next.consecutiveErrors = 0;
    next.lastAction = `healthy_${normalized.toLowerCase()}`;
    return { action: 'skip', reason: `broadcast is ${normalized}`, nextState: next };
  }

  if (!DEAD_BROADCAST_STATES.has(normalized) && !opts.force) {
    // Transient network blip / UNKNOWN: never increment dead counter and never fire
    next.lastAction = `transient_${normalized.toLowerCase()}`;
    return { action: 'skip', reason: `broadcast state is transient (${normalized})`, nextState: next };
  }

  if (next.needsLoginLatched && !opts.force) {
    next.lastAction = 'latched_needs_login';
    return {
      action: 'skip',
      reason: 'latched waiting for manual X Studio login (run nixfm-xlive autogolive login + dry-run)',
      nextState: next,
    };
  }

  next.consecutiveDeadChecks += 1;

  if (!opts.force && next.consecutiveDeadChecks < cfg.requiredDeadChecks) {
    next.lastAction = `debounce_${next.consecutiveDeadChecks}_of_${cfg.requiredDeadChecks}`;
    return {
      action: 'skip',
      reason: `broadcast ${normalized} (${next.consecutiveDeadChecks}/${cfg.requiredDeadChecks} consecutive checks before recovery)`,
      nextState: next,
    };
  }

  if (!opts.force && next.attemptsToday >= cfg.maxPerDay) {
    next.lastAction = 'daily_cap_reached';
    return {
      action: 'skip',
      reason: `daily auto-go-live cap reached (${next.attemptsToday}/${cfg.maxPerDay})`,
      nextState: next,
    };
  }

  const sinceLastMs = nowMs - next.lastAttemptAtMs;
  if (!opts.force && next.lastAttemptAtMs > 0 && sinceLastMs < cfg.cooldownSec * 1000) {
    const remainSec = Math.ceil((cfg.cooldownSec * 1000 - sinceLastMs) / 1000);
    next.lastAction = 'cooldown_active';
    return {
      action: 'skip',
      reason: `cooldown active (${remainSec}s remaining)`,
      nextState: next,
    };
  }

  next.lastAction = 'triggering';
  return {
    action: 'trigger',
    reason: opts.force
      ? 'manual force trigger'
      : `broadcast ${normalized} for ${next.consecutiveDeadChecks} checks while x-live is streaming`,
    nextState: next,
  };
}

// Free ($0) public X guest-token broadcast state & tweet_id resolver
export async function fetchBroadcastsFree(broadcastIds: string[]): Promise<Record<string, BroadcastInfo>> {
  const clean = broadcastIds.map((id) => id.trim()).filter(Boolean);
  if (clean.length === 0) return {};
  try {
    const gRes = await fetch('https://api.x.com/1.1/guest/activate.json', {
      method: 'POST',
      headers: { Authorization: PUBLIC_WEB_BEARER, 'User-Agent': DEFAULT_UA },
      signal: AbortSignal.timeout(7000),
    });
    if (!gRes.ok) return {};
    const gt = ((await gRes.json()) as { guest_token?: string })?.guest_token;
    if (!gt) return {};

    const bRes = await fetch(
      `https://x.com/i/api/1.1/broadcasts/show.json?ids=${encodeURIComponent(clean.join(','))}`,
      {
        headers: {
          Authorization: PUBLIC_WEB_BEARER,
          'x-guest-token': gt,
          'User-Agent': DEFAULT_UA,
        },
        signal: AbortSignal.timeout(7000),
      },
    );
    if (!bRes.ok) return {};
    const json = (await bRes.json()) as {
      broadcasts?: Record<string, { state?: string; tweet_id?: string; status?: string }>;
    };
    const out: Record<string, BroadcastInfo> = {};
    for (const id of clean) {
      const entry = json?.broadcasts?.[id];
      if (!entry) {
        out[id] = { broadcastId: id, state: 'NOT_FOUND', tweetId: '', status: '' };
      } else {
        out[id] = {
          broadcastId: id,
          state: String(entry.state || 'UNKNOWN'),
          tweetId: String(entry.tweet_id || ''),
          status: String(entry.status || ''),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function waitForBroadcastTweetId(
  broadcastId: string,
  maxWaitMs = 24_000,
): Promise<BroadcastInfo> {
  const deadline = Date.now() + maxWaitMs;
  let last: BroadcastInfo = { broadcastId, state: 'UNKNOWN', tweetId: '', status: '' };
  while (Date.now() < deadline) {
    const res = await fetchBroadcastsFree([broadcastId]);
    if (res[broadcastId]) {
      last = res[broadcastId];
      if (last.tweetId && last.state === 'RUNNING') return last;
    }
    await Bun.sleep(2000);
  }
  return last;
}

// Check Chromium SingletonLock on the profile dir so we never collide with Fred's interactive login window
export async function checkProfileLock(profileDir: string): Promise<{ locked: boolean; pid: number }> {
  const lockPath = join(profileDir, 'SingletonLock');
  try {
    const st = await lstat(lockPath);
    if (!st.isSymbolicLink()) return { locked: false, pid: 0 };
    const target = await readlink(lockPath);
    const m = /-(\d+)$/.exec(target);
    if (!m) return { locked: false, pid: 0 };
    const pid = Number(m[1]);
    try {
      process.kill(pid, 0);
      return { locked: true, pid };
    } catch {
      // Stale lock from a crashed Chromium — clean it up safely
      await rm(lockPath, { force: true }).catch(() => {});
      return { locked: false, pid: 0 };
    }
  } catch {
    return { locked: false, pid: 0 };
  }
}

interface CdpMessage {
  id?: number;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as CdpMessage;
        if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(`CDP error: ${msg.error.message || JSON.stringify(msg.error)}`));
            else p.resolve(msg.result || {});
          }
        }
      } catch {}
    };
    ws.onclose = () => {
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP WebSocket closed'));
      }
      this.pending.clear();
    };
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        reject(new Error(`Timed out connecting to CDP WebSocket ${wsUrl}`));
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new CdpSession(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error on ${wsUrl}`));
      };
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('CDP session already closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalString(expression: string, timeoutMs = 10_000): Promise<string> {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: false },
      timeoutMs,
    );
    const exception = res.exceptionDetails as { text?: string } | undefined;
    if (exception) throw new Error(`Page JS exception: ${exception.text || 'unknown'}`);
    const resultObj = res.result as { value?: unknown } | undefined;
    return resultObj?.value === undefined ? '' : String(resultObj.value);
  }

  close(): void {
    try {
      this.ws.close();
    } catch {}
  }
}

async function launchChromiumCdp(
  chromiumBin: string,
  profileDir: string,
): Promise<{ child: ChildProcess; cdp: CdpSession; cleanup: () => Promise<void> }> {
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  await chmod(profileDir, 0o700).catch(() => {});

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-component-update',
    '--password-store=basic',
    '--window-size=1280,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];

  const child = spawn(chromiumBin, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' },
  });

  let stderrBuf = '';
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Chromium did not open DevTools within 15s (stderr=${stderrBuf.slice(-300)})`));
    }, 15_000);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderrBuf);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited prematurely (code=${code}, signal=${signal}): ${stderrBuf.slice(-300)}`));
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  // Find or open a page target
  let pageWsUrl = '';
  for (let i = 0; i < 20; i++) {
    try {
      const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
      const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) {
        pageWsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {}
    await Bun.sleep(150);
  }
  if (!pageWsUrl) {
    child.kill('SIGKILL');
    throw new Error('Could not find Chromium page CDP target');
  }

  const cdp = await CdpSession.connect(pageWsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const cleanup = async () => {
    cdp.close();
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      const done = new Promise<void>((r) => child.once('exit', () => r()));
      await Promise.race([done, Bun.sleep(2500)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  };

  return { child, cdp, cleanup };
}

export async function runStudioPilot(
  cfg: PilotRunConfig,
  deps: {
    verifyBroadcasts?: (ids: string[]) => Promise<Record<string, BroadcastInfo>>;
    waitBroadcastTweet?: (id: string) => Promise<BroadcastInfo>;
  } = {},
): Promise<PilotRunResult> {
  const steps: string[] = [];
  const baseResult = (partial: Partial<PilotRunResult>): PilotRunResult => ({
    ok: false,
    status: 'failed',
    broadcastId: '',
    tweetId: '',
    tweetUrl: '',
    broadcastState: '',
    title: '',
    source: '',
    sourceGreen: null,
    visibility: '',
    postText: '',
    availableSources: [],
    reason: '',
    steps,
    ...partial,
  });

  const lock = await checkProfileLock(cfg.profileDir);
  if (lock.locked) {
    return baseResult({
      status: 'profile_in_use',
      reason: `Chromium profile ${cfg.profileDir} is open (pid=${lock.pid}); close the login window first`,
    });
  }

  let launched: { child: ChildProcess; cdp: CdpSession; cleanup: () => Promise<void> } | null = null;
  try {
    launched = await launchChromiumCdp(cfg.chromiumBin, cfg.profileDir);
    const { cdp } = launched;
    const verifyFn = deps.verifyBroadcasts || fetchBroadcastsFree;
    const waitTweetFn = deps.waitBroadcastTweet || waitForBroadcastTweetId;

    steps.push(`navigate:${cfg.studioUrl}`);
    await cdp.send('Page.navigate', { url: cfg.studioUrl });

    const startedAt = Date.now();
    let phaseSince = startedAt;
    let waitingSince = 0;
    let pressedAt = 0;
    let reloadedAt = 0;
    let openTries = 0;
    let titleTries = 0;
    let visibilityTries = 0;
    let postTries = 0;
    let sourceTries = 0;
    let detailsTries = 0;
    let pressTries = 0;
    let reloads = 0;
    let visibilityDone = false;
    let postDone = !cfg.postText.trim();
    let existingLiveChecked = false;
    let seenTitle = '';
    let seenVisibility = '';
    let seenPostText = '';
    let seenSource = '';
    let seenSourceGreen: boolean | null = null;
    let seenOptions: Array<{ name: string; green: boolean | null }> = [];

    const expectedHost = new URL(cfg.studioUrl).host;

    const inject = async () => {
      await cdp.evalString(STUDIO_PILOT_JS);
    };
    const look = async (): Promise<StudioLook> => {
      const raw = await cdp.evalString(
        'window.__nixfmStudioPilot ? window.__nixfmStudioPilot.look() : JSON.stringify({ missing: true })',
      );
      return JSON.parse(raw) as StudioLook;
    };
    const callPilot = async (fn: string, arg?: string): Promise<Record<string, unknown>> => {
      const expr =
        arg === undefined
          ? `window.__nixfmStudioPilot.${fn}()`
          : `window.__nixfmStudioPilot.${fn}(${JSON.stringify(arg)})`;
      const raw = await cdp.evalString(expr);
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return { ok: false, raw };
      }
    };

    const hardDeadline = startedAt + Math.max(cfg.maxWaitMs, cfg.sourceWaitMs + 45_000);

    while (Date.now() < hardDeadline) {
      await Bun.sleep(cfg.tickMs);
      const now = Date.now();
      let st: StudioLook;
      try {
        st = await look();
      } catch {
        // Navigation in progress — retry next tick
        continue;
      }

      if (st.missing) {
        try {
          await inject();
        } catch {}
        continue;
      }

      if (st.dialog) {
        if (st.title !== null && st.title !== undefined) seenTitle = st.title;
        if (st.visibility) seenVisibility = st.visibility;
        if (st.postText !== null && st.postText !== undefined) seenPostText = st.postText;
        if (st.source) seenSource = st.source;
        if (st.sourceGreen !== undefined) seenSourceGreen = st.sourceGreen;
        if (st.options && st.options.length > 0) seenOptions = st.options;
      }

      // 1. Live URL reached
      if (st.live) {
        if (pressedAt > 0) {
          steps.push(`live_url:${st.live}`);
          let tweetId = '';
          let broadcastState = 'RUNNING';
          if (cfg.verifyBroadcastIds) {
            const info = await waitTweetFn(st.live);
            tweetId = info.tweetId;
            broadcastState = info.state;
          }
          return baseResult({
            ok: true,
            status: 'went_live',
            broadcastId: st.live,
            tweetId,
            tweetUrl: tweetId ? `https://x.com/NixFred/status/${tweetId}` : '',
            broadcastState,
            title: seenTitle || cfg.title,
            source: seenSource || cfg.sourceName,
            sourceGreen: seenSourceGreen,
            visibility: seenVisibility || cfg.visibility,
            postText: seenPostText,
            availableSources: seenOptions,
            reason: 'Broadcast went live cleanly',
          });
        }
        return baseResult({
          ok: true,
          status: 'already_live',
          broadcastId: st.live,
          reason: `Browser landed directly on active livestream /live/${st.live}`,
        });
      }

      // 2. Hard stop on login wall or CAPTCHA/2FA challenge (NEVER bypass)
      if (st.challenge) {
        steps.push('challenge_blocked');
        return baseResult({
          status: 'challenge_blocked',
          reason: `X presented a verification/CAPTCHA challenge: ${st.challenge}`,
        });
      }
      if (st.signedOut) {
        steps.push('needs_login');
        return baseResult({
          status: 'needs_login',
          reason: 'X Studio session is signed out; manual login required via nixfm-xlive autogolive login',
        });
      }

      // 3. Wait until on expected studio host
      if (st.host && st.host !== expectedHost) {
        if (now - phaseSince > 6000) {
          steps.push(`redirect_back:${cfg.studioUrl}`);
          await cdp.send('Page.navigate', { url: cfg.studioUrl });
          phaseSince = now;
        }
        continue;
      }

      // 4. Blocking non-Create modal
      if (!st.dialog && st.other) {
        steps.push('modal_blocked');
        return baseResult({
          status: 'modal_blocked',
          reason: `Unexpected modal on X Studio: ${st.other}`,
        });
      }

      // 5. Before opening New Livestream, check if a broadcast is ALREADY LIVE!
      if (!st.dialog && pressedAt === 0 && st.newButton === 'on' && !existingLiveChecked) {
        existingLiveChecked = true;
        let activeId = '';

        let alreadyLive = false;
        if (cfg.verifyBroadcastIds && st.candidateLiveIds.length > 0) {
          const infos = await verifyFn(st.candidateLiveIds);
          for (const id of st.candidateLiveIds) {
            if (infos[id]?.state === 'RUNNING') {
              activeId = id;
              alreadyLive = true;
              break;
            }
          }
          // If authoritative API call failed transiently, fall back safely to strict DOM badge
          if (!alreadyLive && Object.keys(infos).length === 0 && st.existingLiveBadge) {
            alreadyLive = true;
          }
        } else if (st.existingLiveBadge) {
          activeId = st.candidateLiveIds[0] || '';
          alreadyLive = true;
        }

        if (alreadyLive && !(cfg.dryRun && cfg.checkDialogOnDryRun)) {
          let tweetId = '';
          if (activeId && cfg.verifyBroadcastIds) {
            const info = (await verifyFn([activeId]))[activeId];
            tweetId = info?.tweetId || '';
          }
          steps.push(`already_live:${activeId || 'badge'}`);
          return baseResult({
            ok: true,
            status: 'already_live',
            broadcastId: activeId,
            tweetId,
            tweetUrl: tweetId ? `https://x.com/NixFred/status/${tweetId}` : '',
            broadcastState: 'RUNNING',
            reason: activeId
              ? `Existing live broadcast ${activeId} is already RUNNING on studio.x.com`
              : 'Existing LIVE broadcast badge detected on studio.x.com',
          });
        }
      }

      // 6. Open Create Livestream dialog
      if (!st.dialog) {
        if (pressedAt > 0) {
          if (now - pressedAt > 30_000) {
            return baseResult({
              status: 'failed',
              reason: 'Clicked Go Live and dialog closed, but X never navigated to /live/<id>',
            });
          }
          continue;
        }
        if (st.newButton === 'on') {
          if (++openTries > 8) {
            return baseResult({ status: 'failed', reason: 'Could not open Create Livestream dialog' });
          }
          steps.push('openNew');
          await callPilot('openNew');
          continue;
        }
        if (now - Math.max(phaseSince, reloadedAt) > 25_000 && reloads < 2) {
          reloads++;
          reloadedAt = now;
          steps.push('reload_list');
          await cdp.send('Page.reload');
        } else if (now - phaseSince > cfg.maxWaitMs) {
          return baseResult({
            status: 'failed',
            reason: 'New Livestream button never appeared on X Studio (account signed out or layout changed)',
          });
        }
        continue;
      }

      // 7. Dialog is open! If Go Live was already pressed, monitor transition
      if (pressedAt > 0) {
        if (st.toast && /error|couldn.?t|could not|failed|try again/i.test(st.toast)) {
          return baseResult({ status: 'failed', reason: `X Studio error toast: ${st.toast}` });
        }
        if (now - pressedAt > 12_000 && st.goLive === 'on' && pressTries < 2) {
          pressTries++;
          pressedAt = now;
          steps.push('goLive_retry');
          await callPilot('goLive');
        } else if (now - pressedAt > 40_000) {
          return baseResult({ status: 'failed', reason: 'X Studio did not start livestream after clicking Go Live' });
        }
        continue;
      }

      // 8. Step A: Details tab + Title
      const onAudience = st.tab === 'audience';
      const onPost = st.tab === 'post';
      if (!visibilityDone && st.tab !== 'details' && !onAudience) {
        if (++detailsTries > 8) {
          return baseResult({ status: 'failed', reason: 'Could not switch to Details tab' });
        }
        await callPilot('tab', 'Details');
        continue;
      }
      if (!onAudience && !onPost && st.title !== null && st.title !== undefined && st.title !== cfg.title) {
        if (++titleTries > 6) {
          return baseResult({ status: 'failed', reason: 'React title input rejected setTitle' });
        }
        steps.push('setTitle');
        await callPilot('setTitle', cfg.title);
        continue;
      }

      // 9. Step B: Audience tab + Visibility
      if (!visibilityDone) {
        if (!onAudience) {
          if (++visibilityTries > 6) {
            if (cfg.visibility === 'private') {
              return baseResult({ status: 'failed', reason: 'Could not verify Private visibility; refusing Go Live' });
            }
            visibilityDone = true;
            continue;
          }
          steps.push('tab:Audience');
          await callPilot('tab', 'Audience');
          continue;
        }
        if (st.visibility === cfg.visibility) {
          visibilityDone = true;
          seenVisibility = st.visibility;
          steps.push(`visibility:${st.visibility}`);
          await callPilot('tab', postDone ? 'Details' : 'Post');
          continue;
        }
        if (++visibilityTries > 6) {
          if (cfg.visibility === 'private') {
            return baseResult({ status: 'failed', reason: 'Could not set Private visibility; refusing Go Live' });
          }
          visibilityDone = true;
          await callPilot('tab', postDone ? 'Details' : 'Post');
          continue;
        }
        await callPilot('setVisibility', cfg.visibility);
        continue;
      }

      // 10. Step C: Post tab + Post text (ensures X creates timeline post + tweet_id!)
      if (!postDone) {
        if (!onPost) {
          if (++postTries > 6) {
            return baseResult({ status: 'failed', reason: 'Could not switch to Post tab' });
          }
          steps.push('tab:Post');
          await callPilot('tab', 'Post');
          continue;
        }
        if (st.postText === cfg.postText) {
          postDone = true;
          seenPostText = st.postText;
          steps.push('postText_ok');
          await callPilot('tab', 'Details');
          continue;
        }
        if (++postTries > 6) {
          return baseResult({ status: 'failed', reason: 'Could not fill Post text textarea' });
        }
        steps.push('setPostText');
        await callPilot('setPostText', cfg.postText);
        continue;
      }

      // Ensure we're back on Details tab before checking Source & Go Live
      if (st.tab !== 'details') {
        if (++detailsTries > 10) {
          return baseResult({ status: 'failed', reason: 'Could not return to Details tab' });
        }
        await callPilot('tab', 'Details');
        continue;
      }

      // 11. Step D: Source selection (STRICT exact match — never hijack another source like "Gus"!)
      if (cfg.sourceName && (st.source || '').toLowerCase() !== cfg.sourceName.toLowerCase()) {
        if (sourceTries >= 6) {
          return baseResult({
            status: 'source_not_found',
            source: st.source || '',
            availableSources: seenOptions,
            reason: `Required source "${cfg.sourceName}" not selected (current="${st.source || ''}", options=[${seenOptions.map((o) => o.name).join(', ')}]); refusing to touch another source`,
          });
        }
        sourceTries++;
        if (!st.options || st.options.length === 0) {
          steps.push('openSources');
          await callPilot('openSources');
        } else {
          const found = st.options.some((o) => o.name.toLowerCase() === cfg.sourceName.toLowerCase());
          if (!found) {
            return baseResult({
              status: 'source_not_found',
              source: st.source || '',
              availableSources: st.options,
              reason: `Configured source "${cfg.sourceName}" not in dropdown [${st.options.map((o) => o.name).join(', ')}]`,
            });
          }
          steps.push(`chooseSource:${cfg.sourceName}`);
          await callPilot('chooseSource', cfg.sourceName);
        }
        continue;
      }

      // 12. Step E: Go Live button check (or dry-run completion)
      if (st.goLive === 'on') {
        if (cfg.dryRun) {
          steps.push('dry_run_close');
          await callPilot('closeDialog');
          return baseResult({
            ok: true,
            status: 'dry_run_ready',
            title: seenTitle || cfg.title,
            source: seenSource || cfg.sourceName,
            sourceGreen: seenSourceGreen,
            visibility: seenVisibility || cfg.visibility,
            postText: seenPostText,
            availableSources: seenOptions,
            reason: 'Dry run passed: signed in, form filled, configured source active, Go Live button enabled (NOT clicked)',
          });
        }
        pressedAt = now;
        pressTries = 1;
        steps.push('goLive');
        await callPilot('goLive');
        continue;
      }

      // Go Live is disabled — wait for X's 20s ingest poll (or report dry-run source offline cleanly)
      if (waitingSince === 0) waitingSince = now;
      const waited = now - waitingSince;
      const sourceOff = /source must be on/i.test(st.reason || '');
      if (sourceOff && waited > Math.min(40_000, cfg.sourceWaitMs * 0.65) && reloads < 1) {
        reloads++;
        waitingSince = now;
        steps.push('reload_for_source');
        await callPilot('closeDialog');
        await cdp.send('Page.reload');
        visibilityDone = false;
        postDone = !cfg.postText.trim();
        visibilityTries = titleTries = postTries = openTries = sourceTries = 0;
        continue;
      }
      if (waited > cfg.sourceWaitMs) {
        if (cfg.dryRun) await callPilot('closeDialog').catch(() => {});
        return baseResult({
          status: sourceOff ? 'source_offline' : 'failed',
          title: seenTitle,
          source: seenSource,
          sourceGreen: seenSourceGreen,
          visibility: seenVisibility,
          postText: seenPostText,
          availableSources: seenOptions,
          reason: st.reason || 'Go Live button stayed disabled until timeout',
        });
      }
    }

    return baseResult({ status: 'failed', reason: 'Pilot exceeded hard deadline' });
  } catch (err) {
    return baseResult({
      status: 'failed',
      reason: (err as Error).message || String(err),
    });
  } finally {
    if (launched) await launched.cleanup();
  }
}

// ---------- Watchdog Integration (runs on larry) ----------

async function writeAtomic(path: string, content: string, mode?: number): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, content, mode ? { mode } : undefined);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function parseEnvFile(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

async function readEnvSafe(path: string): Promise<Record<string, string>> {
  try {
    return parseEnvFile(await readFile(path, 'utf8'));
  } catch {
    return {};
  }
}

async function runCmd(
  cmd: string[],
  timeoutMs = 180_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill('SIGTERM');
    } catch {}
  }, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { code: timedOut ? 124 : code, stdout, stderr: timedOut ? `${stderr}\nTIMEOUT` : stderr };
}

async function sendLarryReport(subject: string, htmlBody: string): Promise<void> {
  const bunBin = '/home/pi/.local/share/mise/installs/bun/latest/bin/bun';
  const reportBin = '/home/pi/.local/share/larry-mind/app/bin/larry-report';
  const tmpHtml = `/tmp/nixfm-autogolive-report-${process.pid}.html`;
  try {
    await stat(bunBin);
    await stat(reportBin);
    await writeFile(tmpHtml, htmlBody, { mode: 0o644 });
    const cmd =
      process.getuid && process.getuid() === 0
        ? ['sudo', '-u', 'pi', bunBin, reportBin, '--subject', subject, '--body', tmpHtml]
        : [bunBin, reportBin, '--subject', subject, '--body', tmpHtml];
    await runCmd(cmd, 30_000);
  } catch (err) {
    console.warn(`[autogolive] larry-report skipped: ${(err as Error).message}`);
  } finally {
    await rm(tmpHtml, { force: true }).catch(() => {});
  }
}

async function rearmXChatBridge(tweetId: string, broadcastId: string, xChatEnvPath: string): Promise<void> {
  const existing = await readEnvSafe(xChatEnvPath);
  const dailyCap = existing.X_CHAT_DAILY_BUDGET_USD || '0.35';
  const maxCalls = existing.X_CHAT_MAX_CALLS_PER_DAY || '800';
  const body = [
    `X_CHAT_TWEET_ID=${tweetId}`,
    `X_CHAT_BROADCAST_ID=${broadcastId}`,
    `X_CHAT_DAILY_BUDGET_USD=${dailyCap}`,
    `X_CHAT_MAX_CALLS_PER_DAY=${maxCalls}`,
    '',
  ].join('\n');
  await writeAtomic(xChatEnvPath, body, 0o600);
  await runCmd(['chown', 'pi:pi', xChatEnvPath], 5000).catch(() => {});
  await runCmd(['systemctl', 'enable', '--now', 'nixfm-x-chat.service'], 15_000);
  await runCmd(['systemctl', 'restart', 'nixfm-x-chat.service'], 15_000);
}

async function acquireLock(lockPath: string, staleMs = 300_000): Promise<(() => Promise<void>) | null> {
  try {
    const fh = await open(lockPath, 'wx', 0o600);
    await fh.writeFile(`${process.pid}\n`);
    await fh.close();
    return async () => {
      await rm(lockPath, { force: true }).catch(() => {});
    };
  } catch {
    try {
      const st = await stat(lockPath);
      if (Date.now() - st.mtimeMs > staleMs) {
        await rm(lockPath, { force: true }).catch(() => {});
        const fh = await open(lockPath, 'wx', 0o600);
        await fh.writeFile(`${process.pid}\n`);
        await fh.close();
        return async () => {
          await rm(lockPath, { force: true }).catch(() => {});
        };
      }
    } catch {}
    return null;
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

async function invokePilotRemoteOrLocal(
  env: Record<string, string>,
  opts: { dryRun: boolean; checkDialog: boolean },
): Promise<PilotRunResult> {
  const host = (env.X_AUTOGOLIVE_HOST || 'gus').trim();
  const remoteScript = (env.X_AUTOGOLIVE_REMOTE_SCRIPT || '/home/pi/.local/share/nixfm-xlive/x-auto-golive.ts').trim();
  const profileDir = (env.X_AUTOGOLIVE_PROFILE || '/home/pi/.config/nixfm-xstudio-profile').trim();
  const sourceName = (env.X_AUTOGOLIVE_SOURCE || 'NIXFM').trim();
  const title = (env.X_AUTOGOLIVE_TITLE || 'NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!').trim();
  const postText = (env.X_AUTOGOLIVE_POST_TEXT ?? title).trim();
  const visibility = (env.X_AUTOGOLIVE_VISIBILITY || 'public').trim().toLowerCase() === 'private' ? 'private' : 'public';

  if (host === 'local' || host === 'localhost') {
    return runStudioPilot({
      studioUrl: DEFAULT_STUDIO_URL,
      profileDir,
      chromiumBin: env.X_AUTOGOLIVE_CHROMIUM || '/usr/bin/chromium',
      title,
      postText,
      sourceName,
      visibility,
      dryRun: opts.dryRun,
      checkDialogOnDryRun: opts.checkDialog,
      tickMs: 1000,
      maxWaitMs: 60_000,
      sourceWaitMs: 65_000,
      verifyBroadcastIds: true,
    });
  }

  const remoteFlags = [
    'run',
    `--profile=${profileDir}`,
    `--source=${sourceName}`,
    `--title=${title}`,
    `--post-text=${postText}`,
    `--visibility=${visibility}`,
    ...(opts.dryRun ? ['--dry-run'] : []),
    ...(opts.checkDialog ? ['--check-dialog'] : []),
  ];
  const remoteCmd = `bun ${shellQuote(remoteScript)} ${remoteFlags.map(shellQuote).join(' ')}`;
  const sshBase = [
    'ssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    host,
    remoteCmd,
  ];
  const fullCmd = process.getuid && process.getuid() === 0 ? ['sudo', '-u', 'pi', ...sshBase] : sshBase;

  const out = await runCmd(fullCmd, 180_000);
  // Extract the last JSON line from stdout
  const lines = out.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('{')) {
      try {
        return JSON.parse(lines[i]) as PilotRunResult;
      } catch {}
    }
  }
  return {
    ok: false,
    status: 'failed',
    broadcastId: '',
    tweetId: '',
    tweetUrl: '',
    broadcastState: '',
    title,
    source: sourceName,
    sourceGreen: null,
    visibility,
    postText,
    availableSources: [],
    reason: `Remote pilot on ${host} exited ${out.code} without JSON output: ${(out.stderr || out.stdout).slice(0, 300)}`,
    steps: [`ssh:${host}`],
  };
}

async function runWatchdogCheck(args: { force: boolean; dryRun: boolean; checkDialog: boolean }): Promise<number> {
  const stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm-multistream';
  const autoEnvPath = process.env.X_AUTOGOLIVE_ENV || '/etc/nixfm-youtube/x-autogolive.env';
  const xChatEnvPath = process.env.X_CHAT_ENV || '/etc/nixfm-youtube/x-chat.env';
  const statePath = join(stateDir, 'x-autogolive-state.json');
  const lockPath = join(stateDir, 'x-autogolive.lock');

  await mkdir(stateDir, { recursive: true });
  const env = await readEnvSafe(autoEnvPath);
  const xChatEnv = await readEnvSafe(xChatEnvPath);

  let state = defaultAutoGoLiveState();
  try {
    state = { ...state, ...(JSON.parse(await readFile(statePath, 'utf8')) as Partial<AutoGoLiveState>) };
  } catch {}

  // In dry-run mode, run pilot directly without mutating daily caps (still clears needsLoginLatched on ok!)
  if (args.dryRun) {
    const res = await invokePilotRemoteOrLocal(env, { dryRun: true, checkDialog: args.checkDialog });
    console.log(JSON.stringify(res, null, 2));
    if (res.ok && state.needsLoginLatched) {
      state.needsLoginLatched = false;
      state.lastError = '';
      state.lastAction = 'dry_run_cleared_login_latch';
      state.updatedAt = new Date().toISOString();
      await writeAtomic(statePath, JSON.stringify(state, null, 2)).catch(() => {});
    }
    return res.ok ? 0 : 1;
  }

  // Verify x-live-state.json says we're actively streaming with 0 quick drops
  let xLiveStreaming = false;
  let xLiveQuickDrops = 99;
  try {
    const xLiveState = JSON.parse(await readFile(join(stateDir, 'x-live-state.json'), 'utf8')) as {
      phase?: string;
      quickDrops?: number;
    };
    xLiveStreaming = xLiveState.phase === 'streaming';
    xLiveQuickDrops = Number(xLiveState.quickDrops ?? 0);
  } catch {}

  const trackedBroadcastId = (xChatEnv.X_CHAT_BROADCAST_ID || '').trim();
  let broadcastState = 'UNKNOWN';
  if (trackedBroadcastId) {
    const info = (await fetchBroadcastsFree([trackedBroadcastId]))[trackedBroadcastId];
    broadcastState = info?.state || 'UNKNOWN';
  } else if (args.force) {
    broadcastState = 'ENDED';
  }

  const guardCfg: GuardConfig = {
    enabled: (env.X_AUTOGOLIVE_ENABLED || '0') === '1',
    requiredDeadChecks: Math.max(1, Number(env.X_AUTOGOLIVE_REQUIRED_CHECKS || '3')),
    cooldownSec: Math.max(60, Number(env.X_AUTOGOLIVE_COOLDOWN_SEC || '1800')),
    maxPerDay: Math.max(1, Number(env.X_AUTOGOLIVE_MAX_PER_DAY || '2')),
  };

  const decision = evaluateRecoveryDecision(state, broadcastState, Date.now(), guardCfg, {
    force: args.force,
    xLiveStreaming,
    xLiveQuickDrops,
  });

  if (decision.action === 'skip') {
    await writeAtomic(statePath, JSON.stringify(decision.nextState, null, 2));
    console.log(`[autogolive] SKIP (${trackedBroadcastId || 'none'}): ${decision.reason}`);
    return 0;
  }

  const release = await acquireLock(lockPath);
  if (!release) {
    console.log('[autogolive] SKIP: another auto-go-live run holds the lock');
    return 0;
  }

  try {
    console.log(`[autogolive] TRIGGERING recovery (${decision.reason})...`);
    const next = decision.nextState;
    next.lastAttemptAtMs = Date.now();
    await writeAtomic(statePath, JSON.stringify(next, null, 2));

    const res = await invokePilotRemoteOrLocal(env, { dryRun: false, checkDialog: false });
    console.log(`[autogolive] Pilot result: ${JSON.stringify(res)}`);

    if (res.ok && res.status === 'went_live') {
      next.consecutiveDeadChecks = 0;
      next.consecutiveErrors = 0;
      next.attemptsToday += 1;
      next.lastSuccessAtMs = Date.now();
      next.lastBroadcastId = res.broadcastId;
      next.lastTweetId = res.tweetId;
      next.needsLoginLatched = false;
      next.lastError = '';
      next.lastAction = 'went_live';
      await writeAtomic(statePath, JSON.stringify(next, null, 2));

      if (res.tweetId) {
        await rearmXChatBridge(res.tweetId, res.broadcastId, xChatEnvPath);
        console.log(`[autogolive] Re-armed nixfm-x-chat.service on tweet ${res.tweetId} (${res.broadcastId})`);
      }

      await sendLarryReport(
        'NIX/FM X Live Auto-Recovered (Hands-Free Go Live)',
        `<h2>NIX/FM 2.0 X Live Auto-Recovered</h2>
<p>Previous X broadcast <code>${trackedBroadcastId || 'unknown'}</code> timed out (${broadcastState}) while <code>nixfm-x-live.service</code> was streaming live.</p>
<ul>
  <li><strong>New Broadcast:</strong> <a href="https://x.com/i/broadcasts/${res.broadcastId}">${res.broadcastId}</a></li>
  <li><strong>New X Post:</strong> ${res.tweetUrl ? `<a href="${res.tweetUrl}">${res.tweetUrl}</a>` : '<em>none (check Post text config)</em>'}</li>
  <li><strong>Source:</strong> ${res.source}</li>
  <li><strong>X Chat Bridge:</strong> ${res.tweetId ? 'Re-armed automatically' : 'Not re-armed (no tweet_id returned)'}</li>
</ul>`,
      );
      return 0;
    }

    if (res.ok && res.status === 'already_live') {
      next.consecutiveDeadChecks = 0;
      next.consecutiveErrors = 0;
      next.needsLoginLatched = false;
      next.lastAction = 'already_live_detected';
      if (res.broadcastId) next.lastBroadcastId = res.broadcastId;
      await writeAtomic(statePath, JSON.stringify(next, null, 2));
      if (res.tweetId && res.broadcastId && res.broadcastId !== trackedBroadcastId) {
        await rearmXChatBridge(res.tweetId, res.broadcastId, xChatEnvPath);
        console.log(`[autogolive] Synced nixfm-x-chat.service to existing live broadcast ${res.broadcastId} (${res.tweetId})`);
      }
      return 0;
    }

    if (res.status === 'needs_login' || res.status === 'challenge_blocked') {
      next.needsLoginLatched = true;
      next.consecutiveErrors += 1;
      next.lastError = res.reason;
      next.lastAction = res.status;
      await writeAtomic(statePath, JSON.stringify(next, null, 2));

      await sendLarryReport(
        'NIX/FM X Auto-Go-Live Needs Manual X Studio Sign-In',
        `<h2>X Studio Session Needs Sign-In</h2>
<p><code>nixfm-x-live</code> is streaming, and the old X broadcast (<code>${trackedBroadcastId || 'none'}</code>) is <strong>${broadcastState}</strong>, so auto-Go-Live tried to recover.</p>
<p><strong>Stopped safely (${res.status}):</strong> ${res.reason}</p>
<p>Auto-Go-Live is latched off until you sign back in:</p>
<pre>nixfm-xlive autogolive login
nixfm-xlive autogolive dry-run</pre>`,
      );
      return 1;
    }

    next.consecutiveErrors += 1;
    next.lastError = res.reason;
    next.lastAction = `error_${res.status}`;
    await writeAtomic(statePath, JSON.stringify(next, null, 2));

    if (next.consecutiveErrors === 1 || next.consecutiveErrors === 3) {
      await sendLarryReport(
        `NIX/FM X Auto-Go-Live Failed (${res.status})`,
        `<h2>NIX/FM X Auto-Go-Live Failed</h2>
<p><strong>Status:</strong> <code>${res.status}</code></p>
<p><strong>Reason:</strong> ${res.reason}</p>
<p><strong>Steps:</strong> <code>${res.steps.join(' -> ')}</code></p>
<p>Inspect with <code>nixfm-xlive autogolive status</code> or test with <code>nixfm-xlive autogolive dry-run</code>.</p>`,
      );
    }
    return 1;
  } finally {
    await release();
  }
}

// ---------- CLI Entrypoint ----------

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 2) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[k] = next;
        i++;
      } else {
        out[k] = true;
      }
    }
  }
  return out;
}

if (import.meta.main) {
  const sub = process.argv[2] || 'help';
  const flags = parseFlags(process.argv.slice(3));

  if (sub === 'run') {
    const title = String(flags.title || 'NIX/FM 2.0: 24/7 Local-AI Tech & Omarchy Radio!');
    const postText = flags['post-text'] !== undefined ? String(flags['post-text']) : title;
    const result = await runStudioPilot({
      studioUrl: String(flags['studio-url'] || DEFAULT_STUDIO_URL),
      profileDir: String(flags.profile || '/home/pi/.config/nixfm-xstudio-profile'),
      chromiumBin: String(flags.chromium || '/usr/bin/chromium'),
      title,
      postText,
      sourceName: String(flags.source || 'NIXFM'),
      visibility: String(flags.visibility || 'public').toLowerCase() === 'private' ? 'private' : 'public',
      dryRun: Boolean(flags['dry-run']),
      checkDialogOnDryRun: Boolean(flags['check-dialog']),
      tickMs: Number(flags['tick-ms'] || 1000),
      maxWaitMs: Number(flags['max-wait-ms'] || 60_000),
      sourceWaitMs: Number(flags['source-wait-ms'] || 65_000),
      verifyBroadcastIds: flags['no-verify-api'] ? false : true,
    });
    console.log(JSON.stringify(result));
    process.exit(result.ok ? 0 : 1);
  } else if (sub === 'check-broadcast') {
    const id = process.argv[3] || '';
    if (!id) {
      console.error('Usage: x-auto-golive.ts check-broadcast <broadcastId>');
      process.exit(1);
    }
    const info = (await fetchBroadcastsFree([id]))[id] || { broadcastId: id, state: 'UNKNOWN', tweetId: '', status: '' };
    console.log(JSON.stringify(info, null, 2));
    process.exit(0);
  } else if (sub === 'watchdog-check') {
    const code = await runWatchdogCheck({
      force: Boolean(flags.force),
      dryRun: Boolean(flags['dry-run']),
      checkDialog: Boolean(flags['check-dialog']),
    });
    process.exit(code);
  } else {
    console.log('Usage: bun x-auto-golive.ts {run|check-broadcast <id>|watchdog-check} [flags]');
    process.exit(0);
  }
}
