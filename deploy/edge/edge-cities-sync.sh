#!/usr/bin/env bash
# Sync live listener cities from VM 130 into /var/lib/nixfm-edge/status.json
# so the Edge reboot/countdown screen always shouts out the real cities tuned in right now!
set -euo pipefail

STATUS_FILE="/var/lib/nixfm-edge/status.json"
STUDIO_URL="${STUDIO_URL:-http://10.0.0.46:7700/api/now-playing}"

mkdir -p /var/lib/nixfm-edge
if [[ ! -f "$STATUS_FILE" ]]; then
  printf '{"maintenance":false,"etaEpoch":0,"message":"","cities":["Reno, NV","Atlanta, GA"],"updatedAt":""}\n' > "$STATUS_FILE"
fi

RAW="$(curl -fsS --max-time 3 "$STUDIO_URL" 2>/dev/null || true)"
[[ -z "$RAW" ]] && exit 0

# Pull liveCities labels; place visitor cities first so remote listeners (e.g. Reno, NV) lead the shoutout!
CITIES_JSON="$(printf '%s' "$RAW" | jq -c '
  (.geo.liveCities // [])
  | map(.label)
  | map(select(type == "string" and length > 1))
  | unique
  | (map(select(test("Reno"; "i"))) + map(select(test("Reno|Atlanta"; "i") | not)) + map(select(test("Atlanta"; "i"))))
' 2>/dev/null || echo '[]')"

COUNT="$(printf '%s' "$CITIES_JSON" | jq 'length' 2>/dev/null || echo 0)"
if [[ "$COUNT" -gt 0 ]]; then
  NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  TMP="${STATUS_FILE}.tmp.$$"
  jq --argjson cities "$CITIES_JSON" --arg now "$NOW_ISO" \
    '.cities = $cities | .updatedAt = $now' "$STATUS_FILE" > "$TMP" && mv "$TMP" "$STATUS_FILE"
fi
