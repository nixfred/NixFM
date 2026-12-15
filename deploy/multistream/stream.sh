#!/usr/bin/env bash
# NIX/FM Zero-Extra-CPU Fault-Isolated Multistream Primary Encoder
# Encodes 1280x720@15fps (1200k video + 128k AAC) Chromium ?tv=1 + Icecast MP3 ONCE, then fans out
# ONLY over reliable localhost UDP (onfail=ignore) so NO external RTMP blip can ever kill Chromium,
# libx264, X Live, or HLS:
#   - Loopback UDP :19350 -> Dedicated YouTube Live zero-copy RTMP pusher (only when YOUTUBE_LIVE_ENABLED=1)
#   - Loopback UDP :19351 -> X Live zero-copy remuxer (nixfm-x-live.service)
#   - Loopback UDP :19352 -> Twitch zero-copy slot (reserved, dedicated)
#   - Loopback UDP :19353 -> CH 1 Live HLS segmenter (nixfm-ch1-hls.service, dedicated)
set -euo pipefail

: "${YOUTUBE_LIVE_ENABLED:=0}"
: "${YOUTUBE_RTMP_URL:=}"
: "${YOUTUBE_STREAM_KEY:=}"
if [[ "$YOUTUBE_LIVE_ENABLED" == "1" ]]; then
  : "${YOUTUBE_RTMP_URL:?missing YOUTUBE_RTMP_URL}"
  : "${YOUTUBE_STREAM_KEY:?missing YOUTUBE_STREAM_KEY}"
fi
: "${NIXFM_TV_URL:=http://10.0.0.47:7700/?tv=1}"
: "${NIXFM_AUDIO_URL:=http://10.0.0.47:8000/stream.mp3}"
: "${YT_LOCAL_UDP_PORT:=19350}"
: "${X_LOCAL_UDP_PORT:=19351}"
: "${TWITCH_LOCAL_UDP_PORT:=19352}"
: "${CH1_HLS_UDP_PORT:=19353}"
: "${VIDEO_FPS:=15}"
: "${VIDEO_BITRATE:=1200k}"
: "${VIDEO_MAXRATE:=1500k}"
: "${VIDEO_BUFSIZE:=3000k}"
: "${VIDEO_GOP:=30}"

STATE_DIR="/var/lib/nixfm-multistream"
YT_STATE_FILE="${STATE_DIR}/yt-live-state.json"
mkdir -p "$STATE_DIR"

DISP=":42"
PROFILE_DIR="/tmp/nixfm-yt-chrome"
XVFB_PID=""
CHROME_PID=""
FFMPEG_PID=""
YT_LOOP_PID=""

write_yt_state() {
  local phase="$1"
  local note="$2"
  local now_iso
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  cat > "${YT_STATE_FILE}.tmp" <<EOF
{
  "phase": "${phase}",
  "rtmpHost": "${YOUTUBE_RTMP_URL}",
  "note": "${note}",
  "updatedAt": "${now_iso}"
}
EOF
  mv -f "${YT_STATE_FILE}.tmp" "$YT_STATE_FILE"
}

