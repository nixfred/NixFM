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

# Line Nine is an append-only handoff. The old queue, priority requests and
# existing poll files stay put. Stage copies of the exact rehearsal masters.
if [[ "$SEASON" == 4 ]]; then
  cd "$ROOT_DIR"
  stage="${NIXFM_POLAR_MASTERS:?Supply the absolute rehearsal directory on the radio host}"
  [[ "$stage" =~ ^/opt/nixfm/[A-Za-z0-9_-]+/(stage|final)$ ]] || exit 2
  proof=tmp/season-proofs/season-4-polar-proof.html
  if ! test -s "$proof" || ! test -s "$proof.sha256"; then echo "Run the Season 4 proof first" >&2; exit 1; fi
  [[ "$(grep -Ec '^[a-f0-9]{64}  stage-(nd-final|pl-00(0[1-9]|10))\.(json|mp3)$' "$proof.sha256")" -eq 22 ]]
  grep -Eq '^[a-f0-9]{64}  line-nine\.mp3$' "$proof.sha256"
  [[ "$(grep -Evc '^[a-f0-9]{64}  (line-nine\.mp3|stage-(nd-final|pl-00(0[1-9]|10))\.(json|mp3|jpg))$' "$proof.sha256" || :)" == 0 ]]
  release=(
    data/nix-pole.json
    public/v2/line-nine-still.jpg
    public/v2/line-nine.html
    public/v2/line-nine.svg
    public/v2/new.html
    public/v2/og-nix-pole-1.jpg
    public/v2/sky.html
    public/v4/layout.html
    scripts/nixfm-render-archive-mp4s.ts
    scripts/season-cutover.sh
    scripts/season-preflight.ts
    src/clip-engine.ts
    src/nix-pole-premiere.ts
    src/nix-pole.test.ts
    src/nix-pole.ts
    src/polar-audio.ts
    src/polar-log.ts
    src/producer.ts
    src/season-engine.ts
    src/segment-art.ts
    src/server.ts
    src/station-id.ts
  )
  remote() { ssh "${SSH_OPTS[@]}" -o ConnectTimeout=4 "$VM_HOST" "$@"; }
  deploy=/opt/nixfm/app
  root=/var/lib/nixfm
  stamp="$(git rev-parse --short=12 HEAD)"
  first="$(git log -1 --format=%H --diff-filter=A -- src/polar-log.ts)"
  base="$(git rev-parse --verify "$first^")"
  backup=/opt/nixfm/rollback-polar-$stamp
  echo "Season 4 / source $stamp / $VM_HOST / $MODE"
  git diff --exit-code HEAD -- "${release[@]}" >/dev/null
  git ls-files --error-unmatch "${release[@]}" >/dev/null
  remote "cd '$stage' && sha256sum --quiet -c -" <"$proof.sha256"
  starts() {
    remote 'curl -fsS --max-time 3 http://127.0.0.1:8000/status-json.xsl' |
      jq -ce '[.icestats.source | .. | objects | select(.stream_start) | [.listenurl,.stream_start]]|sort|select(length>=2)'
  }
  if [[ "$MODE" == --dry-run || "$MODE" == --prepare ]]; then
    remote "set -eu; test -d '$deploy'; test ! -e '$backup'; test ! -e '$root/polar-opening'
      test ! -e '$root/nix-pole.sqlite'; grep -qx 'NIXFM_ACTIVE_SEASON=3' /etc/nixfm/env
      systemctl is-active --quiet nixfm-web; systemctl is-active --quiet nixfm-producer"
    # Refuse unreviewed drift, including a new source file on the target.
    for f in "${release[@]}"; do
      if git cat-file -e "$base:$f" 2>/dev/null; then
        printf '%s  %s\n' "$(git show "$base:$f"|sha256sum|cut -d' ' -f1)" "$f"
      else
        printf '%s  %s\n' new "$f"
      fi
    done | remote "cd '$deploy' && while read -r expected f; do
      if test \"\$expected\" = new; then test ! -e \"\$f\" || exit 1
      else echo \"\$expected  \$f\"|sha256sum --quiet -c - || exit 1; fi; done"
    before="$(starts)"
    echo "Verified source baseline, masters and streams. Rollback directory $backup"
    [[ "$MODE" == --prepare ]] || exit 0
    remote "set -eu; umask 077; mkdir '$backup'; cd '$deploy'
      sudo cp -p /etc/nixfm/env '$backup/env'
      for f in ${release[*]}; do if test -f \"\$f\"; then cp --parents -p \"\$f\" '$backup/'; fi; done
      cd '$root'; cp -p bookmarks.json season-poll*.json nix-deep-state.json '$backup/'
      mkdir polar-opening; printf '%s\n' '$before' > '$backup/starts'"
    remote "cat >'$backup/masters.sha256'" <"$proof.sha256"
    remote "set -eu; cd '$root/polar-opening'
      while read -r sha f; do cp -p '$stage'/\"\$f\" .; done <'$backup/masters.sha256'
      sha256sum --quiet -c '$backup/masters.sha256'"
    rsync -rctiR -e "ssh ${SSH_OPTS[*]}" "${release[@]}" "$VM_HOST:$deploy/"
    sha256sum "${release[@]}" | remote "cd '$deploy' && sha256sum --quiet -c -"
    echo 'Staged. Production is still on Season 3.'
    exit 0
  fi
  if [[ "$MODE" != --go ]]; then echo "Use --dry-run, --prepare, then --go" >&2; exit 2; fi
  sha256sum "${release[@]}" | remote "cd '$deploy' && sha256sum --quiet -c -"
  remote "set -eu; cd '$root/polar-opening'; test -s '$backup/env'; test ! -e ready
    sha256sum --quiet -c '$backup/masters.sha256'
    grep -qx 'NIXFM_ACTIVE_SEASON=3' /etc/nixfm/env
    test -z \"\$(find ../priority -maxdepth 1 -name '*.mp3' -print -quit)\"
    jq -e '(.startedAtMs/1000+.segment.durationSec-now)>40' ../now-airing.json >/dev/null"
  before="$(remote "cat '$backup/starts'")"
  [[ "$before" == "$(starts)" ]]
  remote "set -eu; touch '$root/polar-opening/ready'; sudo sed -i 's/^NIXFM_ACTIVE_SEASON=3$/NIXFM_ACTIVE_SEASON=4/' /etc/nixfm/env"
  remote 'sudo systemctl restart nixfm-web'
  remote 'curl -fsS --retry 3 --retry-connrefused --retry-delay 1 --max-time 2 http://127.0.0.1:7700/api/season-status' | jq -e '.season==4'
  remote 'sudo systemctl restart nixfm-producer'
  [[ "$before" == "$(starts)" ]]
  echo "ZERO_DROP_VERIFIED=OK. Confirm ND-FINAL then PL-0001 in the on-air log."
  exit 0
