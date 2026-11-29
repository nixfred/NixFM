#!/usr/bin/env bash
# External NIX/FM Watchdog running on larry (every 2 minutes via user systemd timer).
# Verifies public https://radio.nixfred.com/api/health AND real audio bytes on /stream.mp3.
# On 3 consecutive failures (~6 min): invokes VM 130's local watchdog over SSH, or starts VM 130
# on hex if stopped. Never hard-resets a running VM; emails Fred via larry-report if still down.
set -euo pipefail

STATE_DIR="${XDG_RUNTIME_DIR:-/tmp}/nixfm-ext-watchdog"
mkdir -p "$STATE_DIR"
NOW=$(date +%s)
FAIL_FILE="$STATE_DIR/fails"
ALERT_FILE="$STATE_DIR/last-alert"
HB_FILE="$STATE_DIR/last-hb"

probe_public() {
  # 1. Public API health
  curl -4 -sf --max-time 8 https://radio.nixfred.com/api/health | jq -e '.status == "on-air"' >/dev/null 2>&1 || return 1
  # 2. Public live MP3 audio bytes (>= 16 KB in 3 seconds = real 192k stream flowing)
  local bytes
  bytes=$((curl -4 -s --max-time 3 https://radio.nixfred.com/stream.mp3 2>/dev/null || true) | wc -c)
  bytes="${bytes//[^0-9]/}"
  bytes="${bytes:-0}"
  (( bytes >= 16384 )) || return 1
  return 0
}

if probe_public; then
  prev=$([ -f "$FAIL_FILE" ] && cat "$FAIL_FILE" || echo 0)
  if (( prev > 0 )); then
    echo "[ext-watchdog] RECOVERED radio.nixfred.com (after $prev failed checks)"
    echo 0 > "$FAIL_FILE"
  fi
  last_hb=$([ -f "$HB_FILE" ] && cat "$HB_FILE" || echo 0)
  if (( NOW - last_hb >= 1800 )); then
    echo "[ext-watchdog] OK public health + live MP3 audio verified on radio.nixfred.com"
    echo "$NOW" > "$HB_FILE"
  fi
  exit 0
fi

fails=$(( $([ -f "$FAIL_FILE" ] && cat "$FAIL_FILE" || echo 0) + 1 ))
echo "$fails" > "$FAIL_FILE"
echo "[ext-watchdog] FAIL radio.nixfred.com ($fails/3)"

if (( fails < 3 )); then
  exit 0
fi

# Escalate at 3 consecutive failures (~6 min) with 30-min alert/action cooldown
last_alert=$([ -f "$ALERT_FILE" ] && cat "$ALERT_FILE" || echo 0)
if (( NOW - last_alert < 1800 )); then
  echo "[ext-watchdog] still down, inside 30-min escalation cooldown"
  exit 0
fi
echo "$NOW" > "$ALERT_FILE"

ACTION_NOTE=""
if ssh -o ConnectTimeout=5 -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null pi@10.0.0.46 'sudo systemctl start nixfm-watchdog.service' 2>/dev/null; then
  ACTION_NOTE="Triggered nixfm-watchdog.service on VM 130 (10.0.0.46)."
  sleep 10
  if probe_public; then
    echo "[ext-watchdog] SELF-HEALED via VM 130 watchdog!"
    echo 0 > "$FAIL_FILE"
    exit 0
  fi
else
  VM_STATE=$(ssh -o ConnectTimeout=5 -o BatchMode=yes hex 'qm status 130 2>/dev/null' || echo "unknown")
  if echo "$VM_STATE" | grep -q "stopped"; then
    ssh -o ConnectTimeout=5 -o BatchMode=yes hex 'qm start 130' && ACTION_NOTE="VM 130 was stopped on hex; started it via qm start 130."
  else
    ACTION_NOTE="VM 130 unreachable over SSH (Proxmox status: ${VM_STATE}). Manual check needed (not hard-resetting automatically)."
  fi
fi

echo "[ext-watchdog] ALERT: radio.nixfred.com down after heal attempt. $ACTION_NOTE"
if [ -x /home/pi/.local/share/larry-mind/app/bin/larry-report ] || [ -f /home/pi/.local/share/larry-mind/app/bin/larry-report ]; then
  TMP_HTML=$(mktemp --suffix=.html)
  cat > "$TMP_HTML" <<EOF
<p><strong>NIX/FM External Watchdog Alert</strong> ($(date))</p>
<p><code>https://radio.nixfred.com</code> failed 3 consecutive public health/audio checks (~6 minutes).</p>
<p><strong>Action taken:</strong> ${ACTION_NOTE}</p>
<p>Check VM 130: <code>ssh pi@10.0.0.46 'systemctl status icecast2 nixfm-radio nixfm-web nixfm-tunnel'</code></p>
EOF
  bun /home/pi/.local/share/larry-mind/app/bin/larry-report --subject "NIX/FM Watchdog Alert: radio.nixfred.com down" --body "$TMP_HTML" || true
  rm -f "$TMP_HTML"
fi
