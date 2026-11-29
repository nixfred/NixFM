#!/usr/bin/env bash
# Zero-drop deploy from workstation/larry to VM 130 (nixfm, 10.0.0.46).
# By default restarts ONLY nixfm-producer and nixfm-web so Icecast2 & Liquidsoap
# never drop active listeners. Pass --with-radio ONLY when radio.liq changed.
set -euo pipefail

VM_HOST="${VM_HOST:-pi@10.0.0.46}"
APP_DIR="/opt/nixfm/app"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WITH_RADIO=0
[[ "${1:-}" == "--with-radio" ]] && WITH_RADIO=1

echo "==> Type-checking TypeScript sources locally"
bun build --no-bundle "${ROOT_DIR}/src/server.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/producer.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/news.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/sources.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
bun build --no-bundle "${ROOT_DIR}/src/rag.ts" --outdir /tmp/nixfm-deploy-check >/dev/null
rm -rf /tmp/nixfm-deploy-check

SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)

BEFORE_START="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" \
  'curl -s http://127.0.0.1:8000/status-json.xsl | jq -r ".icestats.source.stream_start // \"none\""')"
echo "==> Icecast stream_start BEFORE: ${BEFORE_START}"

echo "==> Syncing src/, public/, scripts/, radio.liq -> ${VM_HOST}:${APP_DIR}/"
rsync -az --checksum --exclude '__pycache__' \
  "${ROOT_DIR}/src/" "${VM_HOST}:${APP_DIR}/src/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum \
  "${ROOT_DIR}/public/" "${VM_HOST}:${APP_DIR}/public/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum \
  "${ROOT_DIR}/scripts/" "${VM_HOST}:${APP_DIR}/scripts/" -e "ssh ${SSH_OPTS[*]}"
rsync -az --checksum \
  "${ROOT_DIR}/radio.liq" "${VM_HOST}:${APP_DIR}/radio.liq" -e "ssh ${SSH_OPTS[*]}"

if [[ "${WITH_RADIO}" -eq 1 ]]; then
  echo "==> Checking radio.liq syntax and restarting nixfm-producer, nixfm-web, nixfm-radio"
  ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
    set -a && source /etc/nixfm/env && set +a
    liquidsoap --check /opt/nixfm/app/radio.liq
    sudo systemctl restart nixfm-producer nixfm-web nixfm-radio
  '
else
  echo "==> Zero-drop restart: nixfm-producer + nixfm-web (Icecast2 & Liquidsoap untouched)"
  ssh "${SSH_OPTS[@]}" "${VM_HOST}" 'sudo systemctl restart nixfm-producer nixfm-web'
fi

sleep 2
ssh "${SSH_OPTS[@]}" "${VM_HOST}" '
  echo "==> Services (VM 130; tunnel runs on CT 140 at 10.0.0.203):"
  systemctl is-active icecast2 nixfm-tts nixfm-web nixfm-radio nixfm-producer
  echo "==> Icecast stream_start AFTER:"
  curl -s http://127.0.0.1:8000/status-json.xsl | jq -r "\"stream_start=\" + (.icestats.source.stream_start // \"none\") + \" listeners=\" + ((.icestats.source.listeners // 0)|tostring)"
  echo "==> Triggering RAG refresh:"
  curl -s -X POST http://127.0.0.1:7700/internal/rag/refresh
  echo ""
'
