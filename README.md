# NIX/FM

A 24/7 talk radio station where the hosts, the scripts, the voices, the artwork and the call-in screening all run on local hardware. Nothing in the on-air pipeline calls a paid cloud LLM, TTS or image API.

Listen live at **[NIX/FM](https://nixfm.com/)** or go straight to [Official Omarchy Radio](https://nixfm.com/omarchy). Direct MP3 streams are available for [Channel 1](https://nixfm.com/stream.mp3) and [Channel 2](https://nixfm.com/omarchy.mp3).

<p align="center">
  <img src="docs/screenshots/studio-desktop.png" alt="NIX/FM studio view on desktop: now playing, live listener map, hex performance strip, transcript and the ask dock" width="100%">
</p>

NIX/FM was inspired by [SUB/WAVE](https://www.getsubwave.com/), an open source self-hosted AI radio project. This repo is a separate station with its own cast, show formats and infrastructure.

## Atlanta studio

Channel 1 starts with a Linux story, a tool from the Omarchy catalogue, or a community project. Listeners can ask questions, share projects and vote for a topic. Studio programming uses the existing cast. A busy voice server holds a core host's recording while the queues and music continue. The producer checks dialogue before synthesis and persists hashes of the last 48 recorded talks. The studio excludes a topic for 12 talks and rejects recycled openings, whole lines of seven or more words and exact ten-word passages.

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

### NIX/FM 4 player

The homepage and [Channel 2](https://nixfm.com/?ch=2) use NIX/FM 4. Existing [version 4 links](https://nixfm.com/4) still work. The [previous monitor](https://nixfm.com/new), [classic player](https://nixfm.com/classic) and [Tesla player](https://nixfm.com/tesla) remain available.

The player checks for a stalled decoder every two seconds and uses the existing reconnect delay. A slow program feed leaves audio playing and flags the last good card after 12.5 seconds. Stop cancels retries.

**Find music** searches the 33 countdown tracks and 69 B-sides. Similar tracks ranks by genre, mood and tempo, accounting for half-time and double-time beats. A request plays the full episode locally, then returns to the live Channel 2 feed. The progress bars show the level across the recording. The separate stereo meter measures the playing audio.

The public snapshot in `public/v4/music.json` uses the station's final MP3 masters. Genre and mood are editorial labels based on the catalog's style notes. For replacement masters, measure integrated LUFS with FFmpeg's EBU R128 filter over the whole episode. Decode mono at 22,050 Hz, split the full recording into 80 equal sections and express each RMS value as a percentage of the loudest section. Estimate tempo on the music after the documented DJ intro using librosa onset strength and tempo with a 256-sample hop and 12-second analysis window. BPM estimates carry a tilde. A tempo specified in the station notes takes precedence. Only matching catalog identities receive measurements. Run `bun test src/new-ui.test.ts` after refreshing the snapshot.

### Station features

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
| Bumpers | Music bumpers (12 seconds by default) rotating sequentially through 33 Official Omarchy Radio tracks (cursor persisted in `bumper-index.json`), each with a permanent song-tied album cover | between talks |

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
- **Source-first segment artwork (`src/source-art.ts`).** For GitHub repository segments (including Dev Bait and Omarchy community repos) and external news stories, the artwork engine pulls the repo's real `README.md` hero banner or screenshot (filtering out badges, SVGs, tiny icons, and fenced code blocks, with fallback to custom uploaded GitHub social previews) or the article's sharesheet image (`og:image` / `twitter:image`). Strict SSRF checks and a `>= 480x240` quality floor reject broken or tiny logos, and non-widescreen screenshots are framed uncropped over a subtle blurred backdrop.
- **33 permanent song-tied bumper album covers (`assets/bumper-covers/`).** Each Official Omarchy Radio track (`bumper-cover-01.jpg` through `bumper-cover-33.jpg`) maps 1-to-1 to a permanent custom 1280x720 album cover showing the song title and creator name. Bumper covers are protected from `pruneOldArt()` eviction, synced by `scripts/deploy.sh`, and served at **0s GPU cost**, cutting local MOSS-Image GPU load roughly in half.
- **Local MOSS-Image fallback (`src/segment-art.ts`).** Whenever a segment has no qualifying source graphic (or for station specials, takeovers, street segments, and Larry drop-ins), MOSS-Image-SFT paints a bespoke 16:9 cover on the GPU box in parallel with voice synthesis so it adds no latency.
- **Clickable hero artwork.** Clicking the player's hero graphic opens the featured article, GitHub repository, or Official Omarchy Radio directly in a new tab (layered cleanly below the playback controls), with a source-aware top-right badge (`REPO README HERO`, `ARTICLE PHOTO`, `ALBUM COVER`, or `LOCAL GPU ART`).
- **Writing guards.** Banned phrases, overused-adjective rotation, a time-of-day guard on scripts, and a rule against spoken dollar prices.

### Web app

- **Zero-drop reboot countdown.** During Studio VM maintenance or reboots, the Broadcast Edge serves a live-cities countdown screen (`/edge/maintenance.html`) and an in-page floating countdown banner (across desktop, mobile, and `?tv=1` YouTube/X Live) that shouts out active listener cities while keeping Official Omarchy Radio music playing uninterrupted on `/stream.mp3`.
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

`deploy/multistream/` renders TV mode in headless Chromium under Xvfb from the Broadcast Edge (`/?tv=1` + Edge Icecast `/stream.mp3`), encodes once with FFmpeg, and fans out through a zero-copy UDP tee to YouTube Live and X Live (`nixfm-x-live.service`), with a 2-minute TCP `bytes_acked` watchdog timer (`nixfm-multistream-watchdog.timer`). Because it feeds from the Broadcast Edge, YouTube Live and X Live stay uninterrupted across Studio VM reboots. These units need stream keys and are not required to run the station.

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

    subgraph SVM["Studio VM 130, Debian 13, 12 GiB"]
        PROD[Producer<br/>src/producer.ts]
        SRCART[Source-first art +<br/>33 album covers]
        TTS[Voice server<br/>PocketTTS + Kokoro]
        FF[FFmpeg master<br/>-16 LUFS]
        WEB[Web app and API<br/>Bun :7700]
        LS[Liquidsoap 2.3.2]
    end

    subgraph BEDGE["Broadcast Edge CT 131, Debian 13 LXC, 6 GiB"]
        EIC[Edge Icecast :8000<br/>/stream.mp3 + /standby-live.mp3]
        STBY[Zero-CPU standby loop<br/>6 Omarchy tracks]
        HLS[Two HLS encoders and local origin]
        NGX[nginx :7700<br/>502 -> countdown page]
        CSYNC[Live-cities sync<br/>/edge/status.json]
    end

    subgraph Edge["Tunnel & Multistream"]
        TUN[CT 140 cloudflared]
        CF[Cloudflare]
        MS[Multistream encoder<br/>YT Live + X Live]
    end

    EIC --> HLS --> NGX
    NEWS --> PROD
    UNI --> PROD
    GH --> PROD
    ASKIN --> NGX --> WEB
    WEB -->|priority queue| PROD
    PROD <--> LLM
    PROD --> SRCART
    SRCART -->|fallback| ART
    WEB --> WH
    PROD --> TTS --> FF
    SRCART --> FF
    FF -->|queue dir| WEB
    LS -->|polls /internal/next| WEB
    LS -->|EDGE_ICECAST_HOST| EIC
    STBY -->|fallback-mount| EIC
    HEX --> WEB
    WEB --> CSYNC
    EIC -->|/stream.mp3| TUN
    NGX -->|web + countdown| TUN
    EIC --> MS
    NGX -->|/?tv=1| MS
    TUN --> CF --> L[Listeners]
```

Separating the **Broadcast Edge (`CT 131`)** from the **Studio VM (`VM 130`)** eliminates single-box downtime:

- **Edge audio.** VM 130 sends both audio channels to Icecast on CT 131. Each has a configured standby mount. Check that the standby URL actually decodes before maintenance. A reachable mount alone cannot prove seamless failover.
- **Website never shows a Cloudflare 502.** Edge `nginx` (`CT 131:7700`) proxies `/`, `/api/*`, and `/art/*` to VM 130 while keeping `/stream.mp3` local to Edge Icecast. On `502/503/504` (or when `nixfm-edge-ctl maintenance on` is flipped before a reboot), Edge serves a live-cities countdown screen (`deploy/edge/maintenance.html`) backed by `/edge/status.json` (synced every 20 seconds from live listeners) plus an embedded standby music player that auto-reloads when `/api/health` returns `200`.
- **Two tunnel paths.** Cloudflare Tunnel (`CT 140`) routes `^/stream\.mp3$` straight to `CT 131:8000` and other traffic to `CT 131:7700` on the broadcast origin and both older hosts. The web player uses `/stream.mp3/live.mp3` so nginx can mirror a per-connection timing key to the studio before serving the same Icecast mount. Keep that alias under the `/stream.mp3*` Worker exclusion and outside the tunnel's exact-match rule. Deploy the nginx alias before the player. Hardware players and TV keep the direct path.

### Production domains and recovery

| Address | Purpose |
| :-- | :-- |
| `nixfm.com` | Proxied tunnel CNAME for the public player, streams, shares, clips, feeds, playlists and API |
| `www.nixfm.com` | HTTPS redirect to the same path and query on the apex |
| `live.nixfm.com` | Independent hostname for checking both channels and IPTV during recovery |
| `radio.nixfred.com`, `nixfm.nixfred.com` | Existing bookmarks, hardware radios and clients with the original apex redirect cached |

Use the same proxied tunnel target for the apex and live hostnames. Merge the two entries for each hostname from `deploy/config/cloudflared-ingress.example.json` into the tunnel before its final catch-all. Keep all other ingress rules. Test the live hostname first, including both audio mounts and `/api/health`.

The two configurations in `deploy/cf-edge-guard/` share one Worker source. Supply the account through `CLOUDFLARE_ACCOUNT_ID`.

1. In the nixfm.com zone, compare Worker routes with `direct-routes.json`. Create each missing route with a null script to send audio, video, byte ranges and artwork straight to the tunnel. The legacy events pattern stays reserved. The player polls `/api/now-playing` and `/api/ch2/state`.
2. Deploy `wrangler.toml` for the page guard on the apex and both older hosts. Preserve the older hosts' direct media routes. Keep serving the player there to avoid loops for clients with the original 301 cached.
3. Deploy `site.toml` only for `www.nixfm.com`. It preserves the path and query with a 308. Keep the apex off the custom domain list. Its tunnel CNAME owns routing. The redirect service retains a standby origin for recovery.

Set `NIXFM_PUBLIC_URL` to the public HTTPS origin. The web service uses it for station metadata and shares. The version 4 layout, stylesheet and measured music catalog live together in `public/v4/`. Run `bun test`, then `./scripts/deploy.sh --web-only` for the listener release. Compare the Icecast start times before and after. Check the live player, `/omarchy`, `/4`, `/new`, `/classic`, `/tesla`, `/listen.pls` and `/__edge-maintenance-preview`.

Before each cutover, save DNS records, Worker versions, routes, bindings and tunnel configuration and copy the current web sources. To roll back a release, redeploy the previous Worker version and restore the matching web sources, restarting only `nixfm-web`. Keep the direct DNS route during an application rollback. For an origin incident, check the live hostname and compare the two tunnel entries for each host. Verify both channels before changing any origin routing.

### Playout graph

`radio.liq` builds two layers:

1. **Show lane** (`track_sensitive=true`). A priority queue (listener Q&A) sits in front of the normal queue. Liquidsoap polls `/internal/next-priority` and `/internal/next` on the web app, so a question slides in at the end of the current clip and no host is cut off mid-sentence.
2. **Outer lane** (`track_sensitive=false`). If the show lane runs dry, for example while the GPU is busy, Liquidsoap plays full-length music from a buffer folder and then falls back to bumper files and silence. When a new talk is ready it fades the song out over 2 seconds and returns to the hosts without waiting for the song to end.

Every track start calls `/internal/on-air`, which is how the web app knows what is playing. The output is `%mp3(bitrate=192, samplerate=44100, stereo=true)` pushed to local Icecast and, when `EDGE_ICECAST_HOST` is set, directly to the Broadcast Edge Icecast (`10.0.0.47:8000`). The `/internal/*` routes only answer on loopback.

## What it runs on

| Layer | Technology | Role |
| :-- | :-- | :-- |
| Hypervisor | Proxmox VE | Hosts the Studio VM, Broadcast Edge LXC, GPU container, and tunnel container |
| GPU host | Mini PC with AMD Ryzen AI Max+ 395, Radeon 8060S, 128 GB unified memory | Local LLM, fallback artwork, and transcription. Around 80 GB is available as GPU memory |
| Studio VM (VM 130) | Debian 13, 4 vCPU, 12 GiB RAM, 64 GiB disk | Producer, web, audio playout, speech, maintenance and archive jobs |
| Broadcast Edge (CT 131) | Debian 13 unprivileged LXC, 8 vCPU, 6 GiB RAM, 16 GiB disk | Icecast, nginx, both video encoders and the HLS origin |
| LLM server | Ollama in a container. Primary `qwen3-coder:30b`, fallbacks `gemma3:27b` and `gpt-oss:20b`, embeddings `nomic-embed-text` | Scripts, Q&A answers, memory extraction, call screening |
| Artwork | Source-first README/sharesheet fetcher + 33 cached album covers + MOSS-Image-SFT on ROCm | Real repo/article graphics and 0s-GPU album covers first, local MOSS-Image fallback |
| Speech to text | whisper.cpp on the GPU | Voice call-in transcription |
| Text to speech | Kyutai PocketTTS (21 voices) with Kokoro-82M ONNX fallback, on CPU, served by a small Python HTTP server on loopback | All voices |
| Audio | FFmpeg | Mastering, SFX synthesis, clip and MP4 rendering, zero-CPU Edge standby loop |
| Playout | Liquidsoap 2.3.2 | Queue management, fades, native push to Broadcast Edge Icecast |
| Streaming | Icecast 2 on Broadcast Edge (`CT 131:8000`), mount `/stream.mp3` with `/standby-live.mp3` fallback, MP3 192 kbps 44.1 kHz stereo with ICY metadata | Zero-drop listener stream, up to 500 clients |
| App runtime | Bun (TypeScript) | `src/server.ts` on port 7700 and `src/producer.ts` |
| Voice server runtime | Python with CPU PyTorch, FastAPI deps, `pocket-tts`, `kokoro-onnx`, `onnxruntime` | `src/tts.py` |
| Tunnel | Cloudflare Tunnel (`cloudflared` in CT 140) | Public HTTPS routed to Broadcast Edge (`10.0.0.47`), no inbound ports opened |
| Process manager | systemd | Station units on VM 130, Edge units on CT 131, plus multistream and watchdog timers |
| Storage | Plain files under `/var/lib/nixfm` (queue, priority, clips, art, transcripts, state JSON) | No database |

There is no database. All state is JSON or JSONL on disk, written atomically so a restart mid-write cannot truncate it.

### systemd units

| Unit | What it runs |
| :-- | :-- |
| `icecast2` | Both channels fall back to `/standby-live.mp3`. Keep `/standby.mp3` in the Icecast webroot for emergency file playback only. Nginx maps the public `/standby.mp3` to the live feed. |
| `nixfm-edge-standby` | Zero-CPU `-c:a copy` Official Omarchy Radio standby loop on CT 131 |
| `nixfm-edge-cities.timer` | Syncs live listener cities to `/edge/status.json` every 20 seconds on CT 131 |
| `nginx` (CT 131) | Broadcast Edge reverse proxy on `:7700` with `502/503/504 -> maintenance.html` |
| `nixfm-tts` | Voice server on loopback |
| `nixfm-web` | Web app and API |
| `nixfm-producer` | The show producer |
| `nixfm-radio` | Liquidsoap |
| `nixfm-tunnel` | cloudflared (installed on CT 140 in the live setup) |
| `nixfm-watchdog.timer` | Local liveness check every 60 seconds |
| `nixfm-mem-watchdog.timer` | VM 130 RAM and swap check every 5 minutes (alerts if available RAM < 700 MB or swap > 256 MB) |
| `nixfm-external-watchdog.timer` | Public check every 2 minutes from another machine |
| `nixfm-ch1-hls`, `nixfm-ch2-hls`, `nixfm-hls-server` | Two channels on CT 131, served through nginx from loopback |
| `nixfm-maint-batch.timer` | Twice-daily reviews using VM 130's own air log |
| `nixfm-archive-media.timer` | Archive aired media every ten minutes from VM 130 |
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
  segment-art.ts           Per-segment artwork engine and permanent bumper cover cache
  source-art.ts            Source-first GitHub README hero and article og:image fetcher
  sfx-library.ts, takeover-sfx.ts                Procedural sound effects
  clip-engine.ts           Clips, audiograms and teaser MP4s
  listener-geo.ts          Privacy-first listener map
  youtube-chat-bridge.ts   YouTube live chat to Q&A
  tts.py                   PocketTTS and Kokoro voice server
assets/
  bumper-covers/           33 permanent custom 1280x720 album covers for Official Omarchy Radio
public/                    Web UI (v2 studio, clickable artwork, countdown banner, widget, manifest)
deploy/
  edge/                    Broadcast Edge (CT 131): nginx config, maintenance.html, standby loop, nixfm-edge-ctl, VM 130 RAM watchdog
  systemd/                 Station units and user timers
  config/                  Icecast template, env example, ingress example, TTS requirements, Larry-feed allowlist
  multistream/             Optional YouTube and X Live relay and chat bridge
scripts/
  bootstrap-vm.sh          Rebuilds the Studio VM from a fresh Debian 13 (packages, TTS, hot-RAM udev, watchdogs, album covers)
  bootstrap-edge.sh        Rebuilds the Broadcast Edge LXC from a fresh Debian 13 (Icecast2 standby failover, nginx countdown, city sync)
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
| Core | `NIXFM_PORT`, `NIXFM_STATE_DIR`, `NIXFM_MUSIC_DIR`, `NIXFM_PUBLIC_URL`, `NIXFM_WEB_URL`, `BIND_HOST`, `ICECAST_URL`, `EDGE_ICECAST_HOST` |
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
./scripts/deploy.sh --studio-only # Atlanta programming, voice safeguards and the player
```

Run the studio deployment between voice renders. It installs the settings in `deploy/config/studio.env.example` via a systemd drop-in for the producer and web service. It preserves the main environment, refuses to replace customized overrides and checks that the Icecast start times stay unchanged. To revert the format, move only the two `30-studio.conf` overrides out of their service directories, reload systemd and restart the producer and web service. Archived recordings, listener questions and the separate music channel stay in place.

The script type-checks the main modules with `bun build`, records the Icecast stream start time before and after, syncs files with rsync, publishes a scrubbed list of recent commit subjects for the Mirror segment, restarts the services, and triggers a RAG refresh. Because Icecast and Liquidsoap are left alone by default, a normal deploy does not drop listeners.

Unit tests run with `bun test`.

## Reliability and monitoring

- **Broadcast Edge failover (CT 131).** The maintenance command shows a countdown. Check both audio sources, the standby mount and the active HLS sequence numbers before and after any intervention.
- **RAM and swap watchdog** (`nixfm-mem-watchdog.timer`, every 5 minutes on VM 130). Logs a warning if available RAM falls below 700 MB or swap exceeds 256 MB. Hot-plug memory (`numa=1`, `hotplug=memory`, udev auto-online) lets RAM expand live without rebooting.
- **Local watchdog** (`nixfm-watchdog.timer`, every 60 seconds). Requires consecutive failures before restarting a service and enforces a 5-minute restart cooldown per service.
- **External watchdog** (every 2 minutes, from a different machine). Checks that `/api/health` reports `on-air` and that `/stream.mp3` returns at least 16 KB in 3 seconds. After three failures in a row it triggers the local watchdog over SSH, or starts the VM if it is stopped.
- **Systemd restarts.** Units use `Restart=always`.
- **Disk guard.** The clip store has a size cap, and the VM has disk-usage thresholds in the watchdog.
- **Backups.** VM 130 writes transcripts hourly and media every ten minutes to a dedicated NAS export. The archive checks bytes before pruning older local copies. The separate cloud mirror runs on the NAS.
- **Rebuild.** `scripts/bootstrap-vm.sh` reinstalls packages, Bun, the Python voice environment and the systemd units on a fresh Debian 13 VM.
- **Health endpoint.** `/api/health` returns status, listener count, current segment type and RAG chunk count.

### Station jobs

Use system units on the station guests. The public audio services do not mount remote storage. A NAS outage must only affect backup and metadata jobs.

1. On the studio VM, stage the matching `src`, `data`, maintenance, archive and activity scripts plus the metadata allowlist in `/opt/nixfm/ops`. Include the JSON catalogs used by the renderer. Install Bun, FFmpeg, rsync, NFS tools and vmtouch on this guest.
2. Export only the station directory and restrict access to the studio VM. Install the matching `mnt-nixfm.mount` from `deploy/systemd`. Use the station-only DNS alias or set `What` in a private mount drop-in. Check the NFS mount and write access as the service account. The pronunciation audit also copies its completed reports there.
3. Configure an SSH alias `nixfm-nas` with its own identity and a pinned host key. Restrict the key on the NAS to the fixed mirror operation (`nixfm-mirror`) and allowlisted commit metadata (`nixfm-titles`, tab-separated project, short hash, ISO time and subject). Reject other requests and disable forwarding.
4. Install the three station services from `deploy/systemd`, the corresponding timer files from its `larry-user` subdirectory, and the maintenance service and timer from `deploy/maint`. Add the `nixfm-pronunciation-audit` service and timer from `deploy/systemd` for local generation at 04:15 Eastern. Install all ten as system units. Keep external monitors read-only for this audit. Verify a local dry run, retire the previous timers and enable each replacement exactly once. The legacy workstation service files are for rollback only.
5. On the broadcast edge install the two HLS scripts, server and matching units from `deploy/multistream`. Use local Chromium, Xvfb, FFmpeg and Bun. Confirm advancing playlists and playable segments from the loopback origin on port 19380 before reloading nginx. Keep the public audio mounts up during the transition.

### Off-air reviews

The maintenance timer on VM 130 runs at 03:30 and 15:30 Eastern. The batch stages up to 160 aired segments once and prepares a sample for each review. The radio route tries L4 first. If the proxy is offline, busy, cooling down or refuses capacity with HTTP 503, the configured CPU worker finishes outstanding reviews from the same sample. Completed GPU findings stay intact. The worker has no dependency on the on-air model server.

The report lists local checks in `cpuReview` and Colab attempts in `telemetry.calls`. Check the top-level `ok` and `summary` for the overall result. A missing runtime, invalid review or missed deadline returns a failure and preserves the previous station report. CPU inference uses three low-priority threads per check. Each check waits for host load at or below the CPU count and 3 GiB of free RAM. When available, vmtouch releases the cached model file after each review. The worker has a 28-minute budget from batch start within a 30-minute service timeout.

Local suggestions require human review. The worker checks repetition counts against sampled transcripts, requires cited text for new fact flags, and filters previously logged titles. For terms already flagged by speech recognition, it shows the observed words for a listening check. The batch never applies corrections to the station.

To provision the optional backup, build [llama.cpp v1.2.0](https://github.com/ggml-org/llama.cpp/tree/7b923e60af99239b876f33c192b736623ab573cf) in the service account's private `NIXFM_MAINT_CPU_DIR` on the batch host. The deployment unit supplies the directory. Removing that setting restores the Colab-only path. For a new empty directory, run these commands from inside it.

```bash
git clone --depth 1 --branch v1.2.0 --single-branch https://github.com/ggml-org/llama.cpp.git llama.cpp
test "$(git -C llama.cpp rev-parse HEAD)" = 7b923e60af99239b876f33c192b736623ab573cf || exit 1
cmake -S llama.cpp -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DGGML_NATIVE=ON -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DGGML_HIP=OFF \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF \
  -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_OPENSSL=OFF
nice -n 10 cmake --build build --target llama-completion --parallel 4
```

Place the [Qwen3.5 4B text GGUF](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf) in that same directory. Verify the file before enabling the service. The combined Ollama vision export has incompatible metadata.

```bash
echo '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4  Qwen3.5-4B-Q4_K_M.gguf' | sha256sum --check -
```

## Run your own

This repo is tuned for one station and one set of machines, so expect to edit it. Hostnames, the cast, the topic deck and several default URLs are specific to this deployment.

1. Create a Debian 13 VM and a GPU or CPU host that can run Ollama. Pull the primary model, a fallback and `nomic-embed-text`.
2. Copy or clone the repo onto the Studio VM and run `sudo bash scripts/bootstrap-vm.sh`. It installs Icecast, Liquidsoap, FFmpeg, cloudflared, Bun, the Python voice stack, Kokoro model files, the 33 album covers, the hot-RAM udev rule, systemd units, and both liveness and RAM watchdogs.
3. Optional (recommended for zero-drop reboots): clone the repo onto a small Debian 13 LXC and run `STUDIO_HOST=<studio-ip> EDGE_HOST=<edge-ip> sudo -E bash scripts/bootstrap-edge.sh` (matching `ICECAST_SOURCE_PASSWORD` / `ICECAST_ADMIN_PASSWORD` from the Studio VM, and setting `EDGE_ICECAST_HOST`, `ICECAST_URL`, and `NIXFM_TUNNEL_IPS` in `/etc/nixfm/env`).
4. Set `OLLAMA_URL` and the other variables in `/etc/nixfm/env`. The in-code default for `OLLAMA_URL` points at the author's own network, so this one must be set.
5. Replace the cast in `src/cast-lore.ts`, the topic sources in `src/sources.ts`, and the public pages indexed in `src/rag.ts`.
6. Put your own music in `NIXFM_MUSIC_DIR` for bumpers and the buffer lane (and pass `STANDBY_SRC_DIR` to `bootstrap-edge.sh`, or let it synthesize a clean ambient standby loop automatically).
7. Start the units, then check `/api/health` and `/stream.mp3`.

Artwork needs an image model server and call-ins need a speech-to-text server. Without them the station still runs, with fewer features.

## Public endpoints

| Path | What it returns |
| :-- | :-- |
| `/`, `/4` | NIX/FM 4 with Channel 1 Talk and Channel 2 Omarchy Radio |
| `/new` | Previous broadcast monitor |
| `/omarchy` | Direct link to Channel 2: 24/7 Official Omarchy Radio Behind the Music (33 to 1 countdown) |
| `/stream.mp3` | Live Channel 1 MP3 stream |
| `/omarchy.mp3` | Live Channel 2 MP3 stream (zero-transcode 24/7 countdown) |
| `/api/ch2/state` | Live Channel 2 countdown state + full 33-track lore & MP4 vault |
| `/api/ch2/track/:num/download.mp4` | Instant download for any of the 33 pre-rendered 1280x720 Behind the Music MP4s |
| `/performance` | Performance cockpit |
| `/library` | Saved segments and clips |
| `/widget` | Embeddable player and ask box |
| `/clip/:id` | Shareable clip page |
| `/feed.xml` | RSS of highlight clips |
| `/api/health` | Status, listeners, current type |
| `/api/now-playing` | Now playing, queue, listeners, geo, odometer, hex metrics |
| `/api/v2/status` | Compact station status for agents |
| `/api/v2/telemetry` | Hex metrics, history and spend estimate |
| `/edge/status.json` | Broadcast Edge maintenance state, countdown epoch, and cached live cities |
| `/edge/maintenance.html` | Broadcast Edge reboot countdown screen with embedded standby music player |
| `/api/v2/cast` | Cast story bible |
| `/api/v2/geo` | Listener geo summary |
| `/llms.txt` | Machine-readable station guide |
