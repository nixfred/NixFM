#!/usr/bin/env bash
# NIX/FM Zero-Drop Season Cutover ("GO!" command)
# Flips nixfm (VM 130) cleanly to the target season (e.g. Season 3 NIX-DEEP 1)
# WITHOUT touching Icecast2, Liquidsoap (nixfm-radio), or CH 2, then renders and
# queues the 10-episode Premiere Pack sequentially in PRIORITY/QUEUE and verifies
# ZERO_DROP_VERIFIED=OK + live /api/season-status.
#
# Usage:
#   ./scripts/season-cutover.sh 3 --dry-run
#   ./scripts/season-cutover.sh 3 --go
set -euo pipefail

SEASON="${1:-3}"
MODE="${2:---dry-run}"
VM_HOST="${VM_HOST:-pi@10.0.0.46}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new)

if [[ "$SEASON" != "2" && "$SEASON" != "3" ]]; then
  echo "Usage: $0 <2|3> [--dry-run|--go]" >&2
  exit 1
fi

echo "==> NIX/FM Zero-Drop Cutover Plan (Target Season: ${SEASON}, Mode: ${MODE})"
if [[ "$MODE" != "--go" ]]; then
  echo "DRY RUN ONLY (pass --go after Fred approves the Proof Pack):"
  echo "  1. Snapshot Icecast stream_start on VM 130 / Edge"
  echo "  2. Run ./scripts/deploy.sh (zero-drop sync + restart producer & web)"
  echo "  3. Set NIXFM_ACTIVE_SEASON=${SEASON} in /etc/nixfm/env on ${VM_HOST}"
  echo "  4. Archive leftover prior-season queue files cleanly to /var/lib/nixfm/queue-archive/"
  echo "  5. Restart nixfm-web & nixfm-producer (Icecast & Liquidsoap UNTOUCHED)"
  echo "  6. Run producer --launch-season-premiere --from=1 --to=10 (Ep 1 -> PRIORITY, Ep 2..10 -> QUEUE)"
  echo "  7. Verify /api/season-status reports season=${SEASON} and ZERO_DROP_VERIFIED=OK"
  exit 0
fi

BEFORE_START="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  curl -fsS --max-time 4 http://10.0.0.47:8000/status-json.xsl |
    jq -r "(.icestats.source | if type==\"array\" then (map(select(.listenurl | endswith(\"/stream.mp3\")))[0] // .[0]) else . end).stream_start // \"none\""
')"
echo "==> Icecast stream_start BEFORE: ${BEFORE_START}"

echo "==> Pausing ONLY nixfm-producer during Ep #1 priority render (Icecast2 & Liquidsoap untouched)"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'sudo systemctl stop nixfm-producer'

echo "==> Updating NIXFM_ACTIVE_SEASON=${SEASON} in ${VM_HOST}:/etc/nixfm/env"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" "
  if grep -q '^NIXFM_ACTIVE_SEASON=' /etc/nixfm/env; then
    sudo sed -i 's/^NIXFM_ACTIVE_SEASON=.*/NIXFM_ACTIVE_SEASON=${SEASON}/' /etc/nixfm/env
  else
    echo 'NIXFM_ACTIVE_SEASON=${SEASON}' | sudo tee -a /etc/nixfm/env >/dev/null
  fi
  grep '^NIXFM_ACTIVE_SEASON=' /etc/nixfm/env
"

echo "==> Syncing code, data, public, scripts and restarting ONLY nixfm-web & nixfm-rgms"
rsync -az --checksum --exclude '__pycache__' "${ROOT_DIR}/src/" "${VM_HOST}:/opt/nixfm/app/src/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/public/" "${VM_HOST}:/opt/nixfm/app/public/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/data/" "${VM_HOST}:/opt/nixfm/app/data/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/scripts/" "${VM_HOST}:/opt/nixfm/app/scripts/" -e "ssh ${SSH_OPTS[*]}"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  if systemctl list-unit-files nixfm-rgms.service | grep -q nixfm-rgms; then sudo systemctl restart nixfm-rgms; fi
  sudo systemctl restart nixfm-web
  mkdir -p /var/lib/nixfm/queue-archive
  mv /var/lib/nixfm/queue/* /var/lib/nixfm/queue-archive/ 2>/dev/null || true
'

echo "==> Rendering Season ${SEASON} Premiere Opener (#1 -> PRIORITY) cleanly, then resuming nixfm-producer for #2..#10"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  set -euo pipefail
  set -a && source /etc/nixfm/env && set +a
  cd /opt/nixfm/app
  /home/pi/.bun/bin/bun run src/producer.ts --launch-season-premiere --from=1 --to=1
  sudo systemctl start nixfm-producer
'

sleep 2
AFTER_START="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  curl -fsS --max-time 4 http://10.0.0.47:8000/status-json.xsl |
    jq -r "(.icestats.source | if type==\"array\" then (map(select(.listenurl | endswith(\"/stream.mp3\")))[0] // .[0]) else . end).stream_start // \"none\""
')"
echo "==> Icecast stream_start AFTER: ${AFTER_START}"
[[ "${BEFORE_START}" == "${AFTER_START}" ]] || { echo "ERROR: ZERO-DROP VIOLATION!" >&2; exit 1; }
echo "ZERO_DROP_VERIFIED=OK"

echo "==> Verifying live /api/season-status:"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'curl -fsS http://127.0.0.1:7700/api/season-status | jq "{ok, season, name: .status.stationName, blueprint: .meta.blueprintPath, pollTarget: .meta.pollTargetSeason}"'
