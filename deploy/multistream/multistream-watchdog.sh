#!/usr/bin/env bash
# NIX/FM 2.0 Multistream Watcher (YouTube Live + X Live Zero-Copy Relay)
# Runs every 2 minutes via systemd timer:
#   1. Verifies nixfm-youtube.service is active AND its ffmpeg process is actively writing bytes (not zombied).
#   2. If X_LIVE_ENABLED=1 in /etc/nixfm-youtube/x-live.env, verifies nixfm-x-live.service is active AND pumping bytes.
#   3. Auto-heals stalled/dead services independently (X restart never drops YouTube!).
#   4. Sends a larry-report email alert if either stream fails 3 consecutive checks (~6 min).
set -euo pipefail

STATE_DIR="/var/lib/nixfm-multistream"
mkdir -p "$STATE_DIR"
YT_ENV_FILE="/etc/nixfm-youtube/env"
X_ENV_FILE="/etc/nixfm-youtube/x-live.env"
YOUTUBE_LIVE_ENABLED=0
if [[ -f "$YT_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$YT_ENV_FILE"
fi
export YOUTUBE_LIVE_ENABLED="${YOUTUBE_LIVE_ENABLED:-0}"

# Router-reboot / WAN-outage guard: if WAN (1.1.1.1:443 & 8.8.8.8:443) is unreachable,
# likely a UDM7 router firmware/code update reboot is in progress. Hold destructive
# restarts and alert spam cleanly; streams will auto-heal on the first tick once WAN returns.
wan_is_up() {
  timeout 3 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null \
    || timeout 3 bash -c 'exec 3<>/dev/tcp/8.8.8.8/443' 2>/dev/null
}
if ! wan_is_up; then
  echo "[watchdog] WAN/router unreachable (router reboot or code update in progress) — holding restarts & alerts until WAN returns"
  exit 0
fi

check_service_stream() {
  local svc="$1"
  local tag="$2"
  local bytes_file="${STATE_DIR}/${tag}.bytes"
  local fails_file="${STATE_DIR}/${tag}.fails"

  local prev_fails=0
  [[ -f "$fails_file" ]] && prev_fails="$(cat "$fails_file" 2>/dev/null || echo 0)"

  # 1. Must be active
  if ! systemctl is-active --quiet "$svc"; then
    echo "[watchdog] ${svc} is NOT active — restarting..."
    systemctl restart "$svc" || true
    echo $((prev_fails + 1)) > "$fails_file"
    return 1
  fi

  # 2. Find ALL ffmpeg PIDs inside this service's cgroup (nixfm-youtube runs both the local
  # UDP encoder and the decoupled zero-copy YouTube RTMP pusher inside one cgroup!)
  local main_pid
  main_pid="$(systemctl show -p MainPID --value "$svc" 2>/dev/null || echo 0)"
  local ff_pids=()
  if [[ "$main_pid" -gt 1 ]]; then
    local cg
    cg="$(systemctl show -p ControlGroup --value "$svc" 2>/dev/null || true)"
    if [[ -n "$cg" && -f "/sys/fs/cgroup${cg}/cgroup.procs" ]]; then
      while read -r p; do
        if [[ -r "/proc/${p}/comm" ]] && [[ "$(cat "/proc/${p}/comm" 2>/dev/null)" == "ffmpeg" ]]; then
          ff_pids+=("$p")
        fi
      done < "/sys/fs/cgroup${cg}/cgroup.procs"
    fi
    if [[ "${#ff_pids[@]}" -eq 0 ]]; then
      while read -r p; do
        [[ -n "$p" ]] && ff_pids+=("$p")
      done < <(pgrep -P "$main_pid" -f "ffmpeg" 2>/dev/null || true)
    fi
  fi

  if [[ "${#ff_pids[@]}" -eq 0 ]]; then
    # If x-live is intentionally in 60s circuit-breaker backoff, don't thrash it
    if [[ "$tag" == "xlive" && -f "${STATE_DIR}/x-live-state.json" ]] && grep -q '"phase": "backoff"' "${STATE_DIR}/x-live-state.json"; then
      echo "[watchdog] ${svc} in X quick-drop backoff (check stream key / Live Studio source)"
      echo $((prev_fails + 1)) > "$fails_file"
      return 1
    fi
    echo "[watchdog] ${svc} active but NO ffmpeg child found — restarting..."
    systemctl restart "$svc" || true
    echo $((prev_fails + 1)) > "$fails_file"
    return 1
  fi

  # 3. Check real TCP bytes_acked pushed to RTMP/RTMPS ingest ONLY (peer port 1935 or 443)
  # across all ffmpeg PIDs in this unit, excluding inbound Icecast pull sockets (:8000).
  # Require 2 consecutive flat ticks (and never treat a freshly reconnected counter drop as a stall).
  local pid_list_csv
  pid_list_csv="$(IFS=,; echo "${ff_pids[*]}")"
  local cur_info
  cur_info="$(ss -tipn 2>/dev/null | awk -v pids=",${pid_list_csv}," '
    {
      if (match($0, /pid=[0-9]+,/)) {
        pid = substr($0, RSTART + 4, RLENGTH - 5)
        if (index(pids, "," pid ",") > 0 && $5 ~ /:(1935|443|80)$/) {
          hit = 1
          active_pid = pid
          next
        }
      }
      if (hit) {
        if (match($0, /bytes_acked:[0-9]+/)) {
          s = substr($0, RSTART + 12, RLENGTH - 12)
          total += s + 0
        }
        hit = 0
      }
    }
    END { printf "%s %.0f\n", (active_pid ? active_pid : "0"), total+0 }
  ')"
  local ff_pid cur_bytes
  read -r ff_pid cur_bytes <<< "$cur_info"
  [[ -z "$ff_pid" || "$ff_pid" == "0" ]] && ff_pid="${ff_pids[0]}"
  cur_bytes="${cur_bytes:-0}"

  local prev_pid="" prev_bytes=0 flat_ticks=0
  if [[ -f "$bytes_file" ]]; then
    read -r prev_pid prev_bytes flat_ticks < "$bytes_file" || true
  fi
  flat_ticks="${flat_ticks:-0}"

  if [[ "$prev_pid" == "$ff_pid" && "$cur_bytes" -eq "$prev_bytes" ]]; then
    flat_ticks=$((flat_ticks + 1))
    echo "${ff_pid} ${cur_bytes} ${flat_ticks}" > "$bytes_file"
    if [[ "$flat_ticks" -ge 2 ]]; then
      echo "[watchdog] ${svc} ffmpeg pid=${ff_pid} STALLED (0 RTMP/RTMPS bytes_acked across 2 ticks / 4m) — restarting!"
      systemctl restart "$svc" || true
      echo $((prev_fails + 1)) > "$fails_file"
      return 1
    fi
    echo "[watchdog] WARN ${svc} ffmpeg pid=${ff_pid} flat bytes_acked (${cur_bytes}, tick 1/2 — observing before restart)"
    return 0
  fi

  echo "${ff_pid} ${cur_bytes} 0" > "$bytes_file"

  if [[ "$prev_fails" -gt 0 ]]; then
    echo "[watchdog] ${svc} RECOVERED (ffmpeg pid=${ff_pid}, bytes_acked=${cur_bytes})"
  else
    echo "[watchdog] OK ${svc} (ffmpeg pid=${ff_pid}, bytes_acked=${cur_bytes})"
  fi
  echo 0 > "$fails_file"
  return 0
}

alert_if_stuck() {
  local svc="$1"
  local tag="$2"
  local fails_file="${STATE_DIR}/${tag}.fails"
  local alerted_file="${STATE_DIR}/${tag}.alerted"
  local fails=0
  [[ -f "$fails_file" ]] && fails="$(cat "$fails_file" 2>/dev/null || echo 0)"
  if [[ "$fails" -eq 3 && ! -f "$alerted_file" ]]; then
    touch "$alerted_file"
    local tmp_html="/tmp/nixfm-ms-alert-${tag}.html"
    cat > "$tmp_html" <<EOF
<h2>NIX/FM Multistream Watchdog Alert: ${svc}</h2>
<p><strong>${svc}</strong> failed 3 consecutive health checks (~6 minutes) on host <code>larry</code>.</p>
<p>Run <code>nixfm-xlive status</code> or <code>journalctl -u ${svc} -n 40</code> to inspect.</p>
EOF
    if [[ -x /home/pi/.local/share/mise/installs/bun/latest/bin/bun && -f /home/pi/.local/share/larry-mind/app/bin/larry-report ]]; then
      sudo -u pi /home/pi/.local/share/mise/installs/bun/latest/bin/bun \
        /home/pi/.local/share/larry-mind/app/bin/larry-report \
        --subject "NIX/FM Multistream Alert: ${svc} down" \
        --body "$tmp_html" || true
    fi
    rm -f "$tmp_html"
  elif [[ "$fails" -eq 0 && -f "$alerted_file" ]]; then
    rm -f "$alerted_file"
  fi
}

check_shared_encoder_hls() {
  local svc="nixfm-youtube.service"
  local tag="encoder"
  local fails_file="${STATE_DIR}/${tag}.fails"
  local m3u8="/dev/shm/nixfm-hls/ch1/stream.m3u8"
  local prev_fails=0
  [[ -f "$fails_file" ]] && prev_fails="$(cat "$fails_file" 2>/dev/null || echo 0)"

  if ! systemctl is-active --quiet "$svc"; then
    echo "[watchdog] ${svc} (shared encoder) is NOT active — restarting..."
    systemctl restart "$svc" || true
    echo $((prev_fails + 1)) > "$fails_file"
    return 1
  fi

  local main_pid cg has_ff=0
  main_pid="$(systemctl show -p MainPID --value "$svc" 2>/dev/null || echo 0)"
  cg="$(systemctl show -p ControlGroup --value "$svc" 2>/dev/null || true)"
  if [[ -n "$cg" && -f "/sys/fs/cgroup${cg}/cgroup.procs" ]]; then
    while read -r p; do
      if [[ -r "/proc/${p}/comm" ]] && [[ "$(cat "/proc/${p}/comm" 2>/dev/null)" == "ffmpeg" ]]; then
        has_ff=1; break
      fi
    done < "/sys/fs/cgroup${cg}/cgroup.procs"
  elif [[ "$main_pid" -gt 1 ]] && pgrep -P "$main_pid" -f "ffmpeg" >/dev/null 2>&1; then
    has_ff=1
  fi

  if [[ "$has_ff" -eq 0 ]]; then
    echo "[watchdog] ${svc} active but NO ffmpeg encoder child found — restarting..."
    systemctl restart "$svc" || true
    echo $((prev_fails + 1)) > "$fails_file"
    return 1
  fi

  if [[ -f "$m3u8" ]]; then
    local age
    age="$(( $(date +%s) - $(stat -c %Y "$m3u8" 2>/dev/null || echo 0) ))"
    if [[ "$age" -gt 30 ]]; then
      local next_fails=$((prev_fails + 1))
      echo "$next_fails" > "$fails_file"
      if [[ "$next_fails" -ge 2 ]]; then
        echo "[watchdog] ${svc} shared encoder HLS output STALE (${age}s, strike ${next_fails}/2) — restarting!"
        systemctl restart "$svc" || true
        return 1
      fi
      echo "[watchdog] WARN ${svc} CH1 HLS age=${age}s (strike 1/2 — observing before restart)"
      return 0
    fi
    echo "[watchdog] OK ${svc} shared encoder (YouTube disabled; CH1 HLS fresh ${age}s)"
  else
    echo "[watchdog] OK ${svc} shared encoder running (YouTube disabled)"
  fi
  echo 0 > "$fails_file"
  return 0
}

# Watch primary shared encoder (YouTube RTMP bytes when YOUTUBE_LIVE_ENABLED=1, else local HLS liveness)
if [[ "$YOUTUBE_LIVE_ENABLED" == "1" ]]; then
  check_service_stream "nixfm-youtube.service" "youtube" || true
  alert_if_stuck "nixfm-youtube.service" "youtube"
else
  check_shared_encoder_hls || true
  alert_if_stuck "nixfm-youtube.service" "encoder"
fi

# Watch X Live relay ONLY when enabled & configured
X_LIVE_ENABLED=0
X_STREAM_KEY=""
if [[ -f "$X_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$X_ENV_FILE"
fi
if [[ "${X_LIVE_ENABLED:-0}" == "1" && -n "${X_STREAM_KEY:-}" ]]; then
  xlive_ok=0
  if check_service_stream "nixfm-x-live.service" "xlive"; then
    xlive_ok=1
  fi
  alert_if_stuck "nixfm-x-live.service" "xlive"

  # Hands-free X Live Auto-Go-Live recovery: when nixfm-x-live is actively pumping bytes
  # to X ingest, check whether X permanently TIMED_OUT/ENDED the old broadcast and auto-recover.
  if [[ "$xlive_ok" -eq 1 && -f "/etc/nixfm-youtube/x-autogolive.env" && -f "/opt/nixfm-youtube/x-auto-golive.ts" ]]; then
    BUN_BIN="$(command -v bun || echo /home/pi/.local/share/mise/installs/bun/latest/bin/bun)"
    if [[ -x "$BUN_BIN" ]]; then
      "$BUN_BIN" /opt/nixfm-youtube/x-auto-golive.ts watchdog-check || true
    fi
  fi
fi

# Push read-only Multistream Heartbeat to VM 130 so Hex Perf displays live YT/X/HLS telemetry
python3 - << 'PYEOF' 2>/dev/null || true
import json, os, subprocess, time, urllib.request

def rdj(p):
    try: return json.load(open(p))
    except: return {}

def rd_bytes(p):
    try:
        parts = open(p).read().strip().split()
        return int(parts[1]) if len(parts) >= 2 else 0
    except: return 0

def file_age(p):
    try: return max(0, int(time.time() - os.path.getmtime(p)))
    except: return None

def svc_active(u):
    r = subprocess.run(["systemctl", "is-active", u], capture_output=True, text=True)
    return r.stdout.strip() == "active"

yt_enabled = os.environ.get("YOUTUBE_LIVE_ENABLED", "0") == "1"
yt_st = rdj("/var/lib/nixfm-multistream/yt-live-state.json")
x_st = rdj("/var/lib/nixfm-multistream/x-live-state.json")
payload = {
    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "youtube": {
        "active": svc_active("nixfm-youtube.service") if yt_enabled else False,
        "phase": (yt_st.get("phase") or ("streaming" if svc_active("nixfm-youtube.service") else "stopped")) if yt_enabled else "disabled",
        "bytesAcked": rd_bytes("/var/lib/nixfm-multistream/youtube.bytes") if yt_enabled else 0,
    },
    "xLive": {
        "active": svc_active("nixfm-x-live.service"),
        "phase": x_st.get("phase") or "unknown",
        "enabled": bool(x_st.get("enabled")),
        "bytesAcked": rd_bytes("/var/lib/nixfm-multistream/xlive.bytes"),
    },
    "ch1Hls": {
        "active": svc_active("nixfm-ch1-hls.service"),
        "ageSec": file_age("/dev/shm/nixfm-hls/ch1/stream.m3u8"),
    },
    "ch2Hls": {
        "active": svc_active("nixfm-ch2-hls.service"),
        "ageSec": file_age("/dev/shm/nixfm-hls/ch2/stream.m3u8"),
    },
}
req = urllib.request.Request(
    "http://10.0.0.46:7700/internal/multistream-heartbeat",
    data=json.dumps(payload).encode("utf-8"),
    headers={"Content-Type": "application/json"},
    method="POST",
)
urllib.request.urlopen(req, timeout=4).read()
PYEOF
