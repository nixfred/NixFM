<p align="center">
  <img src="docs/assets/hero-banner.svg" alt="NIX/FM — 24/7 Local-AI Talk Radio from the Nix Universe" width="100%">
</p>

<p align="center">
  <a href="https://radio.nixfred.com"><img src="https://img.shields.io/badge/ON%20AIR-radio.nixfred.com-00f5a0?style=for-the-badge&labelColor=070a0d" alt="Listen Live"></a>
  <img src="https://img.shields.io/badge/STREAM-192%20kbps%20MP3-00c4cc?style=for-the-badge&labelColor=070a0d" alt="192 kbps MP3">
  <img src="https://img.shields.io/badge/LLM-100%25%20Local%20Ollama-00f5a0?style=for-the-badge&labelColor=070a0d" alt="Local Ollama">
  <img src="https://img.shields.io/badge/VOICES-PocketTTS%20%2B%20Kokoro-ffb84d?style=for-the-badge&labelColor=070a0d" alt="PocketTTS and Kokoro">
  <img src="https://img.shields.io/badge/HOST-Proxmox%20VM%20130-1b2a36?style=for-the-badge&labelColor=070a0d" alt="Proxmox VM 130">
</p>

# NIX/FM (`radio.nixfred.com`)

**24/7 local-AI talk radio station for the `nixfred.com` universe**, running on a dedicated Proxmox VM (`nixfm`, VM 130) with zero paid LLM/TTS cloud fees, zero open home router ports, zero-drop deployments, priority live audience Q&A with Larry, and full disaster-recovery automation.

---

## Live Broadcast UI (Desktop, Mobile & Embeddable Widget)

<table>
  <tr>
    <td width="68%" valign="top">
      <p align="center"><strong>Desktop Single-Screen Cockpit (1440×900)</strong></p>
      <img src="docs/assets/desktop-ui.png" alt="NIX/FM Desktop Broadcast Cockpit" width="100%">
    </td>
    <td width="32%" valign="top">
      <p align="center"><strong>Mobile App View (390×844)</strong></p>
      <img src="docs/assets/mobile-ui.png" alt="NIX/FM Mobile Radio App" width="100%">
    </td>
  </tr>
</table>

