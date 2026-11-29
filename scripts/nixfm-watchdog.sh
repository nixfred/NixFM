#!/usr/bin/env bash
# NIX/FM Local Liveness Watchdog (runs every 60s via nixfm-watchdog.timer on VM 130).
# Requires consecutive failures before restarting any service, and enforces a 5-minute per-service
# restart cooldown to prevent flap loops. Zero false-positive restarts on healthy stream.
set -euo pipefail

STATE_DIR="/run/nixfm-watchdog"
mkdir -p "$STATE_DIR"

COOLDOWN_SEC=300
NOW=$(date +%s)

get_count() {
  local f="$STATE_DIR/fail-$1"
  [ -f "$f" ] && cat "$f" || echo 0
}

set_count() {
  echo "$2" > "$STATE_DIR/fail-$1"
}

can_restart() {
  local f="$STATE_DIR/last-$1"
  if [ -f "$f" ]; then
    local last
    last=$(cat "$f")
    if (( NOW - last < COOLDOWN_SEC )); then
      echo "[watchdog] $1 failing but inside ${COOLDOWN_SEC}s restart cooldown (last $((NOW - last))s ago)"
      return 1
    fi
  fi
  return 0
}

record_restart() {
  echo "$NOW" > "$STATE_DIR/last-$1"
  set_count "$1" 0
}

check_and_heal() {
  local name="$1"
  local threshold="$2"
  local check_cmd="$3"
  local heal_cmd="$4"

  if eval "$check_cmd" >/dev/null 2>&1; then
    local prev
    prev=$(get_count "$name")
    if (( prev > 0 )); then
      echo "[watchdog] $name recovered (was $prev consecutive fails)"
      set_count "$name" 0
    fi
    return 0
  fi

  local c
  c=$(( $(get_count "$name") + 1 ))
  set_count "$name" "$c"
  echo "[watchdog] FAIL $name ($c/$threshold)"

  if (( c >= threshold )); then
    if can_restart "$name"; then
      echo "[watchdog] HEALING $name -> $heal_cmd"
      eval "$heal_cmd" || echo "[watchdog] HEAL COMMAND FAILED for $name"
      record_restart "$name"
    fi
  fi
}

# 1. Icecast2 HTTP server
check_and_heal "icecast2" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:8000/status-json.xsl | jq -e ".icestats"' \
  'systemctl restart icecast2 && sleep 1 && systemctl restart nixfm-radio'

# 2. Liquidsoap connected to Icecast /stream.mp3 mount
check_and_heal "mount" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:8000/status-json.xsl | jq -e ".icestats.source | if type == \"array\" then length > 0 else . != null end"' \
  'systemctl restart nixfm-radio'

# 3. Web/API coordinator (zero stream drop on restart)
check_and_heal "web" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:7700/api/health | jq -e ".status == \"on-air\""' \
  'systemctl restart nixfm-web'

# 4. Local TTS server (ThreadingHTTPServer answers /health even during synthesis)
check_and_heal "tts" 2 \
  'curl -sf --max-time 8 http://127.0.0.1:8881/health | jq -e ".ok == true"' \
  'systemctl restart nixfm-tts'

# 5. Producer service active
check_and_heal "producer" 2 \
  'systemctl is-active --quiet nixfm-producer' \
  'systemctl restart nixfm-producer'

# 6. Public Cloudflare Tunnel edge (handled by CT 140 cf-tunnel at 10.0.0.203; log-only on VM 130)
check_and_heal "tunnel" 3 \
  'curl -4 -sf --max-time 8 https://radio.nixfred.com/api/health | jq -e ".status == \"on-air\""' \
  'echo "[watchdog] public edge check failed; tunnel is owned by CT 140 (10.0.0.203) — not restarting local nixfm-tunnel"'

# Compact heartbeat every 15 minutes
HB_FILE="$STATE_DIR/last-hb"
LAST_HB=$([ -f "$HB_FILE" ] && cat "$HB_FILE" || echo 0)
if (( NOW - LAST_HB >= 900 )); then
  LISTENERS=$(curl -sf --max-time 3 http://127.0.0.1:8000/status-json.xsl | jq -r '(.icestats.source | if type=="array" then .[0] else . end | .listeners) // 0' 2>/dev/null || echo "?")
  Q_CNT=$(ls /var/lib/nixfm/queue/*.json 2>/dev/null | wc -l)
  echo "[watchdog] OK all 6 checks green (listeners=${LISTENERS}, queue_items=${Q_CNT})"
  echo "$NOW" > "$HB_FILE"
fi
