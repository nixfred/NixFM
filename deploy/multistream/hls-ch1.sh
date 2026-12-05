#!/usr/bin/env bash
# NIX/FM CH 1 Zero-Extra-CPU Live HLS Segmenter (for Uber TV / IPTV / VLC / Apple TV)
# Remuxes the already-encoded 1280x720 H.264/AAC UDP fanout from nixfm-youtube.service (:19352)
# directly into atomic 2-second HLS segments in RAM (/dev/shm/nixfm-hls/ch1) with -c copy (<0.5% CPU).
set -euo pipefail

CH1_UDP_PORT="${CH1_UDP_PORT:-19352}"
HLS_DIR="${HLS_DIR:-/dev/shm/nixfm-hls/ch1}"

mkdir -p "$HLS_DIR"
rm -f "${HLS_DIR}"/seg-*.ts "${HLS_DIR}"/stream.m3u8 "${HLS_DIR}"/stream.m3u8.tmp 2>/dev/null || true

# Wait briefly for the primary single-encode encoder (nixfm-youtube.service) to be up
for _ in $(seq 1 20); do
  if systemctl is-active --quiet nixfm-youtube.service; then
    break
  fi
  sleep 1
done

echo "[nixfm-ch1-hls] Zero-copy HLS armed -> ${HLS_DIR}/stream.m3u8 (reading udp://127.0.0.1:${CH1_UDP_PORT})"

exec ffmpeg -hide_banner -loglevel warning -nostats \
  -fflags +genpts+discardcorrupt \
  -i "udp://127.0.0.1:${CH1_UDP_PORT}?fifo_size=2000000&overrun_nonfatal=1&timeout=15000000" \
  -map 0:v:0 -map 0:a:0 \
  -c:v copy -c:a copy \
  -f hls \
  -hls_time 2 \
  -hls_list_size 6 \
  -hls_delete_threshold 3 \
  -hls_flags delete_segments+independent_segments+omit_endlist+temp_file \
  -hls_segment_filename "${HLS_DIR}/seg-%06d.ts" \
  "${HLS_DIR}/stream.m3u8"
