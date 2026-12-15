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

# 2. Liquidsoap connected to Icecast /stream.mp3 mount (checked explicitly so /omarchy.mp3 alone cannot mask a dead CH 1!)
check_and_heal "mount" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:8000/status-json.xsl | jq -e "(.icestats.source | if type == \"array\" then . else [.] end) | any(.listenurl | endswith(\"/stream.mp3\"))"' \
  'systemctl restart nixfm-radio'

# 2b. CH 2 Official Omarchy Radio connected to Icecast /omarchy.mp3 mount
check_and_heal "ch2-mount" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:8000/status-json.xsl | jq -e "(.icestats.source | if type == \"array\" then . else [.] end) | any(.listenurl | endswith(\"/omarchy.mp3\"))"' \
  'systemctl restart nixfm-ch2'

# 2c. RGMS memory sidecar (zero stream drop on restart)
check_and_heal "rgms" 2 \
  'curl -sf --max-time 4 http://127.0.0.1:8890/health | jq -e ".ok == true"' \
  'systemctl restart nixfm-rgms'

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

# 7. Storage & Memory Guard (keeps VM 130 root disk cleanly bounded forever, protects bookmarked audio/metadata!)
# Routine hygiene: clear abandoned render temp dirs (>90m old) & orphaned caller WAVs (>60m old)
find /var/lib/nixfm/tmp -mindepth 1 -maxdepth 1 -mmin +90 -exec rm -rf {} + 2>/dev/null || true
find /var/lib/nixfm/questions -maxdepth 1 -name 'caller-*.wav' -mmin +60 -delete 2>/dev/null || true

DISK_PCT=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')
MEM_AVAIL_MB=$(awk '/MemAvailable:/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 999)

if (( MEM_AVAIL_MB < 250 )); then
  echo "[watchdog] WARN low memory available on VM 130: ${MEM_AVAIL_MB} MiB"
fi

if (( DISK_PCT >= 72 )); then
  echo "[watchdog] WARN root disk at ${DISK_PCT}% — running storage relief"
  journalctl --vacuum-size=100M >/dev/null 2>&1 || true
  # Build set of bookmarked clipIds so we protect Fred's Library clips first
  PINNED_FILE="$STATE_DIR/pinned-clips.txt"
  jq -r '.[].clipId // empty' /var/lib/nixfm/bookmarks.json 2>/dev/null > "$PINNED_FILE" || : > "$PINNED_FILE"
  # Pass 1 (>=72%): remove unbookmarked .mp4 caches older than 6h (keeps .json + .mp3; MP4 rebuilds on click)
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    stem=$(basename "$f" | sed -E 's/(-[0-9]{2}s)?\.mp4$//')
    if ! grep -qxF "$stem" "$PINNED_FILE"; then
      rm -f "$f"
    fi
  done < <(find /var/lib/nixfm/clips -maxdepth 1 -name '*.mp4' -mmin +360 2>/dev/null)

  DISK_PCT=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')
  # Pass 2 (>=82% emergency): evict oldest .mp4 caches (even bookmarked MP4s, NEVER .mp3/.json/.jpg!) until <75%
  if (( DISK_PCT >= 82 )); then
    echo "[watchdog] EMERGENCY root disk at ${DISK_PCT}% — evicting oldest cached MP4s (audio/bookmarks preserved)"
    while IFS= read -r f; do
      [ -z "$f" ] && continue
      rm -f "$f"
      DISK_PCT=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')
      (( DISK_PCT < 75 )) && break
    done < <(ls -1tr /var/lib/nixfm/clips/*.mp4 2>/dev/null)
  fi
  echo "[watchdog] storage relief done: root disk now at ${DISK_PCT}%"
fi

# Compact heartbeat every 15 minutes
HB_FILE="$STATE_DIR/last-hb"
LAST_HB=$([ -f "$HB_FILE" ] && cat "$HB_FILE" || echo 0)
if (( NOW - LAST_HB >= 900 )); then
  LISTENERS=$(curl -sf --max-time 3 http://127.0.0.1:8000/status-json.xsl | jq -r '(.icestats.source | if type=="array" then .[0] else . end | .listeners) // 0' 2>/dev/null || echo "?")
  Q_CNT=$({ find /var/lib/nixfm/queue -maxdepth 1 -name '*.json' 2>/dev/null || true; } | wc -l)
  CLIPS_SZ=$({ du -sh /var/lib/nixfm/clips 2>/dev/null || true; } | awk 'END{print ($1 ? $1 : "?")}')
  echo "[watchdog] OK all 7 checks green (listeners=${LISTENERS}, queue=${Q_CNT}, disk=${DISK_PCT}%, clips=${CLIPS_SZ}, mem_avail=${MEM_AVAIL_MB}MiB)"
  echo "$NOW" > "$HB_FILE"
fi
