#!/usr/bin/env bash
# NIX/FM Disaster-Recovery Bootstrap Script (Debian 13 / trixie VM)
# Run as root (or via sudo) on a fresh Debian 13 VM with user `pi`:
#   sudo bash /opt/nixfm/app/scripts/bootstrap-vm.sh
#
# Idempotent: never overwrites existing /etc/nixfm/env or /etc/nixfm/tunnel.env.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/nixfm/app}"
VENV_DIR="/opt/nixfm/venv"
MODELS_DIR="/opt/nixfm/models"
STATE_DIR="/var/lib/nixfm"
ENV_FILE="/etc/nixfm/env"
TUNNEL_ENV="/etc/nixfm/tunnel.env"
RUN_USER="${RUN_USER:-pi}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

if [[ ! -f "${APP_DIR}/package.json" ]]; then
  echo "Expected repo checked out or synced at ${APP_DIR}" >&2
  exit 1
fi

echo "==> [1/7] Installing system packages (Debian 13 trixie)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg jq rsync \
  icecast2 liquidsoap ffmpeg \
  python3 python3-venv python3-pip unzip

echo "==> [2/7] Installing cloudflared from official Cloudflare apt repo"
if ! command -v cloudflared >/dev/null 2>&1; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    | tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update
  apt-get install -y cloudflared
fi

echo "==> [3/7] Installing Bun runtime for user ${RUN_USER}"
if [[ ! -x "/home/${RUN_USER}/.bun/bin/bun" ]]; then
  su - "${RUN_USER}" -c 'curl -fsSL https://bun.sh/install | bash'
fi

echo "==> [4/7] Creating runtime directories"
install -d -o "${RUN_USER}" -g "${RUN_USER}" -m 0755 \
  /opt/nixfm "${MODELS_DIR}" \
  "${STATE_DIR}" "${STATE_DIR}/airing" "${STATE_DIR}/queue" \
  "${STATE_DIR}/priority" "${STATE_DIR}/questions" "${STATE_DIR}/tmp" \
  "${STATE_DIR}/art" "${STATE_DIR}/clips" \
  "${STATE_DIR}/transcripts" "${STATE_DIR}/omarchy-music"
if [[ -d "${APP_DIR}/assets/bumper-covers" ]]; then
  cp -n "${APP_DIR}/assets/bumper-covers/"*.jpg "${STATE_DIR}/art/" 2>/dev/null || true
  chown -R "${RUN_USER}:${RUN_USER}" "${STATE_DIR}/art"
fi
if [[ -d "${APP_DIR}/public/art" ]]; then
  cp -n "${APP_DIR}/public/art/"*.jpg "${STATE_DIR}/art/" 2>/dev/null || true
  chown -R "${RUN_USER}:${RUN_USER}" "${STATE_DIR}/art"
fi
install -d -m 0755 /etc/nixfm

# Auto-online hot-plugged Proxmox RAM DIMMs (requires numa=1 + hotplug=memory on hypervisor)
echo 'SUBSYSTEM=="memory", ACTION=="add", ATTR{state}=="offline", ATTR{state}="online"' \
  > /etc/udev/rules.d/80-hotplug-mem.rules
udevadm control --reload-rules 2>/dev/null || true

echo "==> [5/7] Setting up Python TTS venv (CPU-only PyTorch + PocketTTS + Kokoro-82M ONNX)"
if [[ ! -x "${VENV_DIR}/bin/python" ]]; then
  su - "${RUN_USER}" -c "python3 -m venv ${VENV_DIR}"
fi
su - "${RUN_USER}" -c "${VENV_DIR}/bin/pip install --upgrade pip"
su - "${RUN_USER}" -c "${VENV_DIR}/bin/pip install torch --index-url https://download.pytorch.org/whl/cpu"
su - "${RUN_USER}" -c "${VENV_DIR}/bin/pip install -r ${APP_DIR}/deploy/config/requirements-tts.txt"

if [[ ! -f "${MODELS_DIR}/kokoro-v1.0.onnx" ]]; then
  echo "    Downloading kokoro-v1.0.onnx (~311 MB)..."
  su - "${RUN_USER}" -c "curl -fL -o ${MODELS_DIR}/kokoro-v1.0.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
fi
if [[ ! -f "${MODELS_DIR}/voices-v1.0.bin" ]]; then
  echo "    Downloading voices-v1.0.bin (~27 MB)..."
  su - "${RUN_USER}" -c "curl -fL -o ${MODELS_DIR}/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"
fi

echo "==> [6/7] Rendering /etc/nixfm/env and /etc/icecast2/icecast.xml"
if [[ ! -f "${ENV_FILE}" ]]; then
  SRC_PW="$(openssl rand -hex 16)"
  ADM_PW="$(openssl rand -hex 16)"
  cat > "${ENV_FILE}" <<EOF
