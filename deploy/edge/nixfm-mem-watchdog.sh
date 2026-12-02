#!/usr/bin/env bash
# Lightweight 5-minute RAM & swap watchdog for VM 130 (nixfm Studio).
# Alerts via journald + /var/lib/nixfm/mem-watchdog.log if available RAM drops below 700 MB
# or swap exceeds 256 MB so we catch growth BEFORE OOM or latency spikes.
set -euo pipefail

LOG="/var/lib/nixfm/mem-watchdog.log"
read -r TOTAL USED FREE SHARED BUFF AVAIL < <(free -m | awk '/^Mem:/ {print $2,$3,$4,$5,$6,$7}')
read -r STOTAL SUSED SFREE < <(free -m | awk '/^Swap:/ {print $2,$3,$4}')
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if (( AVAIL < 700 || SUSED > 256 )); then
  TOP="$(ps -eo rss,comm --sort=-rss | awk 'NR>1 && NR<=4 {printf "%s=%dMB ", $2, $1/1024}')"
  MSG="[$NOW] WARN nixfm-mem-watchdog: mem=${USED}/${TOTAL}MB avail=${AVAIL}MB swap=${SUSED}/${STOTAL}MB top=(${TOP})"
  echo "$MSG" >> "$LOG"
  logger -t nixfm-mem-watchdog -p user.warning "$MSG"
else
  # Keep last status line fresh for quick inspection
  printf '[%s] OK mem=%s/%sMB avail=%sMB swap=%s/%sMB\n' "$NOW" "$USED" "$TOTAL" "$AVAIL" "$SUSED" "$STOTAL" > /var/lib/nixfm/mem-watchdog.status
fi
