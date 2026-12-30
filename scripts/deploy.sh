#!/usr/bin/env bash
# Zero-drop deploy from workstation/larry to VM 130 (nixfm, 10.0.0.46).
# By default restarts ONLY nixfm-producer and nixfm-web so Icecast2 & Liquidsoap
# never drop active listeners. Pass --with-radio ONLY when radio.liq changed.
# For public/ and the listener web modules listed below, use --web-only.
# For static player changes, --public-only leaves all services running.
# For the Atlanta programming change, use --studio-only between renders.
# For studio rotation changes only, --producer-only leaves the web player up.
# For speech normalization and the DJ voice builders, use --speech-only.
set -euo pipefail

VM_HOST="${VM_HOST:-pi@10.0.0.46}"
APP_DIR="/opt/nixfm/app"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WITH_RADIO=0
[[ "${1:-}" == "--with-radio" ]] && WITH_RADIO=1
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new)

if [[ "${1:-}" == "--web-only" || "${1:-}" == "--public-only" || "${1:-}" == "--speech-only" || "${1:-}" == "--studio-only" || "${1:-}" == "--producer-only" ]]; then
  # Check syntax and transfer source only. Leave both broadcasters running.
  bun build --no-bundle "${ROOT_DIR}/src/server.ts" >/dev/null
  stream_starts() {
    ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'curl -fsS --max-time 4 http://127.0.0.1:8000/status-json.xsl' |
      jq -er '[.icestats.source | .. | objects | select(.stream_start) |
        [.listenurl, .stream_start]] | select(length > 0) | sort | @json'
  }
  before="$(stream_starts)"
  echo "==> Icecast before: ${before}"
  if [[ "$1" == "--studio-only" || "$1" == "--producer-only" ]]; then
    (
      cd "${ROOT_DIR}"
      studio=(src/{producer,sources,community-pulse,studio-format,studio-mix,station-id,roundtable,omarchy-bumpers,segment-art}.ts)
      if [[ "$1" == "--studio-only" ]]; then
        studio+=(src/{server,news,omarchy-news,hex-tts}.ts)
      fi
      for file in "${studio[@]}"; do bun build --no-bundle "$file" >/dev/null; done
      studio+=(deploy/config/studio.env.example)
      if [[ "$1" == "--studio-only" ]]; then
        studio+=(public/v2/new.html deploy/systemd/studio.conf)
      fi
      rsync -rcziR -e "ssh ${SSH_OPTS[*]}" "${studio[@]}" "${VM_HOST}:${APP_DIR}/"
    )
    # Keep local credentials in the original environment file. Do not replace
    # an operator's custom studio override during a programming change.
    ssh "${SSH_OPTS[@]}" "${VM_HOST}" "mode=$1;" 'set -eu
      cd /opt/nixfm/app
      install_config() {
        if sudo test -e "$2"; then
          if sudo cmp -s "$1" "$2"; then return; fi
          if [ "$2" = /etc/nixfm/studio.env ] &&
             sed "s/^FRED_CREW_EVERY_N_SEGMENTS=1$/FRED_CREW_EVERY_N_SEGMENTS=2/" "$1" | sudo cmp -s - "$2"; then
            sudo cp -pn "$2" "$2.before-daily-host"
            sudo install -m 0644 "$1" "$2"
          else
            echo "Custom studio config at $2" >&2; exit 1
          fi
        else
          sudo install -D -m 0644 "$1" "$2"
        fi
      }
      if [ "$mode" = --producer-only ]; then
        sudo cmp -s deploy/systemd/studio.conf /etc/systemd/system/nixfm-producer.service.d/30-studio.conf ||
          { echo "Install the studio format first" >&2; exit 1; }
      fi
      install_config deploy/config/studio.env.example /etc/nixfm/studio.env
      if [ "$mode" = --producer-only ]; then
        sudo systemctl restart nixfm-producer
        exit
      fi
      for unit in nixfm-producer nixfm-web; do
        install_config deploy/systemd/studio.conf "/etc/systemd/system/$unit.service.d/30-studio.conf"
      done
      sudo systemctl daemon-reload
      sudo systemctl restart nixfm-producer nixfm-web'
  elif [[ "$1" == "--speech-only" ]]; then
    # The producer imports the speech rules at startup. Only the web preview
    # and producer need to reload. Never run the paid media builders here.
    speech=(src/{pronunciation,hex-tts,fred-voice,nix-station-premiere,server}.ts scripts/build-omarchy-{ch2,bsides}.ts)
    (
      cd "${ROOT_DIR}"
      for file in "${speech[@]}"; do bun build --no-bundle "$file" >/dev/null; done
      rsync -rcziR -e "ssh ${SSH_OPTS[*]}" "${speech[@]}" "${VM_HOST}:${APP_DIR}/"
    )
    ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'sudo systemctl restart nixfm-producer nixfm-web'
  else
    rsync -rczi -e "ssh ${SSH_OPTS[*]}" "${ROOT_DIR}/public/" "${VM_HOST}:${APP_DIR}/public/"
  fi
  if [[ "$1" == "--web-only" ]]; then
    # The web service imports the Channel 2 share helpers. Its broadcaster stays running.
    rsync -rczi -e "ssh ${SSH_OPTS[*]}" "${ROOT_DIR}/src/"{server,station-links,omarchy-ch2,clip-engine,iptv}.ts "${VM_HOST}:${APP_DIR}/src/"
    ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'sudo systemctl restart nixfm-web'
  fi
  after="$(stream_starts)"
  echo "==> Icecast after: ${after}"
  [[ "${before}" == "${after}" ]] || { echo "Icecast mounts changed during web deploy" >&2; exit 1; }
  exit 0
