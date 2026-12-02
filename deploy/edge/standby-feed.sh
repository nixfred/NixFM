#!/usr/bin/env bash
# Zero-CPU (-c:a copy) continuous Official Omarchy Radio standby loop into local Edge Icecast /standby.mp3
set -euo pipefail
source /etc/nixfm-edge/env
exec ffmpeg -hide_banner -loglevel warning -nostats \
  -re -stream_loop -1 -f concat -safe 0 -i /var/lib/nixfm-edge/standby-playlist.txt \
  -c:a copy -content_type audio/mpeg -f mp3 \
  "icecast://source:${ICECAST_SOURCE_PASSWORD}@127.0.0.1:8000/standby.mp3"
