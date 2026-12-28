#!/usr/bin/env bash
# NIX/FM Broadcast Edge Disaster-Recovery Bootstrap Script (Debian 13 LXC / VM)
# Run as root on a fresh Debian 13 container/VM with this repo cloned at REPO_DIR:
#   STUDIO_HOST=10.0.0.46 EDGE_HOST=10.0.0.47 sudo -E bash scripts/bootstrap-edge.sh
#
# Optional env vars:
#   STUDIO_HOST            IP/hostname of Studio VM (default: 10.0.0.46)
#   STUDIO_PORT            Studio Bun web port (default: 7700)
#   EDGE_HOST              Public/LAN hostname or IP for Icecast metadata (default: hostname -I first IP)
#   ICECAST_SOURCE_PASSWORD  Match Studio VM /etc/nixfm/env (auto-generated if omitted)
#   ICECAST_ADMIN_PASSWORD   Match Studio VM /etc/nixfm/env (auto-generated if omitted)
#   STANDBY_SRC_DIR        Optional directory containing .mp3 tracks to normalize for /standby.mp3
#                          (if empty/omitted, synthesizes a clean 60s ambient standby loop so fresh clones work!)
#
# Idempotent: preserves existing /etc/nixfm-edge/env if already present.
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo -E bash $0" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
EDGE_DIR="${REPO_DIR}/deploy/edge"
STUDIO_HOST="${STUDIO_HOST:-10.0.0.46}"
STUDIO_PORT="${STUDIO_PORT:-7700}"
EDGE_HOST="${EDGE_HOST:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
EDGE_HOST="${EDGE_HOST:-127.0.0.1}"
STANDBY_SRC_DIR="${STANDBY_SRC_DIR:-}"
ENV_FILE="/etc/nixfm-edge/env"

echo "==> [1/6] Installing Broadcast Edge packages (nginx, icecast2, ffmpeg, curl, jq)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends nginx icecast2 ffmpeg curl jq openssl

echo "==> [2/6] Creating Edge directories and rendering /etc/nixfm-edge/env"
install -d -m 0755 /etc/nixfm-edge /var/lib/nixfm-edge/standby /var/www/nixfm-edge
if [[ ! -f "${ENV_FILE}" ]]; then
  SRC_PW="${ICECAST_SOURCE_PASSWORD:-$(openssl rand -hex 16)}"
  ADM_PW="${ICECAST_ADMIN_PASSWORD:-$(openssl rand -hex 16)}"
  cat > "${ENV_FILE}" <<EOF
ICECAST_SOURCE_PASSWORD=${SRC_PW}
ICECAST_ADMIN_PASSWORD=${ADM_PW}
STUDIO_URL=http://${STUDIO_HOST}:${STUDIO_PORT}/api/now-playing
EOF
  chmod 0600 "${ENV_FILE}"
  echo "    Created ${ENV_FILE} (ensure ICECAST_SOURCE_PASSWORD matches Studio VM /etc/nixfm/env)."
else
  echo "    Keeping existing ${ENV_FILE}."
fi

# shellcheck disable=SC1090
source "${ENV_FILE}"

echo "==> [3/6] Rendering /etc/icecast2/icecast.xml with separate live and file fallbacks"
sed \
  -e "s|__ICECAST_SOURCE_PASSWORD__|${ICECAST_SOURCE_PASSWORD}|g" \
  -e "s|__ICECAST_ADMIN_PASSWORD__|${ICECAST_ADMIN_PASSWORD}|g" \
  -e "s|__EDGE_HOSTNAME__|${EDGE_HOST}|g" \
  "${EDGE_DIR}/icecast-edge.xml.template" > /etc/icecast2/icecast.xml
chown root:icecast /etc/icecast2/icecast.xml
chmod 0640 /etc/icecast2/icecast.xml
sed -i 's/^ENABLE=.*/ENABLE=true/' /etc/default/icecast2 2>/dev/null || true

