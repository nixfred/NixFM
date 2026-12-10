#!/usr/bin/env bash
# NIX/FM 2.0 Zero-Extra-CPU X Live Stream Relay
# Copies the already-encoded H.264 + AAC stream from loopback UDP :19351 straight to X Live Studio
# using `-c copy -bsf:a aac_adtstoasc -f flv` (ZERO video/audio re-encoding, <0.3% CPU).
# 100% fault-isolated from YouTube Live, with built-in X quick-drop circuit breaker!
set -euo pipefail

ENV_FILE="${X_LIVE_ENV_FILE:-/etc/nixfm-youtube/x-live.env}"
STATE_DIR="/var/lib/nixfm-multistream"
STATE_FILE="${STATE_DIR}/x-live-state.json"
mkdir -p "$STATE_DIR"

if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

X_LIVE_ENABLED="${X_LIVE_ENABLED:-0}"
X_RTMP_URL="${X_RTMP_URL:-rtmp://va.pscp.tv:80/x}"
X_STREAM_KEY="${X_STREAM_KEY:-}"
X_LOCAL_UDP_PORT="${X_LOCAL_UDP_PORT:-19351}"

write_state() {
  local phase="$1"
  local drops="$2"
  local note="$3"
  local now_iso
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  cat > "${STATE_FILE}.tmp" <<EOF
{
  "phase": "${phase}",
  "enabled": ${X_LIVE_ENABLED},
  "rtmpHost": "${X_RTMP_URL}",
  "quickDrops": ${drops},
  "note": "${note}",
  "updatedAt": "${now_iso}"
}
EOF
  mv -f "${STATE_FILE}.tmp" "$STATE_FILE"
}

if [[ "$X_LIVE_ENABLED" != "1" || -z "$X_STREAM_KEY" ]]; then
  write_state "parked" 0 "X Live not configured yet. Run: nixfm-xlive setup"
  echo "[nixfm-x-live] Parked (X_LIVE_ENABLED=${X_LIVE_ENABLED}). Run 'nixfm-xlive setup' when ready."
  exit 0
fi

# Wait briefly for the primary single-encode relay (nixfm-youtube.service) to be up
for _ in $(seq 1 15); do
  if systemctl is-active --quiet nixfm-youtube.service; then
    break
  fi
  sleep 1
done

QUICK_DROPS=0
echo "[nixfm-x-live] Zero-copy relay armed -> ${X_RTMP_URL%/}/*** (reading udp://127.0.0.1:${X_LOCAL_UDP_PORT})"

while true; do
  START_EPOCH="$(date +%s)"
  write_state "streaming" "$QUICK_DROPS" "Zero-copy RTMP push active"

  set +e
  ffmpeg -hide_banner -loglevel error -nostats \
    -fflags +genpts+discardcorrupt -analyzeduration 4000000 -probesize 2000000 \
    -i "udp://127.0.0.1:${X_LOCAL_UDP_PORT}?fifo_size=5000000&overrun_nonfatal=1&timeout=10000000" \
    -map 0:v:0 -map 0:a:0 \
    -c copy -bsf:a aac_adtstoasc -flvflags no_duration_filesize \
    -rw_timeout 15000000 -f flv "${X_RTMP_URL%/}/${X_STREAM_KEY}"
  RC=$?
  set -e

  END_EPOCH="$(date +%s)"
  DURATION=$((END_EPOCH - START_EPOCH))

  if [[ "$DURATION" -lt 15 ]]; then
    QUICK_DROPS=$((QUICK_DROPS + 1))
    echo "[nixfm-x-live] Dropped after ${DURATION}s (rc=${RC}, quick_drops=${QUICK_DROPS})"
    if [[ "$QUICK_DROPS" -ge 3 ]]; then
      MSG="3 quick drops (<15s) in a row — X ingest rejects dead/wrong keys silently (~3s), or another encoder (e.g. MOBS on gus) is using this same source key. Backing off 60s."
      echo "[nixfm-x-live] WARN: ${MSG}"
      write_state "backoff" "$QUICK_DROPS" "$MSG"
      sleep 60
      QUICK_DROPS=0
    else
      write_state "reconnecting" "$QUICK_DROPS" "Short drop (${DURATION}s); retrying in 5s"
      sleep 5
    fi
  else
    QUICK_DROPS=0
    echo "[nixfm-x-live] Stream ended after ${DURATION}s (rc=${RC}); reconnecting in 3s..."
    write_state "reconnecting" 0 "Transient drop after ${DURATION}s; reconnecting in 3s"
    sleep 3
  fi
done
