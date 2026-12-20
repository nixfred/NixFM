// NIX/FM 4.0 Cloudflare Global Edge Guard
// Lives on Cloudflare's edge outside the home network so nixfm.com
// stays branded and informative even when the Atlanta studio modem is unplugged.

const FAILOVER_STATUSES = new Set([
  502, 503, 504,
  520, 521, 522, 523, 524, 525, 526,
  530, // Cloudflare Error 1033: Tunnel offline
]);

const STATIC_EXT_RE = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp3|mp4|webm|ogg|wav|m3u8|ts|txt|xml)$/i;

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><polygon points="32,3 58,18 58,46 32,61 6,46 6,18" fill="#07131c" stroke="#00f5a0" stroke-width="4"/><text x="32" y="40" text-anchor="middle" font-family="monospace" font-weight="900" font-size="24" fill="#00f5a0">&gt;_</text></svg>`;

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wantsHtml(request, pathname) {
  if (pathname.startsWith("/api/")) return false;
  if (STATIC_EXT_RE.test(pathname)) return false;
  const accept = (request.headers.get("Accept") || "").toLowerCase();
  if (!accept || accept.includes("text/html") || accept.includes("*/*")) return true;
  return false;
}

function buildApiUnavailableResponse(env, reason) {
  const etaMinutes = Number(env.ETA_MINUTES || 2) || 2;
  const body = JSON.stringify({
    status: "standby",
    edge: "cloudflare",
    reason,
    etaMinutes,
    badge: env.UPGRADE_BADGE || "STUDIO LINK STANDBY",
    headline: env.UPGRADE_HEADLINE || "We'll be right back!",
    message: env.UPGRADE_SUBHEAD || `Reconnecting to the Atlanta broadcast studio (~${etaMinutes} min).`,
    ts: new Date().toISOString(),
  });
  return new Response(body, {
    status: 503,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Retry-After": "60",
      "Access-Control-Allow-Origin": "*",
      "X-NixFM-Edge-Guard": reason,
    },
  });
}

function buildMaintenanceHtml(env, { preview = false, reason = "failover", originStatus = 530 } = {}) {
  const etaMinutes = Math.max(1, Number(env.ETA_MINUTES || 2) || 2);
  const etaEpoch = Number(env.ETA_EPOCH || 0) || 0;
  const badge = escHtml(env.UPGRADE_BADGE || "STUDIO LINK STANDBY");
  const headline = escHtml(env.UPGRADE_HEADLINE || "We'll be right back!");
  const subhead = escHtml(env.UPGRADE_SUBHEAD || "Reconnecting to the Atlanta broadcast studio.");
  const body = escHtml(
    env.UPGRADE_BODY ||
      "NIX/FM 4.0 is reconnecting to the studio. Leave this tab open to return to the station when the link recovers."
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#050a0f">
<title>NIX/FM 4.0 · Studio standby</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}">
<style>
  :root {
    --bg: #050a0f;
    --panel: rgba(9, 18, 28, 0.94);
    --panel-2: rgba(5, 12, 20, 0.88);
    --mint: #00f5a0;
    --teal: #00c4cc;
    --amber: #ffb84d;
    --text: #eaf6ff;
    --muted: #93b3c9;
    --line: rgba(0, 245, 160, 0.28);
    --line-soft: rgba(147, 179, 201, 0.16);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%;
    width: 100%;
    overflow: hidden;
    background:
      radial-gradient(circle at 18% 18%, rgba(0, 245, 160, 0.14), transparent 44%),
      radial-gradient(circle at 84% 82%, rgba(0, 196, 204, 0.16), transparent 48%),
      radial-gradient(circle at 50% 0%, rgba(255, 184, 77, 0.08), transparent 36%),
      var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .card {
    width: min(820px, 100%);
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 18px;
    padding: 24px 28px;
    box-shadow: 0 24px 80px rgba(0, 0, 0, 0.68), 0 0 42px rgba(0, 245, 160, 0.09);
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-weight: 900;
    letter-spacing: 1.2px;
    font-size: 15px;
    color: var(--text);
  }
  .brand-tag {
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(0, 245, 160, 0.13);
    border: 1px solid rgba(0, 245, 160, 0.36);
    color: var(--mint);
    font-size: 12px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(255, 184, 77, 0.14);
    border: 1px solid rgba(255, 184, 77, 0.48);
    color: var(--amber);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.8px;
    text-transform: uppercase;
  }
  .pill.live {
    background: rgba(0, 245, 160, 0.16);
    border-color: rgba(0, 245, 160, 0.58);
    color: var(--mint);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
    box-shadow: 0 0 10px currentColor;
    animation: pulse 1.4s infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.42; transform: scale(0.8); }
  }
  .hero {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 20px;
    align-items: center;
  }
  h1 {
    font-size: clamp(24px, 3.6vw, 34px);
    line-height: 1.12;
    font-weight: 900;
    letter-spacing: -0.4px;
  }
  h1 .accent {
    display: block;
    color: var(--mint);
    margin-top: 4px;
  }
  .sub {
    margin-top: 10px;
    color: var(--muted);
    font-size: 14.5px;
    line-height: 1.5;
  }
  .timer-box {
    min-width: 178px;
    text-align: center;
    padding: 15px 20px;
    border-radius: 14px;
    background: rgba(0, 245, 160, 0.08);
    border: 1px solid rgba(0, 245, 160, 0.36);
  }
  .timer-label {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 1px;
    color: var(--teal);
    text-transform: uppercase;
  }
  .timer-val {
    margin-top: 5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 40px;
    font-weight: 900;
    color: var(--mint);
    letter-spacing: 1px;
    line-height: 1;
  }
  .timer-note {
    margin-top: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    color: var(--muted);
  }
  .channels {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }
  .ch-box {
    padding: 10px 12px;
    border-radius: 11px;
    background: var(--panel-2);
    border: 1px solid var(--line-soft);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .ch-kicker {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.7px;
    color: var(--teal);
    text-transform: uppercase;
  }
  .ch-val {
    font-size: 13px;
    font-weight: 700;
    color: var(--text);
  }
  .bars {
    height: 22px;
    display: flex;
    align-items: flex-end;
    gap: 4px;
    padding: 0 2px;
  }
  .bar {
    flex: 1;
    border-radius: 3px;
    background: linear-gradient(180deg, var(--mint), var(--teal));
    opacity: 0.45;
    animation: eq 1.6s ease-in-out infinite alternate;
  }
  @keyframes eq {
    0% { height: 22%; opacity: 0.25; }
    100% { height: 100%; opacity: 0.85; }
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 12px;
    border-top: 1px solid var(--line-soft);
  }
  .poll-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    color: var(--muted);
  }
  .poll-ok { color: var(--mint); font-weight: 800; }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 999px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    font-weight: 800;
    text-decoration: none;
    cursor: pointer;
    border: 1px solid rgba(0, 245, 160, 0.4);
    background: rgba(0, 245, 160, 0.12);
    color: var(--mint);
    transition: transform 0.12s ease, background 0.12s ease;
  }
  .btn:hover { background: rgba(0, 245, 160, 0.22); transform: translateY(-1px); }
  .btn.x-pill {
    border-color: rgba(255, 184, 77, 0.5);
    background: rgba(255, 184, 77, 0.14);
    color: var(--amber);
  }
  .btn.x-pill:hover { background: rgba(255, 184, 77, 0.24); }
  @media (max-width: 680px) {
    body { padding: 12px; }
    .card { padding: 18px 16px; gap: 13px; }
    .hero { grid-template-columns: 1fr; gap: 12px; }
    .timer-box { display: flex; align-items: center; justify-content: space-between; text-align: left; padding: 11px 14px; }
    .timer-val { font-size: 30px; margin-top: 0; }
    .timer-note { display: none; }
    .channels { grid-template-columns: 1fr; gap: 7px; }
    .ch-box { flex-direction: row; align-items: center; justify-content: space-between; padding: 8px 11px; }
    .sub { font-size: 13.5px; }
    .bars { height: 14px; }
  }
</style>
</head>
<body>
  <main class="card" role="main">
    <div class="top-row">
      <div class="brand">
        <svg width="26" height="26" viewBox="0 0 64 64" aria-hidden="true">
          <polygon points="32,3 58,18 58,46 32,61 6,46 6,18" fill="#07131c" stroke="#00f5a0" stroke-width="4"/>
          <text x="32" y="40" text-anchor="middle" font-family="monospace" font-weight="900" font-size="23" fill="#00f5a0">&gt;_</text>
        </svg>
        <span>nixfred</span>
        <span class="brand-tag">NIX/FM 4.0</span>
      </div>
      <div class="pill" id="statusPill">
        <span class="dot"></span>
        <span id="statusPillTxt">${badge}</span>
      </div>
    </div>

    <div class="hero">
      <div>
        <h1>${headline}<span class="accent">${subhead}</span></h1>
        <p class="sub">${body}</p>
      </div>
      <div class="timer-box">
        <div>
          <div class="timer-label">ESTIMATED RETURN</div>
          <div class="timer-note">AUTO-RECONNECT ACTIVE</div>
        </div>
        <div class="timer-val" id="countdownTxt">${String(etaMinutes).padStart(2, "0")}:00</div>
      </div>
    </div>

    <div class="bars" id="eqBars" aria-hidden="true"></div>

    <div class="channels">
      <div class="ch-box">
        <span class="ch-kicker">CH 1 · TALK RADIO</span>
        <span class="ch-val">Reconnecting live signal</span>
      </div>
      <div class="ch-box">
        <span class="ch-kicker">CH 2 · OMARCHY RADIO</span>
        <span class="ch-val">Returning right after</span>
      </div>
      <div class="ch-box">
        <span class="ch-kicker">ATLANTA GLASS STUDIO</span>
        <span class="ch-val">Local AI · $0 Cloud</span>
      </div>
    </div>

    <div class="footer">
      <div class="poll-wrap">
        <span id="pollState">${preview ? "Preview mode (live station is currently online)." : "Checking studio signal every 10s..."}</span>
      </div>
      <div class="actions">
        <button type="button" class="btn" id="checkBtn">Check Now</button>
        <a class="btn x-pill" href="https://x.com/NixFred" target="_blank" rel="noopener noreferrer">@NixFred on X</a>
      </div>
    </div>
  </main>

<script>
(function () {
  const PREVIEW = ${preview ? "true" : "false"};
  const ETA_MINUTES = ${etaMinutes};
  const FIXED_ETA_EPOCH = ${etaEpoch};
  const countdownEl = document.getElementById("countdownTxt");
  const pollStateEl = document.getElementById("pollState");
  const statusPill = document.getElementById("statusPill");
  const statusPillTxt = document.getElementById("statusPillTxt");
  const checkBtn = document.getElementById("checkBtn");
  const eqBars = document.getElementById("eqBars");

  for (let i = 0; i < 28; i++) {
    const b = document.createElement("span");
    b.className = "bar";
    b.style.animationDelay = ((i * 97) % 1400) + "ms";
    b.style.animationDuration = (900 + ((i * 131) % 900)) + "ms";
    eqBars.appendChild(b);
  }

  let targetEpoch = FIXED_ETA_EPOCH;
  if (!targetEpoch) {
    const key = "nixfm_upgrade_eta_v1";
    const now = Math.floor(Date.now() / 1000);
    let saved = 0;
    try { saved = Number(sessionStorage.getItem(key) || 0); } catch {}
    if (saved > now && saved <= now + 3600) {
      targetEpoch = saved;
    } else {
      targetEpoch = now + ETA_MINUTES * 60;
      try { sessionStorage.setItem(key, String(targetEpoch)); } catch {}
    }
  }

  let recovered = false;
  let nextPollIn = 10;

  function tick() {
    if (recovered) return;
    const rem = Math.max(0, targetEpoch - Math.floor(Date.now() / 1000));
    const mm = String(Math.floor(rem / 60)).padStart(2, "0");
    const ss = String(rem % 60).padStart(2, "0");
    countdownEl.textContent = rem > 0 ? (mm + ":" + ss) : "SOON";

    if (!PREVIEW) {
      nextPollIn--;
      if (nextPollIn <= 0) {
        nextPollIn = 10;
        probe();
      } else {
        pollStateEl.textContent = "Checking studio signal in " + nextPollIn + "s...";
      }
    }
  }

  async function probe() {
    if (recovered) return;
    pollStateEl.textContent = "Pinging Atlanta studio...";
    try {
      const r = await fetch("/api/health?edge_probe=" + Date.now(), { cache: "no-store" });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        if (d && d.status === "on-air") {
          if (PREVIEW) {
            pollStateEl.innerHTML = '<span class="poll-ok">Studio is LIVE right now (preview mode stays open).</span>';
            return;
          }
          recovered = true;
          try { sessionStorage.removeItem("nixfm_upgrade_eta_v1"); } catch {}
          statusPill.classList.add("live");
          statusPillTxt.textContent = "BACK ON AIR";
          countdownEl.textContent = "LIVE";
          pollStateEl.innerHTML = '<span class="poll-ok">Signal is back! Tuning you straight into NIX/FM 2.0...</span>';
          setTimeout(() => { window.location.reload(); }, 1000);
          return;
        }
      }
      pollStateEl.textContent = "Waiting for Atlanta studio signal... next check in 10s.";
    } catch {
      pollStateEl.textContent = "Waiting for Atlanta studio signal... next check in 10s.";
    }
  }

  checkBtn.addEventListener("click", () => {
    nextPollIn = 10;
    probe();
  });

  tick();
  setInterval(tick, 1000);
})();
</script>
<!-- edge-guard: ${escHtml(reason)} status=${originStatus} -->
</body>
</html>`;
}

