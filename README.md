# NIX/FM (`radio.nixfred.com`)

24/7 local-AI talk radio station for the `nixfred.com` universe, running on a dedicated Proxmox VM (`nixfm`, VM 130) with zero paid LLM/TTS cloud fees, zero open home router ports, and zero-drop deployments.

## Architecture

- **Web Player, API & Playout Coordinator (`src/server.ts`)**: Bun + TypeScript HTTP server on `127.0.0.1:7700`. Serves the desktop/mobile radio UI (`public/index.html`), embeddable widget (`public/widget.html`), voice audition page (`public/voices.html`), live `/api/now-playing`, `/api/health`, `/api/ask` (listener Q&A -> priority lane), and loopback-only `/internal/*` Liquidsoap hooks (public requests with Cloudflare/proxy headers get HTTP `404`).
- **24/7 Show Producer (`src/producer.ts`, `src/sources.ts`, `src/rag.ts`, `src/pronunciation.ts`, `src/urlguard.ts`)**:
  - Generates multi-turn talks, `nixfred.cloud` spots, 12s Official Omarchy Radio bumpers, and priority Larry Q&As using local Ollama models on `hex` (`http://10.0.0.201:11434`, VRAM-smart routing across `qwen3-coder:30b` / `gemma3:27b` / `gpt-oss:20b` + `nomic-embed-text` RAG).
  - Pre-broadcast live URL verification gate (`src/urlguard.ts`) + pronunciation normalization (`src/pronunciation.ts`) + FFmpeg `-16 LUFS` broadcast loudness chain.
  - Maintains `TARGET_QUEUED_TALKS=6` (~20 minutes of pre-rendered buffer).
- **Local CPU Voice Server (`src/tts.py`)**: FastAPI service on `127.0.0.1:8881` running Kyutai PocketTTS (19 rotating male/female hosts) + Kokoro-82M ONNX (`am_eric` reserved exclusively for Special Guest Larry).
- **Broadcaster (`radio.liq`)**: Liquidsoap 2.3.2 two-layer playout graph feeding Icecast2 (`127.0.0.1:8000/stream.mp3`, 192 kbps 44.1 kHz stereo MP3):
  - Inner `shows = fallback(track_sensitive=true, [priority_queue, normal_queue])` so audience Q&As slide into the very next slot without cutting a host mid-sentence.
  - Outer `radio = fallback(track_sensitive=false, [shows, buffer_music, fallback_bumpers, blank])` so if the talk queue ever empties, a full-length Official Omarchy Radio song plays and fades out over 2s the instant a new segment renders.
- **Zero-Drop Public Edge (`nixfm-tunnel.service`)**: Outbound Cloudflare Tunnel (`nixfm-radio`) routing `^/stream\.mp3$` directly to Icecast2 (`127.0.0.1:8000`) and all other paths to `nixfm-web` (`127.0.0.1:7700`). Restarting `nixfm-web` or `nixfm-producer` never drops listeners.
- **3-Layer Always-Online Watchdog**:
  1. `icecast2.service.d/restart.conf` (`Restart=always`, `RestartSec=3`).
  2. Local 60s VM watchdog (`nixfm-watchdog.timer` -> `scripts/nixfm-watchdog.sh`).
  3. External 2-min watchdog on `larry` (`nixfm-external-watchdog.timer` -> `scripts/nixfm-external-watchdog.sh`) that probes public `/api/health` + live MP3 bytes, kicks the VM watchdog over SSH, starts VM 130 via `ssh hex qm start 130` if stopped, and emails Fred via `larry-report` if recovery fails.

---

## Disaster Recovery: Rebuild VM 130 From Scratch

Follow this runbook if Proxmox VM 130 (`nixfm`) dies or needs a clean rebuild. Total rebuild time: ~10 minutes.

### 1. Recreate Proxmox VM 130 on `hex`

VM 130 specs (captured from live `qm config 130`):

- **VMID**: `130`, **Name**: `nixfm`, **OS**: Debian 13 (`trixie`) cloud-init image
- **CPU**: `4` cores (`cpu: host`), **RAM**: `4096` MB (`balloon: 2048`)
- **Disk**: `24G` on `local-lvm` (`scsi0`, `discard=on,iothread=1,ssd=1`, `scsihw: virtio-scsi-single`)
- **Network**: `virtio`, `bridge=vmbr0`, DHCP (or static DHCP lease `10.0.0.46` on MAC `BC:24:11:8D:AD:70`)
- **Boot & Proxmox options**: `onboot: 1`, `agent: enabled=1`, `tags: vip`, `hookscript: local:snippets/vip-oom.sh`, `ciuser: pi`

On `hex` (adjust the Debian 13 cloud image path if needed):

```bash
# Download official Debian 13 genericcloud image if not already cached
curl -fL -o /var/lib/vz/template/iso/debian-13-genericcloud-amd64.qcow2 \
  https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2

qm create 130 --name nixfm --machine q35 --ostype l26 \
  --cores 4 --cpu host --memory 4096 --balloon 2048 \
  --scsihw virtio-scsi-single --net0 virtio=BC:24:11:8D:AD:70,bridge=vmbr0 \
  --serial0 socket --agent enabled=1 --onboot 1 --tags vip

qm importdisk 130 /var/lib/vz/template/iso/debian-13-genericcloud-amd64.qcow2 local-lvm
qm set 130 --scsi0 local-lvm:vm-130-disk-0,discard=on,iothread=1,ssd=1
qm resize 130 scsi0 24G
qm set 130 --boot order=scsi0 --ide2 local-lvm:cloudinit \
  --ciuser pi --ipconfig0 ip=dhcp \
  --sshkeys /root/.ssh/authorized_keys
qm set 130 --hookscript local:snippets/vip-oom.sh
qm start 130
```

