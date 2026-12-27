#!/usr/bin/env bash
# NIX/FM Historical Media Archiver (station -> dedicated NAS archive)
#
# Saves ALL aired episodes (.mp3 + .json + .jpg art) and ALL generated clips (.mp4 + .mp3 + .json)
# permanently onto the NAS in date-partitioned folders (YYYY-MM-DD/), additive-only (NEVER --delete on NAS!).
#
# To save VM 130's 24 GB disk space, heavy clip .mp4 videos older than KEEP_MP4_HOURS_VM (default 24h)
# are reclaimed from VM 130 ONLY AFTER verifying exact byte size AND SHA-256 checksum match on NAS.
# Lightweight clip .json + .mp3 remain on VM 130 so /library, /clip/:id, /feed.xml stay instant and
# GET /clips/:id.mp4 transparently re-renders on demand if an older video URL is ever requested.

set -euo pipefail

VM_HOST="${VM_HOST:-pi@10.0.0.46}"
VM_STATE="${VM_STATE:-/var/lib/nixfm}"
NAS_ROOT="${NAS_ROOT:-/home/pi/nas}"
DST_ROOT="${DST_ROOT:-${NAS_ROOT}/NixFm}"
KEEP_MP4_HOURS_VM="${KEEP_MP4_HOURS_VM:-24}"
PRUNE_VM_MP4="${PRUNE_VM_MP4:-1}"
RENDER_ARCHIVE_MP4S="${RENDER_ARCHIVE_MP4S:-1}"
MAX_MP4_PER_RUN="${MAX_MP4_PER_RUN:-6}"
MIN_TANK_FREE_GB="${MIN_TANK_FREE_GB:-25}"
SYNC_GDRIVE="${SYNC_GDRIVE:-1}"
NAS_HOST="${NAS_HOST:-nas}"
NAS_LOCAL_NIXFM="${NAS_LOCAL_NIXFM:-/vol1/1000/NixFm}"
NAS_RCLONE_CONF="${NAS_RCLONE_CONF:-/data/nas-migration/rclone/rclone.conf}"
GDRIVE_DEST="${GDRIVE_DEST:-gdrive:NixFm}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --no-prune) PRUNE_VM_MP4=0 ;;
    --no-render-mp4) RENDER_ARCHIVE_MP4S=0 ;;
    --no-gdrive) SYNC_GDRIVE=0 ;;
  esac
done

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o LogLevel=ERROR -o ConnectTimeout=10)
SOURCE_PREFIX="${VM_HOST}:"
if [[ "${NIXFM_LOCAL_STATE:-0}" == 1 ]]; then
  SOURCE_PREFIX=""
  [[ "${VM_STATE}" =~ ^/[a-zA-Z0-9_./-]+$ && -d "${VM_STATE}/airing" ]] || { echo "Invalid station state" >&2; exit 1; }
  if ! mountpoint -q "${DST_ROOT}" || ! findmnt -rn -M "${DST_ROOT}" -t nfs,nfs4 >/dev/null; then
    echo "Station archive mount unavailable" >&2
    exit 1
  fi
fi

# Calls below are fixed operations with file lists on stdin. The station never
# SSHes to itself and needs no private key for reading its own media.
station_command() {
  if [[ -z "${SOURCE_PREFIX}" ]]; then
    bash -euo pipefail -c "$1"
  else
    ssh "${SSH_OPTS[@]}" "${VM_HOST}" "$1"
  fi
}

# Safety guard: ensure NAS is genuinely mounted (never write to an empty local stub!)
if [[ -n "$SOURCE_PREFIX" ]] && ! mountpoint -q "${NAS_ROOT}" 2>/dev/null && [[ ! -d "${NAS_ROOT}/NixFm" ]] && [[ ! -d "${NAS_ROOT}/Projects" ]]; then
  echo "[nixfm-archive-media] ERROR: NAS ${NAS_ROOT} not mounted/available" >&2
  exit 1
fi

mkdir -p "${DST_ROOT}/episodes" "${DST_ROOT}/clips" "${DST_ROOT}/live-sessions" "${DST_ROOT}/season2-mp4s" "${DST_ROOT}/art" "${DST_ROOT}/.staging"
LOCK_FILE="${DST_ROOT}/.archive.lock"
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "[nixfm-archive-media] another archive run is already active; skipping"
  exit 0
fi