cleanup() {
  for p in "$YT_LOOP_PID" "$FFMPEG_PID" "$CHROME_PID" "$XVFB_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      pkill -P "$p" 2>/dev/null || true
      kill "$p" 2>/dev/null || true
    fi
  done
  sleep 0.5
  for p in "$YT_LOOP_PID" "$FFMPEG_PID" "$CHROME_PID" "$XVFB_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      pkill -9 -P "$p" 2>/dev/null || true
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

# Isolated YouTube Live zero-copy pusher: if YouTube RTMP drops or WAN blips, ONLY this
# lightweight -c copy pusher reconnects — X Live (:19351) and CH 1 HLS (:19353) never drop!
yt_push_loop() {
  local rtmp_host rtmp_port
  rtmp_host="$(echo "$YOUTUBE_RTMP_URL" | sed -E 's#^[a-zA-Z]+://([^/:]+).*#\1#')"
  rtmp_port="$(echo "$YOUTUBE_RTMP_URL" | sed -nE 's#^[a-zA-Z]+://[^/:]+:([0-9]+).*#\1#p')"
  if [[ -z "$rtmp_port" ]]; then
    [[ "$YOUTUBE_RTMP_URL" == rtmps://* ]] && rtmp_port=443 || rtmp_port=1935
  fi
  sleep 2
  while true; do
    if [[ -n "$rtmp_host" ]] && ! timeout 3 bash -c "exec 3<>/dev/tcp/${rtmp_host}/${rtmp_port}" 2>/dev/null; then
      write_yt_state "waiting-wan" "Waiting for ${rtmp_host}:${rtmp_port} reachability"
      sleep 5
      continue
    fi
    write_yt_state "streaming" "Zero-copy RTMP push active (decoupled from X & HLS)"
    set +e
    ffmpeg -hide_banner -loglevel warning -nostats \
      -fflags +genpts+discardcorrupt -analyzeduration 4000000 -probesize 2000000 \
      -i "udp://127.0.0.1:${YT_LOCAL_UDP_PORT}?fifo_size=5000000&overrun_nonfatal=1&timeout=15000000" \
      -map 0:v:0 -map 0:a:0 \
      -c copy -bsf:a aac_adtstoasc -flvflags no_duration_filesize \
      -rw_timeout 15000000 -f flv "${YOUTUBE_RTMP_URL%/}/${YOUTUBE_STREAM_KEY}"
    rc=$?
    set -e
    write_yt_state "reconnecting" "YouTube RTMP exited (rc=${rc}); reconnecting in 3s (X & HLS untouched)"
    echo "[nixfm-youtube] YouTube zero-copy pusher exited (rc=${rc}); reconnecting in 3s (encoder + X + HLS untouched)"
    sleep 3
  done
}

TEE_TARGET=""
if [[ "$YOUTUBE_LIVE_ENABLED" == "1" ]]; then
  yt_push_loop &
  YT_LOOP_PID=$!
  TEE_TARGET="[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${YT_LOCAL_UDP_PORT}?pkt_size=1316|"
else
  write_yt_state "disabled" "YouTube Live disabled by operator (X Live + CH1 HLS active)"
fi

TEE_TARGET="${TEE_TARGET}[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${X_LOCAL_UDP_PORT}?pkt_size=1316"
TEE_TARGET="${TEE_TARGET}|[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${TWITCH_LOCAL_UDP_PORT}?pkt_size=1316"
TEE_TARGET="${TEE_TARGET}|[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=h264_mp4toannexb:onfail=ignore]udp://127.0.0.1:${CH1_HLS_UDP_PORT}?pkt_size=1316"

echo "[nixfm-youtube] Fault-isolated single-encode 1280x720@${VIDEO_FPS}fps ${VIDEO_BITRATE} -> UDP fanout (YT=${YOUTUBE_LIVE_ENABLED}, :${X_LOCAL_UDP_PORT} X, :${TWITCH_LOCAL_UDP_PORT} Twitch, :${CH1_HLS_UDP_PORT} CH1-HLS)"
ffmpeg -hide_banner -loglevel warning -nostats \
  -thread_queue_size 512 -f x11grab -framerate "$VIDEO_FPS" -video_size 1280x720 -draw_mouse 0 -i "${DISP}.0+0,0" \
  -thread_queue_size 1024 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -i "$NIXFM_AUDIO_URL" \
  -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset veryfast -tune zerolatency -b:v "$VIDEO_BITRATE" -maxrate "$VIDEO_MAXRATE" -bufsize "$VIDEO_BUFSIZE" \
  -g "$VIDEO_GOP" -keyint_min "$VIDEO_GOP" -sc_threshold 0 -pix_fmt yuv420p -flags +global_header \
  -c:a aac -b:a 128k -ar 44100 -ac 2 \
  -f tee "$TEE_TARGET" &
FFMPEG_PID=$!
wait "$FFMPEG_PID"