ICECAST_SOURCE_PASSWORD=${SRC_PW}
ICECAST_ADMIN_PASSWORD=${ADM_PW}
OLLAMA_URL=http://10.0.0.201:11434
OLLAMA_MODEL=gemma4:26b-a4b-it-qat
OLLAMA_FALLBACK_MODEL=gemma4:31b
NIXFM_MAINT_LLM_URL=http://10.0.0.87:11437/v1
NIXFM_MAINT_LLM_MODEL=colab-high-grunt
KOKORO_URL=http://127.0.0.1:8881
NIXFM_STATE_DIR=${STATE_DIR}
NIXFM_MUSIC_DIR=${STATE_DIR}/omarchy-music
NIXFM_PORT=7700
BUMPER_SEC=12
TARGET_QUEUED_TALKS=6
# Uncomment and set when running Broadcast Edge (scripts/bootstrap-edge.sh):
# EDGE_ICECAST_HOST=10.0.0.47
# ICECAST_URL=http://10.0.0.47:8000
# NIXFM_TUNNEL_IPS=10.0.0.203,10.0.0.47
EOF
  chown root:"${RUN_USER}" "${ENV_FILE}"
  chmod 0640 "${ENV_FILE}"
  echo "    Created ${ENV_FILE} with generated Icecast passwords."
else
  echo "    Keeping existing ${ENV_FILE}."
fi

# shellcheck disable=SC1090
source "${ENV_FILE}"
RELAY_PW="$(openssl rand -hex 16)"
sed \
  -e "s|__ICECAST_SOURCE_PASSWORD__|${ICECAST_SOURCE_PASSWORD}|g" \
  -e "s|__ICECAST_RELAY_PASSWORD__|${RELAY_PW}|g" \
  -e "s|__ICECAST_ADMIN_PASSWORD__|${ICECAST_ADMIN_PASSWORD}|g" \
  "${APP_DIR}/deploy/config/icecast.xml.template" > /etc/icecast2/icecast.xml
chown root:icecast /etc/icecast2/icecast.xml
chmod 0640 /etc/icecast2/icecast.xml

echo "==> [7/7] Installing systemd units & watchdogs"
chmod +x "${APP_DIR}/scripts/nixfm-watchdog.sh" "${APP_DIR}/scripts/nixfm-external-watchdog.sh"
if [[ -f "${APP_DIR}/deploy/edge/nixfm-mem-watchdog.sh" ]]; then
  install -m 0755 "${APP_DIR}/deploy/edge/nixfm-mem-watchdog.sh" /usr/local/bin/nixfm-mem-watchdog.sh
fi
install -d -m 0755 /etc/systemd/system/icecast2.service.d
cp "${APP_DIR}/deploy/systemd/icecast2.service.d/restart.conf" /etc/systemd/system/icecast2.service.d/restart.conf
for unit in \
  nixfm-rgms.service \
  nixfm-tts.service \
  nixfm-web.service \
  nixfm-radio.service \
  nixfm-ch2.service \
  nixfm-producer.service \
  nixfm-tunnel.service \
  nixfm-watchdog.service \
  nixfm-watchdog.timer \
  nixfm-mem-watchdog.service \
  nixfm-mem-watchdog.timer; do
  cp "${APP_DIR}/deploy/systemd/${unit}" "/etc/systemd/system/${unit}"
done

# Validate Liquidsoap config before starting
su - "${RUN_USER}" -c "set -a && source ${ENV_FILE} && set +a && liquidsoap --check ${APP_DIR}/radio.liq"

systemctl daemon-reload
systemctl enable --now icecast2 nixfm-rgms nixfm-tts nixfm-web nixfm-radio nixfm-producer nixfm-watchdog.timer nixfm-mem-watchdog.timer
if [[ -d "${STATE_DIR}/omarchy-ch2" ]]; then
  systemctl enable --now nixfm-ch2
fi

if [[ -f "${TUNNEL_ENV}" ]]; then
  systemctl enable --now nixfm-tunnel
else
  echo ""
  echo "NEXT STEP: Create ${TUNNEL_ENV} (mode 0600) with:"
  echo "  TUNNEL_TOKEN=<your Cloudflare nixfm-radio tunnel token>"
  echo "Then run: sudo systemctl enable --now nixfm-tunnel"
fi

echo ""
echo "Bootstrap complete. Verify local health with:"
echo "  curl -s http://127.0.0.1:7700/api/health"
echo "  curl -s http://127.0.0.1:7710/v1/health | jq ."
echo "  curl -s http://127.0.0.1:8000/status-json.xsl | jq .icestats.source"