fi

echo "==> Type-checking TypeScript sources locally"
bun build --no-bundle "${ROOT_DIR}/src/server.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/producer.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/news.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/sources.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/rag.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/rgms-server.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
rm -rf /tmp/nixfm-deploy-check

BEFORE_START="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  set -a && source /etc/nixfm/env 2>/dev/null || true && set +a
  IC_URL="${ICECAST_URL:-http://127.0.0.1:8000}"
  curl -s "${IC_URL}/status-json.xsl" | jq -r "(.icestats.source | if type==\"array\" then (map(select(.listenurl | endswith(\"/stream.mp3\")))[0] // .[0]) else . end).stream_start // \"none\""
')"
echo "==> Icecast stream_start BEFORE: ${BEFORE_START}"

echo "==> Syncing src/, public/, data/, scripts/, radio.liq -> ${VM_HOST}:${APP_DIR}/"
rsync -az --checksum --exclude '__pycache__' \
  "${ROOT_DIR}/src/" "${VM_HOST}:${APP_DIR}/src/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum \
  "${ROOT_DIR}/public/" "${VM_HOST}:${APP_DIR}/public/" -e "ssh ${SSH_OPTS[*]}"
if [[ -d "${ROOT_DIR}/data" ]]; then
  rsync -az --checksum \
    "${ROOT_DIR}/data/" "${VM_HOST}:${APP_DIR}/data/" -e "ssh ${SSH_OPTS[*]}"
fi
rsync -az --checksum \
  "${ROOT_DIR}/scripts/" "${VM_HOST}:${APP_DIR}/scripts/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum \
  "${ROOT_DIR}/radio.liq" "${VM_HOST}:${APP_DIR}/radio.liq" -e "ssh ${SSH_OPTS[*]}"
if [[ -d "${ROOT_DIR}/assets/bumper-covers" ]]; then
  rsync -az --checksum \
    "${ROOT_DIR}/assets/bumper-covers/" "${VM_HOST}:/var/lib/nixfm/art/" -e "ssh ${SSH_OPTS[*]}"
fi
if [[ -d "${ROOT_DIR}/public/art" ]]; then
  rsync -az --checksum \
    "${ROOT_DIR}/public/art/" "${VM_HOST}:/var/lib/nixfm/art/" -e "ssh ${SSH_OPTS[*]}"