fi

if [[ "$SEASON" != "2" && "$SEASON" != "3" ]]; then
  echo "Usage: $0 <2|3|4> [--dry-run|--prepare (4 only)|--go]" >&2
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

echo "==> Updating NIXFM_ACTIVE_SEASON=${SEASON} in ${VM_HOST}:/etc/nixfm/env"
# The validated numeric season is supplied by the local operator.
# shellcheck disable=SC2029
ssh "${SSH_OPTS[@]}" "${VM_HOST}" "
  if grep -q '^NIXFM_ACTIVE_SEASON=' /etc/nixfm/env; then
    sudo sed -i 's/^NIXFM_ACTIVE_SEASON=.*/NIXFM_ACTIVE_SEASON=${SEASON}/' /etc/nixfm/env
  else
    echo 'NIXFM_ACTIVE_SEASON=${SEASON}' | sudo tee -a /etc/nixfm/env >/dev/null
  fi
  grep '^NIXFM_ACTIVE_SEASON=' /etc/nixfm/env
"

echo "==> Syncing code, data, public, scripts and archiving prior-season unplayed queue"
rsync -az --checksum --exclude '__pycache__' "${ROOT_DIR}/src/" "${VM_HOST}:/opt/nixfm/app/src/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/public/" "${VM_HOST}:/opt/nixfm/app/public/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/data/" "${VM_HOST}:/opt/nixfm/app/data/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum "${ROOT_DIR}/scripts/" "${VM_HOST}:/opt/nixfm/app/scripts/" -e "ssh ${SSH_OPTS[*]}"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  mkdir -p /var/lib/nixfm/queue-archive
  mv /var/lib/nixfm/queue/* /var/lib/nixfm/queue-archive/ 2>/dev/null || true
  if systemctl list-unit-files nixfm-rgms.service | grep -q nixfm-rgms; then sudo systemctl restart nixfm-rgms; fi
  sudo systemctl restart nixfm-web nixfm-producer
'
echo "==> nixfm-producer restarted cleanly on Season ${SEASON}; strict 1..10 premiere lock will build Ep #1..#10 sequentially!"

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
