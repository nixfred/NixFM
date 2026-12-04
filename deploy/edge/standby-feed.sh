#!/usr/bin/env bash
# Zero-CPU (-c:a copy) continuous Official Omarchy Radio standby loop into local Edge Icecast /standby.mp3
# Uses single pre-normalized loop MP3 + genpts so -stream_loop -1 NEVER crashes on concat wrap!
set -euo pipefail
source /etc/nixfm-edge/env
if [[ -f /var/lib/nixfm-edge/standby-loop.mp3 ]]; then
  exec ffmpeg -nostdin -hide_banner -loglevel warning -nostats \
    -fflags +genpts -re -stream_loop -1 -i /var/lib/nixfm-edge/standby-loop.mp3 \
    -c:a copy -content_type audio/mpeg -f mp3 \
    "icecast://source:${ICECAST_SOURCE_PASSWORD}@127.0.0.1:8000/standby.mp3"
fi
exec ffmpeg -hide_banner -loglevel warning -nostats \
  -re -stream_loop -1 -f concat -safe 0 -i /var/lib/nixfm-edge/standby-playlist.txt \
  -c:a copy -content_type audio/mpeg -f mp3 \
  "icecast://source:${ICECAST_SOURCE_PASSWORD}@127.0.0.1:8000/standby.mp3"