fi

echo "==> Pushing scrubbed 72h commit subjects -> ${VM_HOST}:/var/lib/nixfm/recent-commits.json"
(cd "${ROOT_DIR}" && bun -e '
import { scrubActivityString } from "./src/larry-activity.ts";
const p = Bun.spawnSync(["git", "-C", process.argv[1]!, "log", "--since=72 hours ago", "--no-merges", "--format=%aI\t%s", "-n", "14"], { stdout: "pipe" });
const lines = p.exitCode === 0 ? new TextDecoder().decode(p.stdout).trim().split("\n").filter(Boolean) : [];
const commits = lines.map((l) => {
  const [at, ...rest] = l.split("\t");
  return { at, subject: scrubActivityString(rest.join(" "), 100) };
}).filter((c) => c.at && c.subject.length >= 6);
await Bun.write("/tmp/nixfm-recent-commits.json", JSON.stringify({ updatedAt: new Date().toISOString(), commits }, null, 2) + "\n");
' "${ROOT_DIR}")
scp "${SSH_OPTS[@]}" /tmp/nixfm-recent-commits.json "${VM_HOST}:/var/lib/nixfm/recent-commits.json.tmp" >/dev/null
ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'mv /var/lib/nixfm/recent-commits.json.tmp /var/lib/nixfm/recent-commits.json'
rm -f /tmp/nixfm-recent-commits.json

if [[ "${WITH_RADIO}" -eq 1 ]]; then
  echo "==> Checking radio.liq syntax and restarting nixfm-producer, nixfm-web, nixfm-radio"
  ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
    set -a && source /etc/nixfm/env && set +a
    liquidsoap --check /opt/nixfm/app/radio.liq
    sudo systemctl restart nixfm-producer nixfm-web nixfm-radio
  '
else
  echo "==> Zero-drop restart: nixfm-rgms + nixfm-producer + nixfm-web (Icecast2 & Liquidsoap untouched)"
  ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'if systemctl list-unit-files nixfm-rgms.service | grep -q nixfm-rgms; then sudo systemctl restart nixfm-rgms; fi && sudo systemctl restart nixfm-producer nixfm-web'
fi

sleep 2
AFTER_START="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  set -a && source /etc/nixfm/env 2>/dev/null || true && set +a
  IC_URL="${ICECAST_URL:-http://127.0.0.1:8000}"
  curl -s "${IC_URL}/status-json.xsl" | jq -r "(.icestats.source | if type==\"array\" then (map(select(.listenurl | endswith(\"/stream.mp3\")))[0] // .[0]) else . end).stream_start // \"none\""
')"
ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  echo "==> Services (VM 130; tunnel runs on CT 140 at 10.0.0.203):"
  systemctl is-active icecast2 nixfm-tts nixfm-web nixfm-radio nixfm-producer
  echo "==> Icecast stream_start AFTER:"
  set -a && source /etc/nixfm/env 2>/dev/null || true && set +a
  IC_URL="${ICECAST_URL:-http://127.0.0.1:8000}"
  curl -s "${IC_URL}/status-json.xsl" | jq -r "(.icestats.source | if type==\"array\" then (map(select(.listenurl | endswith(\"/stream.mp3\")))[0] // .[0]) else . end) | \"stream_start=\" + (.stream_start // \"none\") + \" listeners=\" + ((.listeners // 0)|tostring)"
  echo "==> Triggering RAG refresh:"
  curl -s -X POST http://127.0.0.1:7700/internal/rag/refresh
  echo ""
'
if [[ "${WITH_RADIO}" -eq 0 && "${BEFORE_START}" != "none" && -n "${BEFORE_START}" && "${BEFORE_START}" != "${AFTER_START}" ]]; then
  echo "ERROR: ZERO-DROP VIOLATION — Icecast stream_start changed during default deploy!" >&2
  echo "  BEFORE: ${BEFORE_START}" >&2
  echo "  AFTER:  ${AFTER_START}" >&2
  exit 1
fi