Wait ~30s for cloud-init, confirm IP (`10.0.0.46` via DHCP reservation or `qm guest cmd 130 network-get-interfaces`), and verify passwordless `sudo` for `pi`:

```bash
ssh pi@10.0.0.46 'sudo whoami'
```

### 2. Clone or Sync This Repo to `/opt/nixfm/app`

From `larry` (or directly on VM 130 via `git clone`):

```bash
ssh pi@10.0.0.46 'sudo install -d -o pi -g pi /opt/nixfm/app'
rsync -az --exclude '.git' --exclude '__pycache__' \
  /home/pi/nas/Projects/nixfm-radio/ pi@10.0.0.46:/opt/nixfm/app/
```

### 3. Run the Bootstrap Script on VM 130

This installs Debian packages (`icecast2`, `liquidsoap`, `ffmpeg`, `cloudflared`), Bun, the Python CPU-PyTorch + PocketTTS + Kokoro-82M venv, downloads `kokoro-v1.0.onnx` (311 MB) and `voices-v1.0.bin` (27 MB), generates Icecast passwords in `/etc/nixfm/env`, renders `/etc/icecast2/icecast.xml`, installs all systemd units, validates `radio.liq`, and starts the station:

```bash
ssh pi@10.0.0.46 'sudo bash /opt/nixfm/app/scripts/bootstrap-vm.sh'
```

Verify Ollama reachability from VM 130 (confirm `OLLAMA_URL` in `/etc/nixfm/env` points to `hex` CT 300 `http://10.0.0.201:11434` and that `qwen3-coder:30b`, `gemma3:27b`, and `nomic-embed-text` are pulled on Ollama):

```bash
ssh pi@10.0.0.46 'curl -s http://10.0.0.201:11434/api/tags | jq ".models[].name" | head'
```

### 4. Reconnect Cloudflare Tunnel (`radio.nixfred.com`)

1. Retrieve the `nixfm-radio` tunnel token from Cloudflare Zero Trust (`Networks -> Tunnels -> nixfm-radio`, or via Cloudflare API using `CLOUDFLARE_API_TOKEN` from Infisical `/run/agent-secrets/files/env`).
2. Write `/etc/nixfm/tunnel.env` on VM 130 (mode `0600`, owned by `root:root`):

```bash
ssh pi@10.0.0.46 'sudo install -m 0600 /dev/null /etc/nixfm/tunnel.env && sudo tee /etc/nixfm/tunnel.env >/dev/null' <<'EOF'
TUNNEL_TOKEN=<PASTE_CLOUDFLARE_TUNNEL_TOKEN>
EOF
ssh pi@10.0.0.46 'sudo systemctl enable --now nixfm-tunnel'
```

3. Verify the Cloudflare Tunnel ingress rules match `deploy/config/cloudflared-ingress.example.json`:
   - `radio.nixfred.com` + path `^/stream\.mp3$` -> `http://127.0.0.1:8000` (direct to Icecast2 for zero-drop web/producer restarts!)
   - `radio.nixfred.com` (catch-all) -> `http://127.0.0.1:7700` (`nixfm-web`)
   - Catch-all fallback -> `http_status:404`
4. Verify `https://nixfred.com/radio/` redirect in Cloudflare KV `apex-router` (`"/radio": { "mode": "redirect", "target": "https://radio.nixfred.com" }`).

### 5. Re-Enable External Watchdog & Hourly Transcript Sync on `larry` (If Needed)

```bash
install -d -m 0755 ~/.config/systemd/user
cp /home/pi/nas/Projects/nixfm-radio/deploy/systemd/larry-user/nixfm-external-watchdog.{service,timer} \
   /home/pi/nas/Projects/nixfm-radio/deploy/systemd/larry-user/nixfm-sync-transcripts.{service,timer} \
  ~/.config/systemd/user/
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now nixfm-external-watchdog.timer nixfm-sync-transcripts.timer
```

Transcripts are written text-only (zero audio) to `/var/lib/nixfm/transcripts/YYYY-MM-DD.jsonl` on VM 130 and synced hourly (additive, never deleted) to `/home/pi/nas/Backups/nixfm-transcripts/` while VM 130 retains a rolling 30-day buffer.

### 6. Verify Live On-Air Health

```bash
# Local services on VM 130 (all 6 must be active)
ssh pi@10.0.0.46 'systemctl is-active icecast2 nixfm-tts nixfm-web nixfm-radio nixfm-producer nixfm-tunnel nixfm-watchdog.timer'

# Public health & real MP3 audio bytes
curl -fsS https://radio.nixfred.com/api/health | jq .
curl -fsS --max-time 3 https://radio.nixfred.com/stream.mp3 | wc -c   # expect > 40,000 bytes

# Confirm /internal/* is blocked publicly (must return 404)
curl -s -o /dev/null -w "%{http_code}\n" https://radio.nixfred.com/internal/next-priority
```

---

## Day-to-Day Zero-Drop Deploys

Use `scripts/deploy.sh` from `/home/pi/nas/Projects/nixfm-radio`:

```bash
./scripts/deploy.sh               # Syncs src/ + public/ + scripts/, restarts producer + web only (ZERO stream drop)
./scripts/deploy.sh --with-radio  # Only when radio.liq changed (validates with liquidsoap --check first)
```

## Security & Privacy Notes

- **Never commit real secrets**: `/etc/nixfm/env`, `/etc/nixfm/tunnel.env`, and `/etc/icecast2/icecast.xml` live only on VM 130 and are excluded by `.gitignore`.
- **No `tailscale serve`**: Public traffic enters exclusively via the outbound Cloudflare Tunnel; admin access uses Tailscale/LAN SSH directly to VM 130.
- **No open home router ports**: Zero inbound firewall rules needed.