function buildMaintenanceResponse(request, env, pathname, { preview = false, reason = "failover", originStatus = 530 } = {}) {
  if (pathname === "/favicon.ico") {
    return new Response(FAVICON_SVG, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "no-store",
        "X-NixFM-Edge-Guard": reason,
      },
    });
  }
  if (!preview && (pathname.startsWith("/api/") || pathname === "/edge/status.json")) {
    return buildApiUnavailableResponse(env, reason);
  }
  if (!preview && !wantsHtml(request, pathname)) {
    return new Response("NIX/FM is briefly reconnecting to the Atlanta studio. Back shortly.", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "60",
        "X-NixFM-Edge-Guard": reason,
      },
    });
  }
  const html = buildMaintenanceHtml(env, { preview, reason, originStatus });
  return new Response(html, {
    status: preview ? 200 : 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Retry-After": "60",
      "X-NixFM-Edge-Guard": reason,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    // Keep the historical hosts working for clients that cached the old 301.
    // Set the authority explicitly so even a path beginning with // stays local.
    if (url.hostname === "www.nixfm.com" || (url.hostname === "nixfm.com" && url.protocol === "http:")) {
      return new Response(null, { status: 308, headers: {
        Location: "https://nixfm.com" + pathname + url.search,
        "Cache-Control": "public, max-age=300",
      } });
    }
    // Only the custom-domain deployment needs an explicit origin. Both
    // domains share the same zone so IP-based listener counting still works.
    if (url.hostname === "nixfm.com" && env.STATION_ORIGIN === "live.nixfm.com") {
      url.host = "live.nixfm.com";
      url.port = "";
      request = new Request(url, request);
      if (/^\/(?:stream\.mp3|omarchy\.mp3|standby\.mp3|api\/events)$/.test(pathname) ||
          /^\/(?:art|clips|ch2|iptv)\//.test(pathname)) {
        return fetch(request, { redirect: "manual" });
      }
    }
    const mode = String(env.MAINTENANCE_MODE || "auto").toLowerCase();

    if (pathname === "/__edge-guard-status") {
      return new Response(
        JSON.stringify({
          guard: "nixfm-edge-guard",
          mode,
          etaMinutes: Number(env.ETA_MINUTES || 2) || 2,
          etaEpoch: Number(env.ETA_EPOCH || 0) || 0,
          headline: env.UPGRADE_HEADLINE || "",
          subhead: env.UPGRADE_SUBHEAD || "",
          ts: new Date().toISOString(),
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-NixFM-Edge-Guard": "status",
          },
        }
      );
    }

    if (pathname === "/__edge-maintenance-preview") {
      return buildMaintenanceResponse(request, env, pathname, {
        preview: true,
        reason: "preview",
        originStatus: 200,
      });
    }

    if (mode === "force" || mode === "on" || mode === "maintenance") {
      // Keep live CT 131 standby Icecast mounts & edge status readable even in force-maintenance mode
      if (pathname === "/stream.mp3" || pathname === "/omarchy.mp3" || pathname === "/edge/status.json") {
        return fetch(request);
      }
      return buildMaintenanceResponse(request, env, pathname, {
        preview: false,
        reason: "force",
        originStatus: 503,
      });
    }

    // Pass WebSocket upgrades straight through untouched
    if ((request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
      return fetch(request);
    }

    // Auto failover mode: forward transparently to origin; intercept 530 / 52x / 502-504 / timeout
    try {
      let fetchInit = undefined;
      if (request.method === "GET" || request.method === "HEAD") {
        if (pathname === "/api/health") {
          fetchInit = { signal: AbortSignal.timeout(5000) };
        } else if (wantsHtml(request, pathname)) {
          fetchInit = { signal: AbortSignal.timeout(10000) };
        }
      }

      const resp = await fetch(request, { ...fetchInit, redirect: "manual" });

      if (FAILOVER_STATUSES.has(resp.status)) {
        return buildMaintenanceResponse(request, env, pathname, {
          preview: false,
          reason: `failover-${resp.status}`,
          originStatus: resp.status,
        });
      }

      if (resp.status === 101 || resp.status === 204 || resp.status === 304) {
        return resp;
      }

      const out = new Response(resp.body, resp);
      out.headers.set("X-NixFM-Edge-Guard", "pass");
      return out;
    } catch {
      return buildMaintenanceResponse(request, env, pathname, {
        preview: false,
        reason: "failover-exception",
        originStatus: 530,
      });
    }
  },
};