echo "==> [4/6] Seeding normalized 192k 44.1kHz stereo /standby-live.mp3 playlist"
: > /var/lib/nixfm-edge/standby-playlist.txt
SEEDED=0
if [[ -n "${STANDBY_SRC_DIR}" && -d "${STANDBY_SRC_DIR}" ]]; then
  idx=1
  while IFS= read -r -d '' mp3; do
    out="/var/lib/nixfm-edge/standby/$(printf '%02d' "$idx").mp3"
    ffmpeg -y -v error -i "$mp3" -af "loudnorm=I=-16:TP=-1.5:LRA=11" -ar 44100 -ac 2 -c:a libmp3lame -b:a 192k "$out"
    printf "file '%s'\n" "$out" >> /var/lib/nixfm-edge/standby-playlist.txt
    idx=$((idx + 1))
    SEEDED=$((SEEDED + 1))
  done < <(find "${STANDBY_SRC_DIR}" -maxdepth 3 -type f -name '*.mp3' -print0 | sort -z)
fi

if [[ "${SEEDED}" -eq 0 ]]; then
  if ls /var/lib/nixfm-edge/standby/*.mp3 >/dev/null 2>&1; then
    for out in /var/lib/nixfm-edge/standby/*.mp3; do
      printf "file '%s'\n" "$out" >> /var/lib/nixfm-edge/standby-playlist.txt
    done
    echo "    Reusing existing normalized tracks in /var/lib/nixfm-edge/standby/."
  else
    echo "    No STANDBY_SRC_DIR tracks provided; synthesizing clean 60s ambient standby loop..."
    out="/var/lib/nixfm-edge/standby/00-ambient-standby.mp3"
    ffmpeg -y -v error \
      -f lavfi -i "anoisesrc=d=60:c=pink:a=0.025,lowpass=f=420,aecho=0.8:0.88:60:0.4" \
      -ar 44100 -ac 2 -c:a libmp3lame -b:a 192k "$out"
    printf "file '%s'\n" "$out" >> /var/lib/nixfm-edge/standby-playlist.txt
  fi
fi

echo "==> [5/6] Installing Edge scripts, countdown screen, and nginx site"
install -m 0644 "${EDGE_DIR}/maintenance.html" /var/www/nixfm-edge/maintenance.html
sed "s|http://10\.0\.0\.46:7700|http://${STUDIO_HOST}:${STUDIO_PORT}|g" \
  "${EDGE_DIR}/nginx-nixfm-edge.conf" > /etc/nginx/sites-available/nixfm-edge
ln -sf /etc/nginx/sites-available/nixfm-edge /etc/nginx/sites-enabled/nixfm-edge
rm -f /etc/nginx/sites-enabled/default
nginx -t

install -m 0755 "${EDGE_DIR}/edge-cities-sync.sh" /usr/local/bin/edge-cities-sync.sh
install -m 0755 "${EDGE_DIR}/nixfm-edge-ctl" /usr/local/bin/nixfm-edge-ctl
install -m 0755 "${EDGE_DIR}/standby-feed.sh" /usr/local/bin/standby-feed.sh
install -m 0644 "${EDGE_DIR}/nixfm-edge-standby.service" /etc/systemd/system/nixfm-edge-standby.service
install -m 0644 "${EDGE_DIR}/nixfm-edge-cities.service" /etc/systemd/system/nixfm-edge-cities.service
install -m 0644 "${EDGE_DIR}/nixfm-edge-cities.timer" /etc/systemd/system/nixfm-edge-cities.timer

echo "==> [6/6] Starting Broadcast Edge services & verifying health"
systemctl daemon-reload
systemctl enable icecast2 nginx nixfm-edge-standby nixfm-edge-cities.timer
systemctl restart icecast2 nginx nixfm-edge-standby
systemctl start nixfm-edge-cities.timer
/usr/local/bin/edge-cities-sync.sh || true
sleep 2
/usr/local/bin/nixfm-edge-ctl status
