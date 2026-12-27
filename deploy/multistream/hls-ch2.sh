#!/usr/bin/env bash
# NIX/FM CH 2 (Official Omarchy Radio: Behind the Music) Live 1280x720 HLS Encoder
# Captures Chromium ?ch=2&tv=1 on Xvfb :43 + Edge Icecast /omarchy.mp3 into atomic 2-second HLS
# segments in RAM (/dev/shm/nixfm-hls/ch2) for Uber TV, IPTV players, VLC, and Apple TV.
set -euo pipefail

NIXFM_CH2_TV_URL="${NIXFM_CH2_TV_URL:-http://10.0.0.47:7700/?ch=2&tv=1}"
NIXFM_CH2_AUDIO_URL="${NIXFM_CH2_AUDIO_URL:-http://10.0.0.47:8000/omarchy.mp3}"
HLS_DIR="${HLS_DIR:-/dev/shm/nixfm-hls/ch2}"

DISP=":43"
PROFILE_DIR="/tmp/nixfm-ch2-chrome"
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
  rm -rf "$PROFILE_DIR" /tmp/.X43-lock /tmp/.X11-unix/X43 2>/dev/null || true
}
trap cleanup EXIT INT TERM

mkdir -p "$HLS_DIR"
rm -f "${HLS_DIR}"/stream.m3u8.tmp 2>/dev/null || true
rm -rf "$PROFILE_DIR" /tmp/.X43-lock /tmp/.X11-unix/X43 2>/dev/null || true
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
  "$NIXFM_CH2_TV_URL" >/dev/null 2>&1 &
CHROME_PID=$!

# Give Chromium 5 seconds to paint full Channel 2 Behind-the-Music broadcast view
sleep 5
if ! kill -0 "$CHROME_PID" 2>/dev/null; then
  echo "TV browser exited during startup. Refusing to encode an empty screen." >&2
  exit 1
fi

echo "[nixfm-ch2-hls] 1280x720@20fps HLS live -> ${HLS_DIR}/stream.m3u8"
ffmpeg -hide_banner -loglevel warning -nostats \
  -thread_queue_size 512 -f x11grab -framerate 20 -video_size 1280x720 -draw_mouse 0 -i "${DISP}.0+0,0" \
  -thread_queue_size 1024 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -i "$NIXFM_CH2_AUDIO_URL" \
  -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset veryfast -tune zerolatency -b:v 1800k -maxrate 2200k -bufsize 4400k \
  -g 40 -keyint_min 40 -sc_threshold 0 -pix_fmt yuv420p \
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