# 1. Sync all segment artwork (additive-only, small ~130KB JPGs)
if [[ "${DRY_RUN}" -eq 0 ]]; then
  rsync -az --ignore-existing \
    --include='*.jpg' --include='*.png' --include='*.webp' --exclude='*' \
    -e "ssh ${SSH_OPTS[*]}" \
    "${SOURCE_PREFIX}${VM_STATE}/art/" "${DST_ROOT}/art/"
fi

# 2. Archive ALL aired episodes (.mp3 + .json) from /var/lib/nixfm/airing into episodes/YYYY-MM-DD/
EP_NEW=0
EP_LIST="$(station_command \
  "find '${VM_STATE}/airing' -maxdepth 1 -type f \( -name '*.mp3' -o -name '*.json' \) -mmin +1 -printf '%TY-%Tm-%Td\t%s\t%f\n' 2>/dev/null | sort || true")"

if [[ -n "${EP_LIST}" ]]; then
  # Group missing files by date to minimize SSH/rsync overhead
  declare -A EP_BY_DATE=()
  while IFS=$'\t' read -r fdate fsize fname; do
    [[ -z "${fname}" ]] && continue
    target="${DST_ROOT}/episodes/${fdate}/${fname}"
    if [[ -f "${target}" ]] && [[ "$(stat -c%s "${target}" 2>/dev/null || echo 0)" == "${fsize}" ]]; then
      continue
    fi
    EP_BY_DATE["${fdate}"]+="${fname}"$'\n'
  done <<< "${EP_LIST}"

  for fdate in "${!EP_BY_DATE[@]}"; do
    mkdir -p "${DST_ROOT}/episodes/${fdate}"
    tmp_list="$(mktemp)"
    printf '%s' "${EP_BY_DATE[${fdate}]}" > "${tmp_list}"
    n_files="$(wc -l < "${tmp_list}")"
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      echo "[nixfm-archive-media] DRY-RUN would archive ${n_files} episode file(s) -> episodes/${fdate}/"
    else
      rsync -az --partial --checksum --files-from="${tmp_list}" \
        -e "ssh ${SSH_OPTS[*]}" \
        "${SOURCE_PREFIX}${VM_STATE}/airing/" "${DST_ROOT}/episodes/${fdate}/"
      EP_NEW=$((EP_NEW + n_files))
    fi
    rm -f "${tmp_list}"
  done
fi

# 3. Archive ALL clips (.mp4 + .mp3 + .json) from /var/lib/nixfm/clips into clips/YYYY-MM-DD/
CLIP_NEW=0
CLIP_LIST="$(station_command \
  "find '${VM_STATE}/clips' -maxdepth 1 -type f \( -name '*.mp4' -o -name '*.mp3' -o -name '*.json' \) -mmin +1 -printf '%TY-%Tm-%Td\t%s\t%f\n' 2>/dev/null | sort || true")"

if [[ -n "${CLIP_LIST}" ]]; then
  declare -A CLIP_BY_DATE=()
  while IFS=$'\t' read -r fdate fsize fname; do
    [[ -z "${fname}" ]] && continue
    target="${DST_ROOT}/clips/${fdate}/${fname}"
    if [[ -f "${target}" ]] && [[ "$(stat -c%s "${target}" 2>/dev/null || echo 0)" == "${fsize}" ]]; then
      continue
    fi
    CLIP_BY_DATE["${fdate}"]+="${fname}"$'\n'
  done <<< "${CLIP_LIST}"

  for fdate in "${!CLIP_BY_DATE[@]}"; do
    mkdir -p "${DST_ROOT}/clips/${fdate}"
    tmp_list="$(mktemp)"
    printf '%s' "${CLIP_BY_DATE[${fdate}]}" > "${tmp_list}"
    n_files="$(wc -l < "${tmp_list}")"
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      echo "[nixfm-archive-media] DRY-RUN would archive ${n_files} clip file(s) -> clips/${fdate}/"
    else
      rsync -az --partial --checksum --files-from="${tmp_list}" \
        -e "ssh ${SSH_OPTS[*]}" \
        "${SOURCE_PREFIX}${VM_STATE}/clips/" "${DST_ROOT}/clips/${fdate}/"
      CLIP_NEW=$((CLIP_NEW + n_files))
    fi
    rm -f "${tmp_list}"
  done
fi

