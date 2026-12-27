#!/usr/bin/env bash
# NIX/FM CH 1 Live HLS Segmenter (Uber TV / IPTV / VLC / Apple TV)
# - If nixfm-youtube.service is active, remuxes its UDP :19353 fanout with -c copy (zero extra CPU).
# - Otherwise runs standalone headless Chromium (?tv=1) + Edge Icecast (/stream.mp3) -> atomic
#   2-second HLS segments in RAM (/dev/shm/nixfm-hls/ch1) so CH 1 HLS stays live without YT/X.
set -euo pipefail

CH1_UDP_PORT="${CH1_UDP_PORT:-19353}"
NIXFM_CH1_TV_URL="${NIXFM_CH1_TV_URL:-http://10.0.0.47:7700/?tv=1}"
NIXFM_CH1_AUDIO_URL="${NIXFM_CH1_AUDIO_URL:-http://10.0.0.47:8000/stream.mp3}"
HLS_DIR="${HLS_DIR:-/dev/shm/nixfm-hls/ch1}"

mkdir -p "$HLS_DIR"
rm -f "${HLS_DIR}"/stream.m3u8.tmp 2>/dev/null || true

if systemctl is-active --quiet nixfm-youtube.service; then
  echo "[nixfm-ch1-hls] Zero-copy HLS armed -> ${HLS_DIR}/stream.m3u8 (reading udp://127.0.0.1:${CH1_UDP_PORT})"
  exec ffmpeg -hide_banner -loglevel warning -nostats \
    -fflags +genpts+discardcorrupt \
    -i "udp://127.0.0.1:${CH1_UDP_PORT}?fifo_size=2000000&overrun_nonfatal=1&timeout=15000000" \
    -map 0:v:0 -map 0:a:0 \
    -c:v copy -c:a copy \
    -f hls \
    -hls_start_number_source epoch \
    -hls_time 2 \
    -hls_list_size 6 \
    -hls_delete_threshold 3 \
    -hls_flags discont_start+delete_segments+independent_segments+omit_endlist+temp_file \
    -hls_segment_filename "${HLS_DIR}/seg-%06d.ts" \
    "${HLS_DIR}/stream.m3u8"
fi

DISP=":42"
PROFILE_DIR="/tmp/nixfm-ch1-chrome"
XVFB_PID=""
CHROME_PID=""
FFMPEG_PID=""

cleanup() {
  for p in "$FFMPEG_PID" "$CHROME_PID" "$XVFB_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      kill "$p" 2>/dev/null || true
    fi
  done
  sleep 0.5
  for p in "$FFMPEG_PID" "$CHROME_PID" "$XVFB_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      kill -9 "$p" 2>/dev/null || true
    fi
  done
  rm -rf "$PROFILE_DIR" /tmp/.X42-lock /tmp/.X11-unix/X42 2>/dev/null || true
}
trap cleanup EXIT INT TERM

rm -rf "$PROFILE_DIR" /tmp/.X42-lock /tmp/.X11-unix/X42 2>/dev/null || true
mkdir -p "$PROFILE_DIR"

Xvfb "$DISP" -screen 0 1280x720x24 -ac -nolisten tcp >/dev/null 2>&1 &
XVFB_PID=$!
sleep 1.5

HOME="$PROFILE_DIR" XDG_CONFIG_HOME="$PROFILE_DIR/config" XDG_CACHE_HOME="$PROFILE_DIR/cache" DISPLAY="$DISP" chromium \
  --kiosk \
  --no-sandbox \
  --disable-dev-shm-usage \
  --disable-gpu \
  --window-size=1280,720 \
  --window-position=0,0 \
  --force-device-scale-factor=1 \
  --hide-scrollbars \
  --disable-infobars \
  --disable-notifications \
  --no-first-run \
  --no-default-browser-check \
  --autoplay-policy=no-user-gesture-required \
  --user-data-dir="$PROFILE_DIR" \
  "$NIXFM_CH1_TV_URL" >/dev/null 2>&1 &
CHROME_PID=$!

sleep 5
if ! kill -0 "$CHROME_PID" 2>/dev/null; then
  echo "TV browser exited during startup. Refusing to encode an empty screen." >&2
  exit 1
fi

echo "[nixfm-ch1-hls] Standalone 1280x720@15fps HLS live -> ${HLS_DIR}/stream.m3u8"
ffmpeg -hide_banner -loglevel warning -nostats \
  -thread_queue_size 512 -f x11grab -framerate 15 -video_size 1280x720 -draw_mouse 0 -i "${DISP}.0+0,0" \
  -thread_queue_size 1024 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -i "$NIXFM_CH1_AUDIO_URL" \
  -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset veryfast -tune zerolatency -b:v 1200k -maxrate 1500k -bufsize 3000k \
  -g 30 -keyint_min 30 -sc_threshold 0 -pix_fmt yuv420p \
  -c:a aac -b:a 128k -ar 44100 -ac 2 \
  -f hls \
  -hls_start_number_source epoch \
  -hls_time 2 \
  -hls_list_size 6 \
  -hls_delete_threshold 3 \
  -hls_flags discont_start+delete_segments+independent_segments+omit_endlist+temp_file \
  -hls_segment_filename "${HLS_DIR}/seg-%06d.ts" \
  "${HLS_DIR}/stream.m3u8" &
FFMPEG_PID=$!
wait -n "$CHROME_PID" "$XVFB_PID" "$FFMPEG_PID"
