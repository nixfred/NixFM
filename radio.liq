# NIX/FM Talk Radio Liquidsoap Streamer — continuous 192k MP3 stream to Icecast2.
settings.log.stdout.set(true)
settings.log.file.set(false)
settings.server.telnet.set(false)
settings.harbor.bind_addrs.set(["127.0.0.1"])

icecast_pass = environment.get("ICECAST_SOURCE_PASSWORD", default="nixfm-source-pass")
harbor_port = int_of_string(default=8005, environment.get("LIVE_BOOTH_HARBOR_PORT", default="8005"))

def fetch_segment(endpoint) =
  try
    res = http.get("http://127.0.0.1:7700#{endpoint}", timeout=5.0)
    if res.status_code == 200 then
      uri = string.trim("#{res}")
      if uri != "" then
        [request.create(uri)]
      else
        []
      end
    else
      []
    end
  catch err do
    log("fetch_segment(#{endpoint}) error: #{err}")
    []
  end
end

def next_priority() =
  fetch_segment("/internal/next-priority")
end

def next_segment() =
  fetch_segment("/internal/next")
end

def next_buffer_song() =
  fetch_segment("/internal/next-buffer-song")
end

def notify_on_air(m) =
  id = m["nixfm_id"]
  if id != "" then
    thread.run(fun () -> begin
      try
        body = json.stringify({id = id})
        ignore(http.post(
          "http://127.0.0.1:7700/internal/on-air",
          headers=[("Content-Type", "application/json")],
          data=body,
          timeout=3.0
        ))
      catch err do
        log("notify_on_air error: #{err}")
      end
    end)
  end
end

def notify_live_booth(connected) =
  thread.run(fun () -> begin
    try
      body = json.stringify({connected = connected})
      ignore(http.post(
        "http://127.0.0.1:7700/internal/live-booth/harbor",
        headers=[("Content-Type", "application/json")],
        data=body,
        timeout=3.0
      ))
    catch err do
      log("notify_live_booth error: #{err}")
    end
  end)
end

# 0. Priority-0 Fred Live Studio Booth (loopback 127.0.0.1:8005 ONLY — never exposed publicly!).
#    When server.ts FFmpeg bridge connects on GO LIVE, Liquidsoap smoothly fades AI hosts out over 1.2s
#    and pushes Fred's broadcast-mastered voice live to VM 130 + Edge CT 131 + Web + Tesla + YouTube + X!
#    When Fred disconnects, Liquidsoap smoothly fades right back to AI programming with zero stream drop!
live_booth = input.harbor(
  id="live_booth",
  "live-booth",
  port=harbor_port,
  user="source",
  password=icecast_pass,
  buffer=0.8,
  max=3.0,
  timeout=10.0,
  on_connect=fun (_) -> begin
    log("live_booth connected — Fred is LIVE ON AIR!")
    notify_live_booth(true)
  end,
  on_disconnect=fun () -> begin
    log("live_booth disconnected — handing back to Larry & crew")
    notify_live_booth(false)
  end
)

# 1. Inner talk/show lane (track_sensitive=true): NEVER cuts off a host, Q&A, or commercial mid-sentence.
#    Priority Q&As preempt normal_queue cleanly at the exact end of the current clip.
#    Attach notify_on_air ONLY to the merged `shows` fallback (never both child queues!) so a prefetched
#    normal_queue bumper never fires concurrently and overwrites a priority talk on the web player!
priority_queue = request.dynamic.list(id="priority_queue", prefetch=1, retry_delay=1.5, next_priority)
normal_queue = request.dynamic.list(id="normal_queue", prefetch=1, retry_delay=1.5, next_segment)

shows = fallback(track_sensitive=true, [priority_queue, normal_queue])
shows.on_track(notify_on_air)

# 2. Dedicated full-song Official Omarchy Radio buffer lane: plays full songs whenever shows is dry,
#    and the outer track_sensitive=false fallback smoothly fades the song out over 2s and jumps straight
#    back to the next talk/Q&A the instant it finishes rendering (never waits for the song to end!).
buffer_music = request.dynamic.list(id="buffer_music", prefetch=1, retry_delay=2.0, next_buffer_song)
buffer_music.on_track(notify_on_air)

fallback_bumpers = playlist(mode="randomize", reload_mode="watch", "/var/lib/nixfm/fallback")

def fade_into_booth(old, new) =
  s_old = (fade.final(duration=1.2, old) : source)
  s_new = (fade.initial(duration=0.2, new) : source)
  add(normalize=false, [s_old, s_new])
end

def fade_into_show(old, new) =
  s_old = (fade.final(duration=2.0, old) : source)
  s_new = (fade.initial(duration=0.25, new) : source)
  add(normalize=false, [s_old, s_new])
end

def instant_switch(_, new) =
  (new : source)
end

radio = fallback(
  track_sensitive=false,
  transition_length=2.2,
  transitions=[fade_into_booth, fade_into_show, instant_switch, instant_switch, instant_switch],
  [live_booth, shows, buffer_music, fallback_bumpers, blank(duration=2.0)]
)
radio = mksafe(radio)

output.icecast(
  %mp3(bitrate=192, samplerate=44100, stereo=true),
  host="127.0.0.1",
  port=8000,
  password=icecast_pass,
  mount="/stream.mp3",
  name="NIX/FM - 100% Local AI 24/7 Tech Talk Radio",
  description="Larry & the NIX/FM Studio Cast live 24/7 covering Omarchy, local AI, nixfred.com, nixnet.dev, and Official Omarchy Radio bumpers",
  url="https://radio.nixfred.com",
  genre="Tech Talk",
  radio
)

# Optional Broadcast Edge Icecast push (CT 131, e.g. EDGE_ICECAST_HOST=10.0.0.47):
# keeps /stream.mp3 fed on the always-on Edge box with seamless /standby.mp3 fallback during Studio reboots!
edge_host = environment.get("EDGE_ICECAST_HOST", default="")
if edge_host != "" then
  output.icecast(
    %mp3(bitrate=192, samplerate=44100, stereo=true),
    host=edge_host,
    port=8000,
    password=icecast_pass,
    mount="/stream.mp3",
    name="NIX/FM - 100% Local AI 24/7 Tech Talk Radio",
    description="Larry & the NIX/FM Studio Cast live 24/7 covering Omarchy, local AI, nixfred.com, nixnet.dev, and Official Omarchy Radio bumpers",
    url="https://radio.nixfred.com",
    genre="Tech Talk",
    on_error=fun (err) -> begin
      log("edge icecast error (retrying in 2s): #{err}")
      2.0
    end,
    radio
  )
end