# 3b. Archive ALL Fred Live Booth video sessions (.mp4 + .mp3 + .jpg + .json) from
#     /var/lib/nixfm/live-sessions into nas:/NixFm/live-sessions/YYYY-MM-DD/ (additive-only!).
LIVE_NEW=0
LIVE_LIST="$(station_command \
  "find '${VM_STATE}/live-sessions' -maxdepth 1 -type f ! -name '.tmp*' \( -name '*.mp4' -o -name '*.mp3' -o -name '*.jpg' -o -name '*.json' \) -mmin +1 -printf '%TY-%Tm-%Td\t%s\t%f\n' 2>/dev/null | sort || true")"

if [[ -n "${LIVE_LIST}" ]]; then
  declare -A LIVE_BY_DATE=()
  while IFS=$'\t' read -r mdate fsize fname; do
    [[ -z "${fname}" ]] && continue
    # Prefer the Atlanta ET YYYY-MM-DD prefix baked into the session filename when present
    if [[ "${fname}" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})_ ]]; then
      fdate="${BASH_REMATCH[1]}"
    else
      fdate="${mdate}"
    fi
    target="${DST_ROOT}/live-sessions/${fdate}/${fname}"
    if [[ -f "${target}" ]] && [[ "$(stat -c%s "${target}" 2>/dev/null || echo 0)" == "${fsize}" ]]; then
      continue
    fi
    LIVE_BY_DATE["${fdate}"]+="${fname}"$'\n'
  done <<< "${LIVE_LIST}"

  for fdate in "${!LIVE_BY_DATE[@]}"; do
    mkdir -p "${DST_ROOT}/live-sessions/${fdate}"
    tmp_list="$(mktemp)"
    printf '%s' "${LIVE_BY_DATE[${fdate}]}" > "${tmp_list}"
    n_files="$(wc -l < "${tmp_list}")"
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      echo "[nixfm-archive-media] DRY-RUN would archive ${n_files} live video session file(s) -> live-sessions/${fdate}/"
    else
      rsync -az --partial --checksum --files-from="${tmp_list}" \
        -e "ssh ${SSH_OPTS[*]}" \
        "${SOURCE_PREFIX}${VM_STATE}/live-sessions/" "${DST_ROOT}/live-sessions/${fdate}/"
      LIVE_NEW=$((LIVE_NEW + n_files))
      while IFS= read -r lfname; do
        [[ -z "${lfname}" ]] && continue
        [[ "${lfname}" == *.mp4 ]] || continue
        nas_v="${DST_ROOT}/live-sessions/${fdate}/${lfname}"
        if [[ -f "${nas_v}" ]]; then
          v_bytes="$(stat -c%s "${nas_v}" 2>/dev/null || echo 0)"
          v_sha="$(sha256sum "${nas_v}" | awk '{print $1}')"
          printf '{"archivedAt":"%s","kind":"live-session-mp4","date":"%s","file":"%s","bytes":%s,"sha256":"%s","nasPath":"%s"}\n' \
            "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${fdate}" "${lfname}" "${v_bytes}" "${v_sha}" "${nas_v}" \
            >> "${DST_ROOT}/archive-manifest.jsonl"
        fi
      done < "${tmp_list}"
    fi
    rm -f "${tmp_list}"
  done
fi

