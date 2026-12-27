#!/usr/bin/env bash
# Hourly sync of NIX/FM text-only transcripts from VM 130 -> ZFS NAS (/home/pi/nas/NixFm/transcripts).
# - Additive only on NAS (NEVER uses --delete): NAS keeps every day forever.
# - Trims VM 130 transcripts strictly older than 30 days ONLY after verifying the NAS copy exists and is non-empty.
set -euo pipefail

VM_HOST="${VM_HOST:-pi@10.0.0.46}"
SRC_DIR="/var/lib/nixfm/transcripts/"
NAS_ROOT="${NAS_ROOT:-/home/pi/nas}"
ARCHIVE="${DST_ROOT:-${NAS_ROOT}/NixFm}"
DST_DIR="${ARCHIVE}/transcripts"
KEEP_DAYS_VM="${KEEP_DAYS_VM:-30}"
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8)

if [[ "${NIXFM_LOCAL_STATE:-0}" == 1 ]]; then
  # Do not write to a local stub or prune anything during a storage outage.
  if ! mountpoint -q "${ARCHIVE}" || ! findmnt -rn -M "${ARCHIVE}" -t nfs,nfs4 >/dev/null; then
    echo "Station archive mount unavailable" >&2
    exit 1
  fi
  mkdir -p "${DST_DIR}"
  rsync -a --checksum --include='*.jsonl' --exclude='*' "${SRC_DIR}" "${DST_DIR}/"
  while IFS= read -r -d '' src; do
    target="${DST_DIR}/${src##*/}"
    if [[ -s "$target" && ! -L "$target" ]] && cmp -s -- "$src" "$target"; then
      rm -f -- "$src"
    fi
  done < <(find "${SRC_DIR}" -maxdepth 1 -type f -name '*.jsonl' -mtime +"${KEEP_DAYS_VM}" -print0)
  echo "[nixfm-sync-transcripts] verified station sync to ${DST_DIR}"
  exit 0
fi

# Safety guard: ensure NAS is actually mounted (not an empty local stub directory)
if ! mountpoint -q "${NAS_ROOT}" 2>/dev/null && [[ ! -d "${NAS_ROOT}/NixFm" ]] && [[ ! -d "${NAS_ROOT}/Projects" ]]; then
  echo "[nixfm-sync-transcripts] ERROR: NAS ${NAS_ROOT} not mounted/available" >&2
  exit 1
fi

mkdir -p "${DST_DIR}"

rsync -az --checksum --include='*.jsonl' --exclude='*' \
  -e "ssh ${SSH_OPTS[*]}" \
  "${VM_HOST}:${SRC_DIR}" "${DST_DIR}/"

# Safely prune VM 130 files strictly older than KEEP_DAYS_VM days ONLY if verified on NAS
OLD_FILES="$(ssh "${SSH_OPTS[@]}" "${VM_HOST}" \
  "find /var/lib/nixfm/transcripts -maxdepth 1 -type f -name '*.jsonl' -mtime +${KEEP_DAYS_VM} -printf '%f\n' 2>/dev/null || true")"

if [[ -n "${OLD_FILES}" ]]; then
  while IFS= read -r fname; do
    [[ -z "${fname}" ]] && continue
    if [[ -s "${DST_DIR}/${fname}" ]]; then
      ssh "${SSH_OPTS[@]}" "${VM_HOST}" "rm -f '/var/lib/nixfm/transcripts/${fname}'"
      echo "[nixfm-sync-transcripts] pruned >${KEEP_DAYS_VM}d VM copy after NAS verify: ${fname}"
    fi
  done <<< "${OLD_FILES}"
fi

COUNT="$(find "${DST_DIR}" -maxdepth 1 -type f -name '*.jsonl' | wc -l)"
SIZE="$(du -sh "${DST_DIR}" | awk '{print $1}')"
echo "[nixfm-sync-transcripts] synced cleanly -> ${DST_DIR} (${COUNT} daily files, ${SIZE} total)"