<p align="center">
  <strong>Embeddable Listen Live &amp; Ask-On-Air Widget (<code>https://radio.nixfred.com/widget</code>)</strong><br><br>
  <img src="docs/assets/widget-ui.png" alt="NIX/FM Embeddable Widget" width="520">
</p>

---

## System Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="NIX/FM End-to-End System Architecture" width="100%">
</p>

| Component | Runtime / Location | Port / Target | Role |
| :--- | :--- | :--- | :--- |
| **Web Player & API** (`src/server.ts`) | Bun 1.4.5 on VM 130 | `0.0.0.0:7700` | Desktop/mobile player, `/widget`, `/voices`, `/manifest.json`, `/api/ask`, `/api/now-playing`, public-only RAG (~306 chunks), strict loopback-only `/internal/*` Liquidsoap hooks, text-only JSONL transcript archive |
| **24/7 Show Producer** (`src/producer.ts`) | Bun 1.4.5 on VM 130 | `TARGET_QUEUED_TALKS=6` | Multi-turn talks, 75-min rotating 3-format Comedy Takeovers (`takeover.ts` + `takeover-sfx.ts`), 12s Omarchy bumpers, `nixfred.cloud` spots (every 4th talk), priority Larry Q&A drop-ins, live URL gate (`urlguard.ts`), FFmpeg `-16 LUFS` loudness chain |
| **Local CPU Voice Server** (`src/tts.py`) | FastAPI + CPU PyTorch (`/opt/nixfm/venv`) | `127.0.0.1:8881` | Kyutai PocketTTS (19 rotating male/female hosts) + Kokoro-82M ONNX (`am_eric` at `1.06x` reserved exclusively for Special Guest Larry) |
| **Broadcaster** (`radio.liq`) | Liquidsoap 2.3.2 on VM 130 | `127.0.0.1:8000` | Two-layer priority Q&A + instant-return buffer music playout graph streaming 192 kbps 44.1 kHz stereo MP3 into Icecast2 |
| **Stream Server** (`icecast2`) | Icecast 2.4.4 on VM 130 | `127.0.0.1:8000` & `10.0.0.46:8000` | Direct target of Cloudflare Tunnel `^/stream\.mp3$` (`burst-size` 128 KB, `queue-size` 1 MB, CORS + `Accept-Ranges: none`) for zero-drop web/producer restarts |
| **Public Edge** (`cf-tunnel` CT 140) | `cloudflared` on CT 140 (`10.0.0.203`) | `https://radio.nixfred.com` | Shared NixNet outbound Cloudflare Tunnel (`nixfm-radio`), zero open home router ports, plus 301 redirect from `https://nixfred.com/radio/` via `apex-router` KV |
| **Local LLM & Embeddings** | Ollama on `hex` CT 300 | `http://10.0.0.201:11434` | VRAM-smart model routing (`qwen3-coder:30b`, `gemma3:27b`, `gpt-oss:20b`) + `nomic-embed-text` embeddings |
| **Transcript Archive** | `larry` hourly timer -> ZFS NAS | `/home/pi/nas/Backups/nixfm-transcripts/` | Additive `rsync` of timestamped text-only `YYYY-MM-DD.jsonl` transcripts (zero audio; 30-day rolling buffer on VM 130, forever on NAS) |

---

## Two-Layer Liquidsoap Playout & Priority Q&A Preemption

<p align="center">
  <img src="docs/assets/playout-pipeline.svg" alt="Two-Layer Liquidsoap Playout Graph" width="100%">
</p>

- **Inner `shows` lane (`track_sensitive=true`):** Never interrupts a host mid-sentence. `priority_queue` polls `/internal/next-priority` every 1.5s so submitted listener questions jump ahead of already-prefetched normal shows and slide into the literal very next slot.
- **Outer `radio` lane (`track_sensitive=false`):** If `shows` ever empties during heavy GPU contention on `hex`, Liquidsoap seamlessly drops into `buffer_music` (32 cached full-length Official Omarchy Radio tracks). The exact second a new talk or Q&A renders, Liquidsoap fades the song out over 2.0s (`fade.final`) and returns straight to the hosts without waiting for the song to finish.

---

## 3-Layer Always-Online Watchdog & Self-Healing

<p align="center">
  <img src="docs/assets/watchdog-resilience.svg" alt="3-Layer Always-Online Watchdog Architecture" width="100%">
</p>

---

## Repository Map

```text
nixfm-radio/
├── README.md                          # Architecture + full VM 130 DR rebuild runbook
├── package.json
├── radio.liq                          # Liquidsoap 2.3.2 two-layer playout graph
├── src/
│   ├── server.ts                      # Bun HTTP server, /api/ask, RAG, /internal/*, transcript archive
│   ├── producer.ts                    # 24/7 showrunner, voice deck, 50/50 News+Nix rotation, FFmpeg stitch
│   ├── takeover.ts                    # Recurring 75-min 3-format comedy takeover engine + dedupe + guardrails
│   ├── takeover-sfx.ts                # Procedural FFmpeg broadcast SFX + pirate/system/glitch voice filters
│   ├── sources.ts                     # 50/50 topic engine (Nix Universe + Real News rotation)
│   ├── news.ts                        # Top-3 real news harvester (The Register, Phoronix, Hacker News) + 7d dedupe
│   ├── rag.ts                         # Public-only nomic-embed-text vector + keyword RAG index
│   ├── pronunciation.ts               # Homograph, acronym, URL & 337-term tech lexicon TTS normalizer
│   ├── tech-pronunciation.json        # Data-driven 337-term developer/Linux/AI/infra TTS phonetic lexicon
│   ├── urlguard.ts                    # Pre-broadcast live HTTP + soft-404 URL verification gate
│   └── tts.py                         # FastAPI CPU voice server (PocketTTS + Kokoro-82M ONNX)
├── public/
│   ├── index.html                     # Desktop cockpit + mobile single-screen PWA player & Ask Larry dock
│   ├── widget.html                    # Embeddable Listen Live + Ask On-Air iframe (/widget)
│   ├── voices.html                    # 6-voice studio audition bench (/voices)
│   ├── manifest.json                  # Web App Manifest for mobile Home Screen install
│   └── favicon.svg                    # nixfred hexagon vector mark
├── scripts/
│   ├── bootstrap-vm.sh                # Idempotent Debian 13 ground-up VM 130 rebuild script
│   ├── deploy.sh                      # Zero-drop deploy helper (restarts producer + web only)
│   ├── nixfm-watchdog.sh              # Layer 2 VM 130 60s local liveness watchdog
│   ├── nixfm-external-watchdog.sh     # Layer 3 external 2-min public MP3 watchdog on larry
│   └── nixfm-sync-transcripts.sh      # Hourly additive transcript rsync -> ZFS NAS
├── deploy/
│   ├── systemd/                       # All 10 sanitized systemd units (VM 130 + larry user timers)
│   └── config/                        # Sanitized Icecast, env, tunnel, ingress & Python TTS templates
└── docs/assets/                       # SVG architecture banners/diagrams + live UI screenshots
```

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
# Local services on VM 130 (all 7 units must be active)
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

- **Never commit real secrets**: `/etc/nixfm/env`, `/etc/nixfm/tunnel.env`, and `/etc/icecast2/icecast.xml` live only on VM 130 and are excluded by `.gitignore`. Every commit is scanned with `gitleaks`.
- **No `tailscale serve`**: Public traffic enters exclusively via the outbound Cloudflare Tunnel; admin access uses Tailscale/LAN SSH directly to VM 130.
- **No open home router ports**: Zero inbound firewall rules needed.