# 4. Safely reclaim heavy clip .mp4 files older than KEEP_MP4_HOURS_VM from VM 130
#    ONLY AFTER verifying BOTH exact byte size AND exact SHA-256 checksum on NAS!
PRUNED_COUNT=0
PRUNED_BYTES=0
if [[ "${PRUNE_VM_MP4}" -eq 1 ]]; then
  MIN_AGE_MIN=$((KEEP_MP4_HOURS_VM * 60))
  OLD_MP4S="$(station_command \
    "find '${VM_STATE}/clips' -maxdepth 1 -type f -name '*.mp4' -mmin +${MIN_AGE_MIN} -printf '%TY-%Tm-%Td\t%s\t%f\n' 2>/dev/null | sort || true")"

  if [[ -n "${OLD_MP4S}" ]]; then
    # Compute remote SHA-256 in a single batch SSH call for speed
    declare -A REMOTE_META=()
    REMOTE_PATHS=()
    while IFS=$'\t' read -r fdate fsize fname; do
      [[ -z "${fname}" ]] && continue
      nas_file="${DST_ROOT}/clips/${fdate}/${fname}"
      if [[ ! -f "${nas_file}" ]]; then
        echo "[nixfm-archive-media] SKIP prune (missing on NAS): ${fname}" >&2
        continue
      fi
      nas_size="$(stat -c%s "${nas_file}" 2>/dev/null || echo 0)"
      if [[ "${nas_size}" != "${fsize}" ]] || [[ "${nas_size}" -lt 4096 ]]; then
        echo "[nixfm-archive-media] SKIP prune (size mismatch vm=${fsize} nas=${nas_size}): ${fname}" >&2
        continue
      fi
      REMOTE_META["${fname}"]="${fdate}|${fsize}|${nas_file}"
      REMOTE_PATHS+=("${VM_STATE}/clips/${fname}")
    done <<< "${OLD_MP4S}"

    if [[ "${#REMOTE_PATHS[@]}" -gt 0 ]]; then
      VERIFIED_TO_PRUNE=()
      while IFS= read -r line; do
        [[ -z "${line}" ]] && continue
        r_sha="${line%% *}"
        r_path="${line#*  }"
        fname="$(basename "${r_path}")"
        meta="${REMOTE_META[${fname}]:-}"
        [[ -z "${meta}" ]] && continue
        IFS='|' read -r fdate fsize nas_file <<< "${meta}"
        l_sha="$(sha256sum "${nas_file}" | awk '{print $1}')"
        if [[ "${r_sha}" == "${l_sha}" ]] && [[ -n "${l_sha}" ]]; then
          VERIFIED_TO_PRUNE+=("${fname}")
          PRUNED_BYTES=$((PRUNED_BYTES + fsize))
          if [[ "${DRY_RUN}" -eq 0 ]]; then
            printf '{"archivedAt":"%s","kind":"clip-mp4-offloaded","date":"%s","file":"%s","bytes":%s,"sha256":"%s","nasPath":"%s"}\n' \
              "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${fdate}" "${fname}" "${fsize}" "${l_sha}" "${nas_file}" \
              >> "${DST_ROOT}/archive-manifest.jsonl"
          fi
        else
          echo "[nixfm-archive-media] ERROR SHA-256 mismatch for ${fname} (vm=${r_sha} nas=${l_sha}); refusing to delete!" >&2
        fi
      done < <(printf '%s\0' "${REMOTE_PATHS[@]}" | station_command "xargs -0 sha256sum")

      if [[ "${#VERIFIED_TO_PRUNE[@]}" -gt 0 ]]; then
        if [[ "${DRY_RUN}" -eq 1 ]]; then
          echo "[nixfm-archive-media] DRY-RUN would prune ${#VERIFIED_TO_PRUNE[@]} SHA-256-verified old MP4(s) from VM 130 ($((PRUNED_BYTES / 1048576)) MB)"
        else
          printf '%s\0' "${VERIFIED_TO_PRUNE[@]}" | station_command "cd '${VM_STATE}/clips' && xargs -0 rm -f --"
          PRUNED_COUNT="${#VERIFIED_TO_PRUNE[@]}"
        fi
      fi
    fi
  fi

  # 4b. Reclaim heavy live-session .mp4 files older than KEEP_MP4_HOURS_VM from VM 130
  #     ONLY AFTER verifying exact byte size AND SHA-256 match in nas:/NixFm/live-sessions/YYYY-MM-DD/!
  OLD_LIVE_MP4S="$(station_command \
    "find '${VM_STATE}/live-sessions' -maxdepth 1 -type f ! -name '.tmp*' -name '*.mp4' -mmin +${MIN_AGE_MIN} -printf '%TY-%Tm-%Td\t%s\t%f\n' 2>/dev/null | sort || true")"
  if [[ -n "${OLD_LIVE_MP4S}" ]]; then
    declare -A REMOTE_LIVE_META=()
    REMOTE_LIVE_PATHS=()
    while IFS=$'\t' read -r mdate fsize fname; do
      [[ -z "${fname}" ]] && continue
      if [[ "${fname}" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})_ ]]; then
        fdate="${BASH_REMATCH[1]}"
      else
        fdate="${mdate}"
      fi
      nas_file="${DST_ROOT}/live-sessions/${fdate}/${fname}"
      if [[ ! -f "${nas_file}" ]]; then
        echo "[nixfm-archive-media] SKIP live-session prune (missing on NAS): ${fname}" >&2
        continue
      fi
      nas_size="$(stat -c%s "${nas_file}" 2>/dev/null || echo 0)"
      if [[ "${nas_size}" != "${fsize}" ]] || [[ "${nas_size}" -lt 512 ]]; then
        echo "[nixfm-archive-media] SKIP live-session prune (size mismatch vm=${fsize} nas=${nas_size}): ${fname}" >&2
        continue
      fi
      REMOTE_LIVE_META["${fname}"]="${fdate}|${fsize}|${nas_file}"
      REMOTE_LIVE_PATHS+=("${VM_STATE}/live-sessions/${fname}")
    done <<< "${OLD_LIVE_MP4S}"

    if [[ "${#REMOTE_LIVE_PATHS[@]}" -gt 0 ]]; then
      VERIFIED_LIVE_PRUNE=()
      while IFS= read -r line; do
        [[ -z "${line}" ]] && continue
        r_sha="${line%% *}"
        r_path="${line#*  }"
        fname="$(basename "${r_path}")"
        meta="${REMOTE_LIVE_META[${fname}]:-}"
        [[ -z "${meta}" ]] && continue
        IFS='|' read -r fdate fsize nas_file <<< "${meta}"
        l_sha="$(sha256sum "${nas_file}" | awk '{print $1}')"
        if [[ "${r_sha}" == "${l_sha}" ]] && [[ -n "${l_sha}" ]]; then
          VERIFIED_LIVE_PRUNE+=("${fname}")
          PRUNED_BYTES=$((PRUNED_BYTES + fsize))
          if [[ "${DRY_RUN}" -eq 0 ]]; then
            printf '{"archivedAt":"%s","kind":"live-session-mp4-offloaded","date":"%s","file":"%s","bytes":%s,"sha256":"%s","nasPath":"%s"}\n' \
              "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${fdate}" "${fname}" "${fsize}" "${l_sha}" "${nas_file}" \
              >> "${DST_ROOT}/archive-manifest.jsonl"
          fi
        else
          echo "[nixfm-archive-media] ERROR SHA-256 mismatch for live session ${fname}; refusing to delete!" >&2
        fi
      done < <(printf '%s\0' "${REMOTE_LIVE_PATHS[@]}" | station_command "xargs -0 sha256sum")

      if [[ "${#VERIFIED_LIVE_PRUNE[@]}" -gt 0 ]]; then
        if [[ "${DRY_RUN}" -eq 1 ]]; then
          echo "[nixfm-archive-media] DRY-RUN would prune ${#VERIFIED_LIVE_PRUNE[@]} SHA-256-verified old live-session MP4(s) from VM 130"
        else
          printf '%s\0' "${VERIFIED_LIVE_PRUNE[@]}" | station_command "cd '${VM_STATE}/live-sessions' && xargs -0 rm -f --"
          PRUNED_COUNT=$((PRUNED_COUNT + ${#VERIFIED_LIVE_PRUNE[@]}))
        fi
      fi
    fi
  fi
fi

# 4c. Auto-render broadcast audiogram MP4s at low priority for:
#     - Season 2 Premiere Pack (NX-001..NX-010)
#     - Any bookmarked /library clip missing an .mp4
#     - 1 canonical MP4 per unique Season 2 episode (NX-001..NX-500, skipping Orbit Cycle 2+ repeats)
#     Guarded by MIN_TANK_FREE_GB so ZFS tank never runs tight, and non-fatal so archiving always succeeds.
if [[ "${RENDER_ARCHIVE_MP4S}" -eq 1 ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  BUN_BIN="$(command -v bun 2>/dev/null || true)"
  for cand in /home/pi/.local/share/mise/shims/bun /home/pi/.local/share/mise/installs/bun/latest/bin/bun /home/pi/.bun/bin/bun; do
    if [[ -z "${BUN_BIN}" ]] && [[ -x "${cand}" ]]; then
      BUN_BIN="${cand}"
    fi
  done
  if [[ -n "${BUN_BIN}" ]] && [[ -f "${SCRIPT_DIR}/nixfm-render-archive-mp4s.ts" ]]; then
    RENDER_ARGS=(--max "${MAX_MP4_PER_RUN}" --concurrency "${NIXFM_RENDER_CONCURRENCY:-2}" --min-free-gb "${MIN_TANK_FREE_GB}" --dst "${DST_ROOT}")
    [[ "${DRY_RUN}" -eq 1 ]] && RENDER_ARGS+=(--dry-run)
    if ! "${BUN_BIN}" "${SCRIPT_DIR}/nixfm-render-archive-mp4s.ts" "${RENDER_ARGS[@]}"; then
      echo "[nixfm-archive-media] WARNING: MP4 archive renderer exited non-zero (continuing with sync)" >&2
    fi
  else
    echo "[nixfm-archive-media] WARNING: bun or nixfm-render-archive-mp4s.ts not found; skipping MP4 render pass" >&2
  fi
fi

# 4d. ZFS tank free-space health telemetry (warns if local NAS free space drops below 35 GB)
TANK_FREE_GB="$(df -BG --output=avail "${DST_ROOT}" 2>/dev/null | tail -1 | tr -dc '0-9' || echo 0)"
if [[ "${TANK_FREE_GB}" -gt 0 ]] && [[ "${TANK_FREE_GB}" -lt 35 ]]; then
  echo "[nixfm-archive-media] WARNING: NAS tank free space is ${TANK_FREE_GB} GB (< 35 GB). Older episodes/YYYY-MM-DD/ folders are already backed up in gdrive:NixFm and ready for Fred-approved offload." >&2
fi

EP_TOTAL="$(find "${DST_ROOT}/episodes" -type f -name '*.mp3' | wc -l)"
MP4_TOTAL="$(find "${DST_ROOT}/clips" -type f -name '*.mp4' | wc -l)"
MP3_CLIP_TOTAL="$(find "${DST_ROOT}/clips" -type f -name '*.mp3' | wc -l)"
S2_MP4_TOTAL="$(find "${DST_ROOT}/season2-mp4s" -type f -name '*.mp4' 2>/dev/null | wc -l)"
LIVE_MP4_TOTAL="$(find "${DST_ROOT}/live-sessions" -type f -name '*.mp4' | wc -l)"
TOTAL_SIZE="$(du -sh "${DST_ROOT}" | awk '{print $1}')"
echo "[nixfm-archive-media] done: +${EP_NEW} episode files, +${CLIP_NEW} clip files, +${LIVE_NEW} live-session files archived | pruned ${PRUNED_COUNT} VM MP4s ($((PRUNED_BYTES / 1048576)) MB freed) | NAS archive totals: ${EP_TOTAL} episodes, ${MP4_TOTAL} clip MP4s, ${MP3_CLIP_TOTAL} clip MP3s, ${S2_MP4_TOTAL} unique Season 2 MP4s, ${LIVE_MP4_TOTAL} live video sessions (${TOTAL_SIZE}, tank free=${TANK_FREE_GB}G)"

# 5. Additive rate-limit-proof mirror from NAS -> Google Drive (gdrive:NixFm, 30 TB Ultra storage).
#    Runs directly on NAS via rclone copy (bypasses NFS + FUSE VFS 10G cache!) with gentle
#    4 TPS pacing, 64M chunks, 2 concurrent transfers, 25 MB/s cap, and stop-on-upload-limit.
#    Non-fatal if Google Drive has a transient WAN blip; retries automatically on the next tick.
if [[ "${SYNC_GDRIVE}" -eq 1 && "${DRY_RUN}" -eq 0 ]]; then
  if [[ -z "${SOURCE_PREFIX}" ]]; then
    # The NAS key accepts a fixed verb only. Paths and flags live on the NAS.
    mirror_cmd=nixfm-mirror
  else
    mirror_cmd="flock -n -E 0 /tmp/nixfm-gdrive-copy.lock rclone copy '${NAS_LOCAL_NIXFM}' '${GDRIVE_DEST}' \
      --config '${NAS_RCLONE_CONF}' \
      --fast-list --transfers 2 --checkers 4 \
      --tpslimit 4 --tpslimit-burst 8 \
      --drive-chunk-size 64M --bwlimit 25M \
      --drive-stop-on-upload-limit \
      --exclude '.archive.lock' --exclude '.staging/**' --exclude '.tmp*' \
      --stats-one-line --stats=30s"
  fi
  if ssh "${SSH_OPTS[@]}" "${NAS_HOST}" "${mirror_cmd}"; then
    echo "[nixfm-archive-media] gdrive mirror OK -> ${GDRIVE_DEST} (visible at smb://nas/google/NixFm)"
  else
    rc=$?
    echo "[nixfm-archive-media] WARNING: gdrive mirror exited rc=${rc} (local NAS archive is safe; will retry next cycle)" >&2
  fi
fi
