#!/usr/bin/env bash
# NIX/FM 2.0 Zero-Extra-CPU Multistream Primary Encoder
# Encodes 1280x720@24fps Chromium ?tv=1 + Icecast MP3 ONCE, then fans out via FFmpeg tee:
#   - Primary RTMP: YouTube Live (onfail=abort so systemd auto-restarts if YT drops)
#   - Loopback UDP :19351: X Live zero-copy remuxer (nixfm-x-live.service, onfail=ignore)
#   - Loopback UDP :19352: Twitch zero-copy slot (future, 0% CPU when idle, onfail=ignore)
set -euo pipefail

: "${YOUTUBE_RTMP_URL:?missing YOUTUBE_RTMP_URL}"
: "${YOUTUBE_STREAM_KEY:?missing YOUTUBE_STREAM_KEY}"
: "${NIXFM_TV_URL:=http://10.0.0.47:7700/?tv=1}"
: "${NIXFM_AUDIO_URL:=http://10.0.0.47:8000/stream.mp3}"
: "${X_LOCAL_UDP_PORT:=19351}"
: "${TWITCH_LOCAL_UDP_PORT:=19352}"

DISP=":42"
PROFILE_DIR="/tmp/nixfm-yt-chrome"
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

# Pre-flight WAN/RTMP reachability wait: during a router reboot/code update,
# wait cleanly instead of crash-looping Xvfb + Chromium every 5s.
RTMP_HOST="$(echo "$YOUTUBE_RTMP_URL" | sed -E 's#^[a-zA-Z]+://([^/:]+).*#\1#')"
RTMP_PORT="$(echo "$YOUTUBE_RTMP_URL" | sed -nE 's#^[a-zA-Z]+://[^/:]+:([0-9]+).*#\1#p')"
if [[ -z "$RTMP_PORT" ]]; then
  [[ "$YOUTUBE_RTMP_URL" == rtmps://* ]] && RTMP_PORT=443 || RTMP_PORT=1935
fi
WAN_WAIT_LOGGED=0
while [[ -n "$RTMP_HOST" ]] && ! timeout 3 bash -c "exec 3<>/dev/tcp/${RTMP_HOST}/${RTMP_PORT}" 2>/dev/null; do
  if [[ "$WAN_WAIT_LOGGED" -eq 0 ]]; then
    echo "[nixfm-youtube] Waiting for WAN / ${RTMP_HOST}:${RTMP_PORT} (router reboot or WAN blip)..."
    WAN_WAIT_LOGGED=1
  fi
  sleep 5
done
if [[ "$WAN_WAIT_LOGGED" -eq 1 ]]; then
  echo "[nixfm-youtube] WAN / ${RTMP_HOST}:${RTMP_PORT} is reachable again — starting encoder!"
fi

Xvfb "$DISP" -screen 0 1280x720x24 -ac -nolisten tcp >/dev/null 2>&1 &
XVFB_PID=$!
sleep 1.5

DISPLAY="$DISP" chromium \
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
  "$NIXFM_TV_URL" >/dev/null 2>&1 &
CHROME_PID=$!

# Give Chromium 5 seconds to paint full live dashboard & fetch /api/now-playing?tv=1
sleep 5

# Capture a single verification frame for operator inspection
ffmpeg -y -hide_banner -loglevel error -f x11grab -video_size 1280x720 -i "${DISP}.0+0,0" -frames:v 1 /tmp/nixfm-yt-preview.png || true

TEE_TARGET="[f=flv:onfail=abort]${YOUTUBE_RTMP_URL%/}/${YOUTUBE_STREAM_KEY}"
TEE_TARGET="${TEE_TARGET}|[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${X_LOCAL_UDP_PORT}?pkt_size=1316"
TEE_TARGET="${TEE_TARGET}|[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${TWITCH_LOCAL_UDP_PORT}?pkt_size=1316"

echo "[nixfm-youtube] Single-encode 1280x720@24fps -> YouTube Live + zero-copy UDP fanout (:${X_LOCAL_UDP_PORT} X, :${TWITCH_LOCAL_UDP_PORT} Twitch)"
ffmpeg -hide_banner -loglevel warning -nostats \
  -thread_queue_size 512 -f x11grab -framerate 24 -video_size 1280x720 -draw_mouse 0 -i "${DISP}.0+0,0" \
  -thread_queue_size 1024 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -i "$NIXFM_AUDIO_URL" \
  -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset veryfast -tune zerolatency -b:v 2500k -maxrate 3000k -bufsize 6000k \
  -g 48 -keyint_min 48 -sc_threshold 0 -pix_fmt yuv420p -flags +global_header \
  -c:a aac -b:a 128k -ar 44100 -ac 2 \
  -f tee "$TEE_TARGET" &
FFMPEG_PID=$!
wait "$FFMPEG_PID"
