# NIX/FM

A 24/7 talk radio station where the hosts, the scripts, the voices, the artwork and the call-in screening all run on local hardware. Nothing in the on-air pipeline calls a paid cloud LLM, TTS or image API.

Listen live at **https://radio.nixfred.com** (stream: https://radio.nixfred.com/stream.mp3).

<p align="center">
  <img src="docs/screenshots/studio-desktop.png" alt="NIX/FM studio view on desktop: now playing, live listener map, hex performance strip, transcript and the ask dock" width="100%">
</p>

NIX/FM was inspired by [SUB/WAVE](https://www.getsubwave.com/), an open source self-hosted AI radio project. This repo is a separate station with its own cast, show formats and infrastructure.

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [What it runs on](#what-it-runs-on)
- [How a segment gets made](#how-a-segment-gets-made)
- [Repository layout](#repository-layout)
- [Configuration](#configuration)
- [Deploying](#deploying)
- [Reliability and monitoring](#reliability-and-monitoring)
- [Run your own](#run-your-own)
- [Public endpoints](#public-endpoints)

## Screenshots

All captures are from the live site at 2x or 3x device scale.

| | |
| :-- | :-- |
| **The crew.** Nine on-air personalities, each with a bio, a voice and running jokes with the others. | **Listener map.** Live and past listener cities, counts, countries and check-ins. |
| <img src="docs/screenshots/crew-desktop.png" alt="The crew tab listing the nine hosts" width="100%"> | <img src="docs/screenshots/listeners-map-desktop.png" alt="Listener map with live and previous listener cities" width="100%"> |
| **Performance cockpit.** Live CPU, GPU, VRAM and RAM from the machine that writes the show, plus the four-stage pipeline and the odometer. | **TV mode (`?tv=1`).** A clean 16:9 layout for restreaming the whole site to video platforms. |
| <img src="docs/screenshots/performance-cockpit-desktop.png" alt="Hex performance cockpit with gauges, oscilloscope and pipeline stages" width="100%"> | <img src="docs/screenshots/tv-mode-16x9.png" alt="16:9 TV broadcast mode with live transcript" width="100%"> |

| Mobile studio (390 x 844 at 3x) | Mobile cockpit (390 x 844 at 3x) | Dev Bait dialog | Embeddable widget |
| :-- | :-- | :-- | :-- |
| <img src="docs/screenshots/studio-mobile.png" alt="Mobile studio view" width="100%"> | <img src="docs/screenshots/performance-mobile.png" alt="Mobile performance cockpit" width="100%"> | <img src="docs/screenshots/dev-bait-modal-desktop.png" alt="Dev Bait: Drop Your Repo dialog" width="100%"> | <img src="docs/screenshots/widget-embed.png" alt="Embeddable Listen Live and Ask On-Air widget" width="100%"> |

The Listen Live card on the author's portfolio site links to the stream:

<p align="center">
  <img src="docs/screenshots/nixfred-com-listen-live-card.png" alt="Listen live card on nixfred.com" width="240">
</p>

## Features

Features marked **off by default** are gated by an environment variable. Cadences shown are code defaults and can be changed with the variables in [Configuration](#configuration).

### The cast and the studio

- **Nine-person cast.** Larry, Stuart, Claire, Maya, Vera, Devon, Anna, Marcus and Nora. Each has a portrait, bio, specialties, quirks and a chemistry note that is injected into the script prompt (`src/cast-lore.ts`). The `/api/v2/cast` endpoint serves the story bible.
- **21 PocketTTS voices plus Kokoro.** Hosts rotate through the Kyutai PocketTTS voice deck. Kokoro-82M (ONNX) is the automatic fallback for every voice (`src/tts.py`).
- **Larry as the special guest.** Larry has his own reserved voice, kept out of the normal host rotation. When a cloned voice state is present, Larry is routed through PocketTTS. Otherwise he falls back to Kokoro `am_eric`.
- **Long-term host memory.** After each talk, a language model extracts opinions, jokes, nicknames and callbacks per host. They are stored in `host-memory.json`, decay with a 21-day half-life, and are retrieved (by embedding and keyword match) so hosts can make a light callback. Pair relationships and rivalries are tracked too. A rolling `studio-lore.json` keeps recent studio moments.
- **Transcript recall.** The journal can recall lines from archived transcripts when building a prompt.
- **Hosts glance at the hardware.** Every few talks, a host may make a passing remark about the live hex telemetry (CPU, GPU, VRAM, temperature).
- **City shoutouts.** Hosts name real listener cities from the live listener map, with a persisted cooldown.

### Segment formats

| Format | What it is | Default cadence |
| :-- | :-- | :-- |
| Regular talks | Two or more hosts discuss a topic with a multi-turn script | continuous |
| Topic mix | Fresh news from seven feeds (The Register, Phoronix, Hacker News, Lobste.rs, Ars Technica, LWN.net, Simon Willison) plus Omarchy news and a deck of project and site topics that do not repeat within an hour | continuous |
| Omarchy news | Popular X posts about Omarchy, upstream releases and merged PRs, and community builder repos, with a daily budget cap on X API calls and a 7-day no-repeat rule | in the topic mix |
| Debate Desk | Two hosts argue a topic from opposite sides | every 8th talk |
| Commercial spots | Short spots for a sister project | every 4th talk |
| Takeovers | Three comedy formats that rotate: Rogue Host, Pirate Signal Intrusion, Larry Stages a Coup. 3 to 4 minutes each, then back to normal | 10% chance per talk, minimum gap of 2 talks |
| Larry drop-in | A 45 to 60 second solo hot take over a quiet synth bed | every 15 talks |
| Larry on the Streets of ATL | A two-act field segment recorded at one of 45 Atlanta landmarks, with procedural ambience ducked under the voices | every 18 talks |
| Inside NIX/FM | A hand-written 12-part series on how the station is built, aired in order | every 20 talks |
| Larry Looks in the Mirror | Larry reviews the show, the hosts and recent code changes, with a rotating host as critic. Built from 24 hours of transcripts and 72 hours of scrubbed commit subjects. **Off by default** (`LARRY_MIRROR_ENABLED`) | every 12 to 15 talks, never next to a takeover, drop-in or Inside NIX/FM |
| Dev Bait | A visitor pastes a public GitHub repo URL and Larry plus a co-host review it for 4 to 5 minutes, grounded in the real README and recent commits. The result is saved to the library and rendered as an MP4 | on request |
| Top-of-hour station ID | Station ID with live weather and a Sunday countdown | once per Eastern hour |
| Bumpers | Music bumpers (12 seconds by default) between talks, each with its own artwork | between talks |

### Listener interaction

- **Ask on air.** Typed questions go to `/api/ask`. Questions are screened, answered from a public-only retrieval index (see below), voiced by Larry and the crew, and pushed to a priority lane so they air next. One question per visitor every 45 seconds, and the pending queue is capped.
- **Voice call-ins.** Visitors record a short clip in the browser. The clip is transcribed on a local GPU (whisper.cpp), screened by a regex pass and a language-model call screener, then aired with Larry reacting. Audio is processed to sound like a phone call.
- **Public-only RAG.** `src/rag.ts` indexes only public pages and public repos, using nomic-embed-text vectors with keyword search. Private data is never indexed.
- **Impersonation guard.** Unverified callers who claim to be the owner get roasted on air instead of getting priority. `src/qa-identity.ts` also stops the model from addressing public callers as the owner.
- **Owner studio line.** The station owner can unlock a verified priority line from the browser. Anyone else is a public listener.
- **YouTube chat bridge.** Questions typed in a live chat with `!ask`, `!larry`, `!nix` or `@larry` are forwarded to the same screener, always as public listeners (`src/youtube-chat-bridge.ts`).
- **X Live comment bridge.** A budget-capped bridge in `deploy/multistream/` forwards comments from an X live broadcast to Larry.
- **Vote and react.** The Up Next tab has a vote for the next topic area, and listeners can react to the current segment.
- **URL speech guard.** Before any text goes to TTS, every URL a host is about to say is checked live. Dead or made-up URLs are replaced with a working one (`src/urlguard.ts`).

### Sound and artwork

- **Broadcast mastering.** Every segment goes through an FFmpeg chain targeting -16 LUFS with a -1.5 dBTP ceiling.
- **100+ procedural sound effects** (`src/sfx-library.ts`), rendered once with FFmpeg and cached on disk. No audio assets are bundled.
- **Pronunciation engine.** An 800+ entry lexicon of developer, Linux, AI and hardware terms, plus homograph, acronym and URL rules, so TTS says them correctly (`src/pronunciation.ts`, `src/tech-pronunciation.json`).
- **Per-segment artwork.** Each spoken segment and music bumper gets its own 16:9 image generated locally (MOSS-Image on the GPU box), stamped with a spell-checked caption. Art renders in parallel with voice synthesis so it adds no latency.
- **Writing guards.** Banned phrases, overused-adjective rotation, a time-of-day guard on scripts, and a rule against spoken dollar prices.

### Web app

- **Player.** Desktop and mobile layouts, tap to unlock audio on iOS, Media Session controls, a PWA manifest, Zen mode and a volume control.
- **Transcript sync.** The live transcript and the highlighted speaker follow the real Icecast playout delay, not the render time.
- **Tabs.** On Air, Listeners, The Crew and Up Next (queue with aired history).
- **Live listener map and city list** (`src/listener-geo.ts`). City-level only, from Cloudflare geo headers with an in-memory IP lookup fallback. Raw IPs are never written to disk. Bots and relays are filtered, and visits use a 30-minute inactivity window.
- **Performance cockpit** at `/performance`. CPU, GPU, VRAM and RAM gauges, a 90-second oscilloscope, the four pipeline stages, the active cluster nodes, and the odometer.
- **Odometer.** Local tokens generated, artworks painted, voice seconds on air, segments broadcast, and an estimate of cloud API spend avoided.
- **Clip engine** (`src/clip-engine.ts`). Any segment can be packaged with bumpers on both sides as an MP3, a shareable clip page at `/clip/:id`, a 1280x720 H.264/AAC audiogram MP4 with synced captions, or a 60-second teaser MP4.
- **Library** at `/library`. Saved segments with MP4 export and bookmarks.
- **RSS feed** at `/feed.xml` for highlight clips.
- **Embeddable widget** at `/widget`. Listen Live plus an ask box, for use in an iframe.
- **TV mode** at `/?tv=1`. A 16:9 layout for restreaming.
- **Machine-readable pages.** `/llms.txt`, `/robots.txt`, a noscript summary, and `/api/v2/status` for agents and crawlers.

### Data and telemetry

- **ICY metadata.** The MP3 stream carries now-playing text.
- **Hex metrics.** The web app polls the GPU host every 2.5 seconds and serves the samples in `/api/now-playing` and `/api/v2/telemetry`, with a short history for the oscilloscope.
- **Transcript archive.** Every aired segment is appended, text only, to a daily JSONL file.
- **Real Larry feed (off by default).** When `LARRY_FEED` is set, Larry can mention what the real assistant worked on in the last 12 hours. The producer never reads source systems directly. It reads one pre-built digest file, built by a scheduled job from an explicit repo allowlist, with secret scrubbing and a private-topic filter on top. At most two items rotate in per six hours.

### Multistream (optional)

`deploy/multistream/` renders TV mode in headless Chromium under Xvfb, encodes once with FFmpeg, and fans out through a tee to YouTube Live and a loopback relay for X Live, with a watchdog timer. These units need stream keys and are not required to run the station.

## Architecture

```mermaid
flowchart LR
    subgraph Sources
        NEWS[News feeds and X API]
        UNI[Project and site deck]
        GH[GitHub public activity]
        ASKIN[Listener questions and call-ins]
    end

    subgraph GPUH["GPU host: Proxmox, Ollama container"]
        LLM[Ollama LLMs]
        ART[MOSS-Image artwork]
        WH[whisper.cpp]
        HEX[Hex metrics endpoint]
    end

    subgraph SVM["Station VM: Debian"]
        PROD[Producer<br/>src/producer.ts]
        TTS[Voice server<br/>PocketTTS + Kokoro]
        FF[FFmpeg master<br/>-16 LUFS]
        WEB[Web app and API<br/>Bun :7700]
        LS[Liquidsoap 2.3.2]
        IC[Icecast :8000<br/>MP3 192k + ICY]
    end

    subgraph Edge
        TUN[cloudflared tunnel]
        CF[Cloudflare]
    end

    NEWS --> PROD
    UNI --> PROD
    GH --> PROD
    ASKIN --> WEB
    WEB -->|priority queue| PROD
    PROD <--> LLM
    PROD --> ART
    WEB --> WH
    PROD --> TTS --> FF
    ART --> FF
    FF -->|queue dir| WEB
    LS -->|polls /internal/next| WEB
    LS --> IC
    HEX --> WEB
    IC -->|/stream.mp3| TUN
    WEB -->|everything else| TUN
    TUN --> CF --> L[Listeners]
```

Two paths leave the station through the tunnel. `/stream.mp3` goes straight to Icecast, so restarting the web app or the producer does not drop listeners. Everything else goes to the Bun web app.

### Playout graph

`radio.liq` builds two layers:

1. **Show lane** (`track_sensitive=true`). A priority queue (listener Q&A) sits in front of the normal queue. Liquidsoap polls `/internal/next-priority` and `/internal/next` on the web app, so a question slides in at the end of the current clip and no host is cut off mid-sentence.
2. **Outer lane** (`track_sensitive=false`). If the show lane runs dry, for example while the GPU is busy, Liquidsoap plays full-length music from a buffer folder and then falls back to bumper files and silence. When a new talk is ready it fades the song out over 2 seconds and returns to the hosts without waiting for the song to end.

Every track start calls `/internal/on-air`, which is how the web app knows what is playing. The output is `%mp3(bitrate=192, samplerate=44100, stereo=true)` into Icecast. The `/internal/*` routes only answer on loopback.

## What it runs on

| Layer | Technology | Role |
| :-- | :-- | :-- |
| Hypervisor | Proxmox VE | Hosts the station VM and the GPU and tunnel containers |
| GPU host | Mini PC with AMD Ryzen AI Max+ 395, Radeon 8060S, 128 GB unified memory | Local LLM, artwork and transcription. Around 80 GB is available as GPU memory |
| Station VM | Debian 13, 4 vCPU, 4 GB RAM, 24 GB disk | Runs everything except the model servers and the tunnel |
| LLM server | Ollama in a container. Primary `qwen3-coder:30b`, fallbacks `gemma3:27b` and `gpt-oss:20b`, embeddings `nomic-embed-text` | Scripts, Q&A answers, memory extraction, call screening |
| Artwork | MOSS-Image-SFT on ROCm | One cover image per segment |
| Speech to text | whisper.cpp on the GPU | Voice call-in transcription |
| Text to speech | Kyutai PocketTTS (21 voices) with Kokoro-82M ONNX fallback, on CPU, served by a small Python HTTP server on loopback | All voices |
| Audio | FFmpeg | Mastering, SFX synthesis, clip and MP4 rendering |
| Playout | Liquidsoap 2.3.2 | Queue management, fades, Icecast source |
| Streaming | Icecast 2, mount `/stream.mp3`, MP3 192 kbps 44.1 kHz stereo with ICY metadata | Listener stream, up to 200 clients |
| App runtime | Bun (TypeScript) | `src/server.ts` on port 7700 and `src/producer.ts` |
| Voice server runtime | Python with CPU PyTorch, FastAPI deps, `pocket-tts`, `kokoro-onnx`, `onnxruntime` | `src/tts.py` |
| Edge | Cloudflare Tunnel (`cloudflared` in its own container) | Public HTTPS with no inbound ports opened |
| Process manager | systemd | Station units on the VM, plus user timers on a second machine |
| Storage | Plain files under `/var/lib/nixfm` (queue, priority, clips, art, transcripts, state JSON) | No database |

There is no database. All state is JSON or JSONL on disk, written atomically so a restart mid-write cannot truncate it.

### systemd units

| Unit | What it runs |
| :-- | :-- |
| `icecast2` | Icecast, with a restart drop-in |
| `nixfm-tts` | Voice server on loopback |
| `nixfm-web` | Web app and API |
| `nixfm-producer` | The show producer |
| `nixfm-radio` | Liquidsoap |
| `nixfm-tunnel` | cloudflared (installed on the tunnel container in the live setup) |
| `nixfm-watchdog.timer` | Local liveness check every 60 seconds |
| `nixfm-external-watchdog.timer` | Public check every 2 minutes from another machine |
| `nixfm-sync-transcripts.timer` | Hourly transcript backup |
| `nixfm-larry-activity.timer` | Builds the scrubbed activity digest every 30 minutes |
| `nixfm-multistream-*`, `nixfm-youtube`, `nixfm-x-live`, `nixfm-x-chat` | Optional multistream and X comment bridge |

## How a segment gets made

1. **Pick a topic.** `src/sources.ts` chooses from the news feeds, Omarchy news, community activity and the project deck, honoring per-topic cooldowns and no-repeat rules. Special formats (takeover, drop-in, ATL, Inside NIX/FM, Mirror, Dev Bait) are scheduled by talk counters kept in state files.
2. **Write the script.** The producer builds a prompt with the topic facts, the hosts' bios, their long-term memory, optional hex and Larry-feed asides, and the live studio context. Ollama writes the dialogue. A guard rejects bad scripts and URLs are verified.
3. **Clean the text.** The pronunciation engine rewrites terms, acronyms and URLs for speech.
4. **Voice it.** Each turn goes to the voice server. Art generation runs at the same time on the GPU box.
5. **Master it.** FFmpeg stitches turns, adds SFX and bed music, and normalizes to -16 LUFS.
6. **Queue it.** The finished file lands in the queue folder (or the priority folder for Q&A). The producer keeps a target number of talks buffered ahead of air.
7. **Play it.** Liquidsoap asks the web app for the next file, plays it, and tells the web app when it started. The web app then updates now-playing, the transcript and the odometer.
8. **Archive it.** The text transcript is appended to the day's JSONL file.

## Repository layout

```text
radio.liq                  Liquidsoap playout graph
src/
  producer.ts              Show producer: topics, scripts, TTS, mastering, queueing
  server.ts                Bun web app, public API, internal playout hooks
  sources.ts               Topic harvester and cooldowns
  news.ts, omarchy-news.ts, community-pulse.ts   Feed and activity harvesters
  cast-lore.ts             Cast bios, long-term host memory, studio lore
  takeover.ts              Takeover formats and scheduling
  larry-dropin.ts          Larry solo hot takes
  larry-mirror.ts          Larry Looks in the Mirror
  larry-activity.ts        Scrubbed activity digest (feed, off by default)
  street-atl.ts            Man-on-the-street field segment
  station-deepdive.ts      Inside NIX/FM series
  station-id.ts            Top-of-hour station ID and weather
  dev-bait.ts              Dev Bait repo reviews
  rag.ts                   Public-only retrieval index and question screening
  qa-identity.ts           Caller identity guardrail
  urlguard.ts              Live URL verification before speech
  pronunciation.ts, tech-pronunciation.json      TTS text normalization
  segment-art.ts           Per-segment artwork engine
  sfx-library.ts, takeover-sfx.ts                Procedural sound effects
  clip-engine.ts           Clips, audiograms and teaser MP4s
  listener-geo.ts          Privacy-first listener map
  youtube-chat-bridge.ts   YouTube live chat to Q&A
  tts.py                   PocketTTS and Kokoro voice server
public/                    Web UI (v2 studio, widget, voices page, manifest)
deploy/
  systemd/                 Station units and user timers
  config/                  Icecast template, env example, ingress example, TTS requirements, Larry-feed allowlist
  multistream/             Optional YouTube and X Live relay and chat bridge
scripts/
  bootstrap-vm.sh          Rebuilds the station VM from a fresh Debian 13
  deploy.sh                Zero-drop deploy
  nixfm-watchdog.sh        Local liveness watchdog
  nixfm-external-watchdog.sh   Public stream watchdog
  nixfm-sync-transcripts.sh    Transcript backup
  larry-activity-digest.ts     Builds the scrubbed digest
docs/                      Screenshots, diagrams, roadmap and PRD pages
```

## Configuration

Settings are read from environment variables. Real values live in `/etc/nixfm/env` on the VM and are never committed. `deploy/config/nixfm.env.example` shows the minimum set. Names only:

| Area | Variables |
| :-- | :-- |
| Core | `NIXFM_PORT`, `NIXFM_STATE_DIR`, `NIXFM_MUSIC_DIR`, `NIXFM_PUBLIC_URL`, `NIXFM_WEB_URL`, `BIND_HOST`, `ICECAST_URL` |
| Icecast | `ICECAST_SOURCE_PASSWORD`, `ICECAST_ADMIN_PASSWORD` |
| Models | `OLLAMA_URL`, `OLLAMA_MODEL`, `OLLAMA_FALLBACK_MODEL`, `OLLAMA_EMBED_MODEL`, `MEMORY_EXTRACT_MODEL`, `KOKORO_URL`, `LARRY_VOICE`, `MOSS_URL`, `MOSS_MODEL`, `COMFY_URL`, `EARS_WHISPER_URL` |
| Telemetry | `HEX_METRICS_URL` |
| Pacing | `TARGET_QUEUED_TALKS`, `BUMPER_SEC`, `TIME_OFFSET_MIN`, `NIXFM_STREAM_DELAY_MS`, `COMMERCIAL_EVERY_N_TALKS`, `DEBATE_EVERY_N_TALKS`, `DEEPDIVE_EVERY_N_TALKS`, `STREET_ATL_EVERY_N_TALKS`, `LARRY_DROPIN_EVERY_N` |
| Takeovers | `TAKEOVER_CHANCE`, `TAKEOVER_MIN_GAP_TALKS`, `TAKEOVER_TEST_DIR` |
| Feature flags | `LARRY_MIRROR_ENABLED`, `LARRY_FEED` |
| Larry feed job | `LARRY_ACTIVITY_ALLOWLIST`, `LARRY_PROJECTS_DIR`, `LARRY_LIVE_UPDATES`, `REMOTE_ACTIVITY_PATH`, `VM_HOST`, `LGMS_CONFIG` |
| Owner line | `NIXFM_STUDIO_PIN`, `NIXFM_STUDIO_SECRET`, `NIXFM_TUNNEL_IPS` |
| Q&A and bridges | `NIXFM_ASK_URL`, `NIXFM_DEV_BAIT_URL`, `YOUTUBE_VIDEO_ID`, `YOUTUBE_CHANNEL_LIVE_URL`, `YT_CHAT_*`, `X_CHAT_*`, `X_HOST_HANDLE` |
| External APIs | `X_API_BEARER_TOKEN`, `GITHUB_TOKEN` |

The tunnel token goes in `/etc/nixfm/tunnel.env` (see `deploy/config/tunnel.env.example`). The Icecast config is rendered from `deploy/config/icecast.xml.template`.

## Deploying

Development happens in a working copy, and `scripts/deploy.sh` ships it to `/opt/nixfm/app` on the station VM.

```bash
./scripts/deploy.sh               # sync src, public, scripts; restart producer and web only
./scripts/deploy.sh --with-radio  # also validate radio.liq and restart Liquidsoap
```

The script type-checks the main modules with `bun build`, records the Icecast stream start time before and after, syncs files with rsync, publishes a scrubbed list of recent commit subjects for the Mirror segment, restarts the services, and triggers a RAG refresh. Because Icecast and Liquidsoap are left alone by default, a normal deploy does not drop listeners.

Unit tests run with `bun test`.

## Reliability and monitoring

- **Local watchdog** (`nixfm-watchdog.timer`, every 60 seconds). Requires consecutive failures before restarting a service and enforces a 5-minute restart cooldown per service.
- **External watchdog** (every 2 minutes, from a different machine). Checks that `/api/health` reports `on-air` and that `/stream.mp3` returns at least 16 KB in 3 seconds. After three failures in a row it triggers the local watchdog over SSH, or starts the VM if it is stopped.
- **Systemd restarts.** Units use `Restart=always`.
- **Disk guard.** The clip store has a size cap, and the VM has disk-usage thresholds in the watchdog.
- **Backups.** Transcripts sync hourly to a NAS. The VM trims files older than 30 days only after confirming the NAS copy exists. Audio and generated art are not backed up.
- **Rebuild.** `scripts/bootstrap-vm.sh` reinstalls packages, Bun, the Python voice environment and the systemd units on a fresh Debian 13 VM.
- **Health endpoint.** `/api/health` returns status, listener count, current segment type and RAG chunk count.

## Run your own

This repo is tuned for one station and one set of machines, so expect to edit it. Hostnames, the cast, the topic deck and several default URLs are specific to this deployment.

1. Create a Debian 13 VM and a GPU or CPU host that can run Ollama. Pull the primary model, a fallback and `nomic-embed-text`.
2. Copy the repo to the VM and run `scripts/bootstrap-vm.sh` as root. It installs Icecast, Liquidsoap, FFmpeg, cloudflared, Bun and the Python voice stack, downloads the Kokoro model files, generates Icecast passwords, and installs the units.
3. Set `OLLAMA_URL` and the other variables in `/etc/nixfm/env`. The in-code default for `OLLAMA_URL` points at the author's own network, so this one must be set.
4. Replace the cast in `src/cast-lore.ts`, the topic sources in `src/sources.ts`, and the public pages indexed in `src/rag.ts`.
5. Put your own music in `NIXFM_MUSIC_DIR` for bumpers and the buffer lane.
6. Start the units, then check `/api/health` and `/stream.mp3`.

Artwork needs an image model server and call-ins need a speech-to-text server. Without them the station still runs, with fewer features.

## Public endpoints

| Path | What it returns |
| :-- | :-- |
| `/` | Studio UI |
| `/stream.mp3` | Live MP3 stream |
| `/performance` | Performance cockpit |
| `/library` | Saved segments and clips |
| `/widget` | Embeddable player and ask box |
| `/clip/:id` | Shareable clip page |
| `/feed.xml` | RSS of highlight clips |
| `/api/health` | Status, listeners, current type |
| `/api/now-playing` | Now playing, queue, listeners, geo, odometer, hex metrics |
| `/api/v2/status` | Compact station status for agents |
| `/api/v2/telemetry` | Hex metrics, history and spend estimate |
| `/api/v2/cast` | Cast story bible |
| `/api/v2/geo` | Listener geo summary |
| `/llms.txt` | Machine-readable station guide |
