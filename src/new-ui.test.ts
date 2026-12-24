import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicOrigin, stationLink, stationOrigin, stationPage } from './station-links.ts';

describe('station URLs', () => {
  test('song links resolve only to measured catalog entries, without starting a request', () => {
    const layout = readFileSync(join(import.meta.dir, '../public/v4/layout.html'), 'utf8');
    const records = JSON.parse(readFileSync(join(import.meta.dir, '../public/v4/music.json'), 'utf8'));
    const code = layout.slice(layout.indexOf('function sharedSongCode('), layout.indexOf('function resetSearch('));
    const select = new Function('records', '$', 'openCh2SpinModal', code + '\nopenSharedSong();');
    const opened: string[] = [];
    const visit = (href: string) => select(records, () => ({href}), ({songCode}: {songCode: string}) => opened.push(songCode));
    for (const path of ['/', '/omarchy', '/omarchy/0', '/omarchy/bside/99', '/omarchy/1/other']) visit(publicOrigin + path);
    expect(opened).toEqual([]);
    for (const [key] of Object.entries(records)) {
      const num = Number(key.slice(1));
      const bside = key.startsWith('b');
      visit(stationPage(true, bside ? null : num, bside ? num : null));
      expect(opened.pop()).toBe((bside ? 'B' : '#') + String(num).padStart(2, '0'));
    }
  });

  test('old links keep deep paths, query parameters and fragments', () => {
    for (const host of ['radio.nixfred.com', 'nixfm.nixfred.com', 'www.nixfm.com']) {
      expect(stationLink('https://' + host + '/clip/ab-c?at=12#t')).toBe(publicOrigin + '/clip/ab-c?at=12#t');
    }
    for (const other of ['https://radio.nixfred.com.example.org/story', 'https://radio.omarchy.org/a', '/art/photo.jpg']) {
      expect(stationLink(other)).toBe(other);
    }
    expect(stationOrigin()).toBe('https://nixfm.com');
    expect(stationOrigin('https://radio.nixfred.com')).toBe('https://nixfm.com');
    expect(stationOrigin('https://station.example.org/')).toBe('https://station.example.org');
    expect(stationOrigin('bad input')).toBe('https://nixfm.com');
  });

  test('old query links, direct requests and the player share canonical song paths', () => {
    const wall = readFileSync(join(import.meta.dir, '../public/v2/new.html'), 'utf8');
    const code = wall.slice(wall.indexOf('function selectedSong('), wall.indexOf('function openShareSheet('));
    const state = { ch2SpinTrack: null as {kind:string; num:number; title:string} | null, ch2: { now: {track: 13}, bsides: [{bside: 8, title: 'Studio'}] } };
    const { selectedSong, songUrl } = new Function('shareOrigin','state',code + '\nreturn {selectedSong, songUrl};')(publicOrigin, state);
    expect(stationPage(false)).toBe(publicOrigin + '/');
    expect(songUrl(null)).toBe(stationPage(true));
    const selected = selectedSong();
    state.ch2.now = {track: 9};
    expect(songUrl(selected)).toBe(stationPage(true, 13));
    state.ch2SpinTrack = {kind:'bside', num:8, title:'Studio'};
    expect(selectedSong()).toBe(state.ch2.bsides[0]);
    expect(songUrl(selectedSong())).toBe(stationPage(true, null, 8));
    expect(songUrl({kind:'bside',num:8})).toBe(publicOrigin + '/omarchy/bside/8');
    expect(songUrl({kind:'track',num:4})).toBe(publicOrigin + '/omarchy/4');
  });
});

describe('NIX/FM Studio listener preview', () => {
  const page = readFileSync(join(import.meta.dir, '../public/v3.html'), 'utf8');

  test('only the two preview paths serve the standalone page', () => {
    const routes = readFileSync(join(import.meta.dir, './server.ts'), 'utf8');
    expect(routes).toContain("path === '/v3' || path === '/v3/'");
    expect(routes).toContain("Bun.file(join(PUBLIC_DIR, 'v3.html'))");
    expect(routes).toContain("'X-NixFM-UI': 'studio-preview'");
    expect(routes).not.toContain("path.startsWith('/v3");
  });

  test('V3 opens in place and only a standalone page owns a stream', () => {
    const wall = readFileSync(join(import.meta.dir, '../public/v2/new.html'), 'utf8');
    expect(wall.match(/id="v3Btn"/g)).toHaveLength(1);
    expect(wall).toContain("frame.src = '/v3?embed=1'");
    expect(wall).toContain('history.pushState(v3History');
    expect(page).toContain('window.frameElement?.nixfm');
    const embedded = page.split('\nif (host) {')[1]?.split('\n} else {')[0];
    expect(embedded).toContain('host.snapshot()');
    expect(embedded).toContain('host.toggle()');
    expect(embedded).not.toMatch(/audio\.|\b(?:play|stop|refresh|claim)\(/);
    expect(page).toContain("if (host) return;\n  refresh();");
  });

  test('preview uses public feeds, both live mounts and the existing tab handshake', () => {
    for (const path of ['/api/now-playing?ch=1', '/api/ch2/state', '/stream.mp3', '/omarchy.mp3']) {
      expect(page).toContain(path);
    }
    expect(page).toContain('nixfm-audio-owner');
    expect(page).not.toMatch(/\/admin\/|\/internal\/|\/api\/studio|\.innerHTML\s*=|method:\s*['"]POST/i);
    const script = page.match(/<script>([\s\S]+?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    expect(() => new Function(script!)).not.toThrow();
  });
});

describe('NIX/FM 4 default player', () => {
  const routes = readFileSync(join(import.meta.dir, './server.ts'), 'utf8');
  const wall = readFileSync(join(import.meta.dir, '../public/v2/new.html'), 'utf8');
  const fragment = readFileSync(join(import.meta.dir, '../public/v4/layout.html'), 'utf8');
  const script = fragment.match(/<script>([\s\S]+?)<\/script>/)![1];
  const catalog = JSON.parse(readFileSync(join(import.meta.dir, '../public/v4/music.json'), 'utf8'));

  test('only the explicit version alias overrides in-car routing and opts out of indexing', () => {
    expect(routes).toContain("(path === '/4' || path === '/4/') && (req.method === 'GET' || req.method === 'HEAD')");
    expect(routes).toContain("if (!isFourAlias && teslaDecision.redirectTo)");
    expect(routes).toContain("const useFour = isFourAlias || (isStationPage && base === 'new.html')");
    expect(routes).toContain("'X-Robots-Tag': isFourAlias ? 'noindex, follow' : 'all'");
    expect(routes).toContain('isFourAlias ? \'<meta name="robots" content="noindex, follow">\'');
    expect(routes).toContain('const ogUrl = stationPage(wantsCh2, requestedTrackNum, requestedBsideNum)');
    expect(routes).toContain('<link rel="canonical" href="${escMeta(ogUrl)}">');
  });

  test('channel selection stays on the homepage, version alias or previous monitor', () => {
    const fn = wall.slice(wall.indexOf('function channelUrl('), wall.indexOf('function switchChannel('));
    const channelUrl = new Function(fn + '\nreturn channelUrl;')();
    for (const path of ['/', '/index.html', '/omarchy', '/omarchy/1', '/omarchy/bside/33']) {
      expect([channelUrl(path, 1), channelUrl(path, 2)]).toEqual(['/', '/omarchy']);
    }
    for (const path of ['/4', '/4/']) {
      expect([channelUrl(path, 1), channelUrl(path, 2)]).toEqual(['/4', '/4?ch=2']);
    }
    for (const path of ['/new', '/new/omarchy']) {
      expect([channelUrl(path, 1), channelUrl(path, 2)]).toEqual(['/new', '/new?ch=2']);
    }
    expect(wall).toContain("history.replaceState(null, '', channelUrl(location.pathname, ch))");
  });

  test('version 4 retains the original controls and single audio element', () => {
    expect(wall).toContain('duration = Math.round(Number.isFinite(audio.duration) ? audio.duration : four.spinDuration())');
    expect(fragment).not.toMatch(/<audio\b|new Audio\(|\/admin\/|\/internal\/|\.innerHTML\s*=|method:\s*['"]POST/i);
    const ids = Array.from((wall + fragment).matchAll(/\bid="([\w-]+)"/g), m => m[1]);
    for (const [, id] of fragment.matchAll(/\bid="([\w-]+)"/g)) {
      expect(ids.filter(item => item === id)).toHaveLength(1);
    }
    expect(() => new Function(script)).not.toThrow();
  });

  test('measurements identify all 33 countdown and 69 B-side masters without leaking source files', () => {
    expect(Object.keys(catalog)).toHaveLength(102);
    for (const [prefix, file, size] of [['t', 'omarchy-song-lore', 33], ['b', 'omarchy-ch2-bsides-lore', 69]] as const) {
      const { tracks } = JSON.parse(readFileSync(join(import.meta.dir, '../data/' + file + '.json'), 'utf8'));
      expect(tracks).toHaveLength(size);
      for (const { track, bside, title, artist, style } of tracks) {
        const row = catalog[prefix + (track || bside)];
        expect(row).toMatchObject({ title, artist, style });
        expect(Object.keys(row).sort()).toEqual(['artist','bpm','duration','genre','intro','lufs','mood','profile','style','title']);
        expect(row.bpm).toBeGreaterThan(0);
        expect(row.lufs).toBeLessThan(0);
        expect(row.duration).toBeGreaterThan(row.intro);
        expect(row.mood && row.genre).toBeTruthy();
        expect(row.profile).toHaveLength(80);
        expect(Math.min(...row.profile)).toBeGreaterThanOrEqual(0);
        expect(Math.max(...row.profile)).toBe(100);
      }
    }
  });

  function fixture(fetcher = async () => Response.json({ now: { title:'Song' } })) {
    let ms = 0, retries = 0;
    const state = { channel:2, playing:true, connecting:false, userPaused:false, autoplayBlocked:false, reconnectTimer:0 };
    const audio = { currentTime:0, src:'/omarchy.mp3', seeking:false };
    const notice = { hidden:true };
    const monitor = new Function('performance','fetch',script + '\nreturn createFourMonitor;')({ now:() => ms },fetcher)({
      state, audio, notice, isTvMode:false, scheduleReconnect:() => { retries++; state.reconnectTimer = 1; }
    });
    const tick = (delta:number) => { ms += delta; monitor.watchdog(); return retries; };
    return { tick, state, audio, notice, monitor };
  }

  test('silent stalls and hung starts enter one backoff while real progress resets the timer', () => {
    const { tick, audio, state } = fixture();
    expect(tick(10000)).toBe(0);
    audio.currentTime = 10;
    expect(tick(2000)).toBe(0);
    expect(tick(11000)).toBe(1);
    expect(tick(30000)).toBe(1);
    expect(state.reconnectTimer).toBe(1);
    const tuning = fixture();
    tuning.state.playing = false;
    tuning.state.connecting = true;
    expect(tuning.tick(14000)).toBe(0);
    expect(tuning.tick(2000)).toBe(1);
    for (const field of ['userPaused','autoplayBlocked'] as const) {
      const held = fixture();
      held.state[field] = true;
      expect(held.tick(60000)).toBe(0);
    }
  });

  test('a sick metadata feed neither reloads advancing audio nor masks a stale channel', async () => {
    let calls = 0;
    const { tick, monitor, notice, audio } = fixture(async () => {
      calls++;
      if (calls === 1) return new Response('', { status:503 });
      if (calls === 2) return Response.json({ now:{ title:'' } });
      return Response.json({ now:{ title:'Song' }, nowPlaying:{ title:'Show' } });
    });
    expect(await monitor.feed(2,'music')).toBeNull();
    expect(await monitor.feed(2,'music')).toBeNull();
    audio.currentTime = 14;
    expect(tick(14000)).toBe(0);
    expect(notice.hidden).toBe(false);
    await monitor.feed(1,'talk');
    expect(notice.hidden).toBe(false);
    const first = monitor.feed(2,'music');
    expect(await monitor.feed(2,'music')).toBeNull();
    expect((await first).now.title).toBe('Song');
    expect(notice.hidden).toBe(true);
    expect(calls).toBe(4);
  });
});

describe('NIX/FM /new Broadcast Transmission Monitor', () => {
  const html = readFileSync(join(import.meta.dir, '../public/v2/new.html'), 'utf8');
  const indexHtml = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
  const teslaHtml = readFileSync(join(import.meta.dir, '../public/v2/tesla.html'), 'utf8');
  const serverSrc = readFileSync(join(import.meta.dir, './server.ts'), 'utf8');

  test('homepage and Omarchy links use version 4 while keeping explicitly selected players intact', () => {
    expect(serverSrc).toMatch(/const isStationPage =\s*path === '\/' \|\|\s*path === '\/index.html' \|\|\s*\(isOmarchyPath && !isClassicPath && !isNewAlias\)/);
    expect(serverSrc).toContain("path === '/classic'");
    expect(serverSrc).toContain("const useClassicUi = isClassicPath || isPerfPath || isTvCapture || url.searchParams.get('ui') === 'classic';");
    expect(serverSrc).toContain("const uiFile = teslaDecision.serveTesla ? 'tesla.html' : (useClassicUi ? 'index.html' : 'new.html');");
    expect(serverSrc).toContain("readFile(join(PUBLIC_DIR, 'v2', base), 'utf8')");
    expect(serverSrc).toContain("'X-NixFM-UI': useFour ? 'studio-4' : teslaDecision.serveTesla ? 'tesla' : (useClassicUi ? 'classic' : 'broadcast-monitor')");
  });

  test('new.html includes full Share Sheet, NOTE FROM FRED banner, clickable @handles, and Classic button', () => {
    expect(html).toContain('id="shareBackdrop"');
    expect(html).toContain('id="sharePostXBtn"');
    expect(html).toContain('id="shareMp4Btn"');
    expect(html).toContain('id="shareCopyClipBtn"');
    expect(html).toContain('navigator.share');
    expect(html).toContain('NOTE FROM FRED');
    expect(html).toContain('href="/classic"');
    expect(html).toContain('https://x.com/${handle}');
  });

  test('new.html integrates chat-native DEV BAIT! (drop GitHub repo in chat, Ask Larry, or modal + auto-MP4 tracker)', () => {
    expect(html).toContain('id="devBaitOpenBtn"');
    expect(html).toContain('id="devBaitLiveBar"');
    expect(html).toContain('id="devBaitBackdrop"');
    expect(html).toContain('/api/dev-bait');
    expect(html).toContain('/api/dev-bait/status/');
    expect(html).toContain('extractGithubRepoUrl');
    expect(html).toContain('nixfm_devbait_job');
    expect(html).toContain('nixfm_devbait_dl_');
    expect(html).toContain('gh-repo-link');
  });

  test('new.html opens Broadcast Library in a non-interrupting embedded overlay so live stream never drops', () => {
    expect(html).toContain('id="libOverlay"');
    expect(html).toContain('id="libFrame"');
    expect(html).toContain("el.libFrame.src = '/library?embed=1';");
    expect(html).toContain('a[href="/library"]');
    expect(html).toContain('nixfm-lib-clip-play');
    expect(html).toContain('nixfm-lib-clip-stop');
    expect(html).toContain('nixfm-lib-pause-clip');
    expect(html).toContain('nixfm-lib-close');
    expect(html).toContain('resumeLiveAfterLibClip');
  });

  test('new.html opens Hex Performance Cockpit in a non-interrupting embedded overlay so live stream never drops', () => {
    expect(html).toContain('id="perfOverlay"');
    expect(html).toContain('id="perfFrame"');
    expect(html).toContain("el.perfFrame.src = '/performance?embed=1';");
    // Embedded /performance?embed=1 hides its inner .perf-topbar so Hex Perf never renders 2x titles
    expect(indexHtml).toContain('body.perf-embed .perf-topbar');
    expect(indexHtml).toContain("document.body.classList.add('perf-embed');");
    expect(html).toContain('a[href="/performance"]');
    expect(html).toContain('nixfm-perf-close');
    expect(indexHtml).toContain("const isPerfEmbed = new URLSearchParams(location.search).get('embed') === '1';");
    expect(indexHtml).toContain('if (!isTvMode && !isPerfEmbed)');
  });

  test('browser players keep reconnecting through router/503 outages instead of trapping on autoplayBlocked', () => {
    expect(html).toContain("const isPolicyBlock = err?.name === 'NotAllowedError';");
    expect(html).toContain("'RECONNECTING...'");
    expect(html).toContain('armStallWatch');
    expect(indexHtml).toContain("const isPolicyBlock = err?.name === 'NotAllowedError';");
    expect(indexHtml).toContain('scheduleStreamReconnect()');
    expect(teslaHtml).toContain("if (isAuto && err?.name === 'NotAllowedError')");
    expect(teslaHtml).toContain('scheduleReconnect()');
  });

  test('attempts live autoplay on arrival without suspended AudioContext trap and auto-plays on station switch across all UIs', () => {
    expect(html).toContain('autoplay crossorigin="anonymous"');
    expect(html).toContain('if (!fromGesture && !audioCtx) return;');
    expect(html).toContain('armFirstGestureUnlock()');
    expect(html).toContain('armAudioCtxAttach()');
    expect(html).toContain('if (fromUser && (changed || !state.playing))');
    expect(html).toContain('startLiveStream(true, true)');
    expect(indexHtml).toContain('if (!fromGesture && !audioCtx) return;');
    expect(indexHtml).toContain('armAudioCtxAttach()');
    expect(indexHtml).toContain('else if (!opts.skipUrl && !playing)');
    expect(teslaHtml).toContain('if (autoPlayIfPlaying && (changed || !playing)) startStream(true, false);');
  });

  test('shares the exact same CH 1 and CH 2 Icecast streams and live API endpoints', () => {
    for (const endpoint of [
      '/stream.mp3',
      '/omarchy.mp3',
      '/api/now-playing',
      '/api/ch2/state',
      '/api/v2/cast',
      '/api/v2/geo',
      '/api/chat',
      '/api/chat/react',
      '/api/ask',
      '/api/clip',
      '/api/react',
      '/api/vote',
    ]) {
      expect(html).toContain(endpoint);
    }
  });

  test('preserves iOS WebKit audio safety guard, desktop zero-scroll, and mobile vertical scroll override', () => {
    expect(html).toContain('if (isIosWebKit) return;');
    expect(html).toContain('createMediaElementSource(audio)');
    expect(html).toContain('height: 100dvh;');
    expect(html).toContain('@media (max-width: 920px)');
    expect(html).toContain('overflow-y: auto;');
  });

  test('offers one-click toggle to /classic and back, and avoids untrusted innerHTML interpolation', () => {
    expect(html).toContain('href="/classic"');
    expect(indexHtml).toContain('id="newLookReturnBtn"');
    expect(html).toContain('href="/library"');
    expect(html).toContain('href="/tesla"');
    expect(html).not.toContain('chatList.innerHTML');
    expect(html).not.toContain('scriptFeed.innerHTML');
    expect(html).not.toContain('scriptPane.innerHTML');
  });

  test('Grok Build audit hardening: single currentTime-gated stall watch across all UIs, /api/questions studio gate, ffmpeg timeouts, CH2 Lavf subtraction', () => {
    expect(html).toContain('audio.currentTime <= startPos + 0.05');
    expect(indexHtml).toContain('audio.currentTime <= startPos + 0.05');
    expect(indexHtml).toContain('startLiveStream(true);');
    expect(teslaHtml).toContain('audio.currentTime <= startPos + 0.05');
    expect(teslaHtml).toContain('startStream(true, true)');
    expect(serverSrc).toContain("countInternalDirect('/omarchy.mp3')");
    expect(serverSrc).toContain('if (isDirectVerifiedFred(req, peerIp)) {');
    expect(serverSrc).toContain("proc.kill('SIGKILL')".replace('proc', 'p'));
    expect(serverSrc).toContain('Reserve cooldown slot synchronously BEFORE any await');
  });

  test('wires Say-It-Like-Fred, CH 2 Request Spin, 5-Min RAM Rewind Ring, and Public Wall Live Booth Curtain across server + UIs', () => {
    // 1. Say-It-Like-Fred live transcript editor + studio-gated backend API
    expect(html).toContain('id="sayFredBackdrop"');
    expect(html).toContain('appendFredClickableLine');
    expect(html).toContain('/api/studio/pronunciation');
    expect(serverSrc).toContain("path === '/api/studio/pronunciation'");

    // 2. CH 2 Omarchy Request Spin modal + chat !spin + Tesla integration
    expect(html).toContain('id="ch2SpinBackdrop"');
    expect(html).toContain('id="ch2SpinOpenBtn"');
    expect(html).toContain('id="ch2ReturnLiveBtn"');
    expect(html).toContain('/api/ch2/request');
    expect(teslaHtml).toContain('/api/ch2/request');
    expect(serverSrc).toContain("path === '/api/ch2/requests'");
    expect(serverSrc).toContain("path === '/api/ch2/request'");
    expect(serverSrc).toContain('!spin\\s+');

    // 3. 5-Minute RAM Rewind Ring controls across Broadcast Control Wall + Tesla UI
    expect(html).toContain('id="rewindBtn"');
    expect(html).toContain('id="rewindLiveBtn"');
    expect(html).toContain('/api/rewind/stream.mp3?back=');
    expect(teslaHtml).toContain('id="tRewindBtn"');
    expect(teslaHtml).toContain('/api/rewind/stream.mp3?back=');
    expect(serverSrc).toContain("path === '/api/rewind/status'");
    expect(serverSrc).toContain("path === '/api/rewind/stream.mp3'");

    // 4. Public Wall Live Booth Curtain (3-2-1 countdown + delayed booth camera on CH 01)
    expect(html).toContain('id="lbCurtain"');
    expect(html).toContain('id="lbWallCam"');
    expect(html).toContain('/api/live-booth/cam.mjpg?mode=web');
    expect(html).toContain('renderLiveBoothCurtain');

    // 5. Dev Bait Hall of Fame has a single unique DOM id (no duplicate #dbHofWrap in Share Sheet)
    expect((html.match(/id="dbHofWrap"/g) || []).length).toBe(1);
  });

  test('station restarts ignore staged files and a five-minute rewind crosses more than six cuts', async () => {
    // Exercise the station's actual startup blocks with a fake filesystem. No listeners,
    // external services, system clock changes, or writes to the station state directory.
    const startup = (from: string, until: string) => {
      const start = serverSrc.indexOf(from);
      const end = serverSrc.indexOf(until, start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return serverSrc.slice(start, end);
    };
    const script = new Bun.Transpiler({loader: 'ts'}).transformSync([
      startup('const MAX_PLAYOUT_MS', '// Both sides of a handoff'),
      startup('// In Atlanta AIRING_DIR', 'const clipEngine ='),
      startup('const NOW_AIRING_FILE', 'const history:'),
    ].join('\n'));
    const exercise = new Function('readFile','archiveTranscript','join','stat','readdir',
      'return (async () => { const isStudioFormat=()=>true, lineNine=null, isPolar=()=>false,' +
      'STATE_DIR="test", AIRING_DIR="staged", console={log(){}}; let current={};\n' +
      script + '\nreturn {recordAiringTimeline,getListenerHeardState}; })()');
    const saved = {segment:{id:'talk',durationSec:60},startedAtMs:1000};
    const recovered: unknown[] = [];
    const clock = await exercise(
      async (path:string) => JSON.stringify(path.includes('now-airing') ? saved : {id:'prefetch'}),
      (meta:{id:string}, at:number) => recovered.push([meta.id,at]), join,
      async () => ({mtimeMs:1001}), async () => ['loaded-bumper.json','standby.json']);
    expect(recovered).toEqual([['talk',1000]]);
    for (let n=0; n<25; n++) clock.recordAiringTimeline({id:String(n), durationSec:12},61000+n*12000);
    const before = clock.getListenerHeardState(360000,300000);
    expect(before.segment.id).toBe('talk');
    expect(before.elapsedSec).toBe(59);
    expect(before.ahead[0].segment.id).toBe('0');
    expect(clock.getListenerHeardState(361000,300000).segment.id).toBe('0');
    expect(clock.getListenerHeardState(400000,1000).elapsedSec).toBe(12);
  });

  test('a denied tune releases the old stream and waits for an eligible tap without stealing audio', async () => {
    const start = html.indexOf('function unlockFromTap(');
    const end = html.indexOf('// Cross-tab audio mutex:', start);
    const engine = html.slice(html.indexOf('function startLiveStream('), html.indexOf('function scheduleReconnect('));
    const clock = html.slice(html.indexOf('const liveBurstMs ='), html.indexOf('function heardTime('));
    const listeners = new Map<string, Function>();
    const win = {
      addEventListener: (event: string, cb: Function) => listeners.set(event, cb),
      removeEventListener: (event: string) => listeners.delete(event),
    };
    let denied = true, retried = 0, claims = 0;
    const sources: string[] = [];
    const audio = { src: '', pause() {}, load() {}, removeAttribute() { this.src = ''; },
      play() {
        sources.push(this.src);
        return denied ? Promise.reject({name:'NotAllowedError'}) : Promise.resolve();
      }
    };
    const state: any = { channel: 1, userPaused: false, reconnectAttempts: 3 };
    const controller = new Function('window', 'state', 'audio', 'navigator', 'scheduleReconnect', 'claimAudioOwnership',
      'let channelSwitchSeq=0; const four={watchStart(){}}, isIosWebKit=true, isTvMode=false, audioCtx=null; ' +
      'function activeStreamUrl(){return "/stream.mp3"} function syncTransportUi(){} function ensureAudioContext(){} function armAudioCtxAttach(){}\n' +
      html.slice(start,end) + clock + engine + '\nreturn { startLiveStream, stopLiveStream }'
    )(win, state, audio, {}, () => retried++, () => claims++);
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    controller.startLiveStream(true, true);
    await settle();
    expect(state.autoplayBlocked).toBe(true);
    expect(audio.src).toBe('');
    expect(state.ch1Origin).toBeNull();
    const tap = (trusted: boolean, editing: boolean) => listeners.get('click')?.({
      isTrusted:trusted, target:{closest:() => editing},
    });
    tap(true, true);
    tap(false, false);
    expect(sources).toHaveLength(1);
    tap(true, false);
    await settle();
    expect(state.autoplayBlocked).toBe(true);
    expect(state.reconnectAttempts).toBe(0);
    expect(retried).toBe(0);
    expect(claims).toBe(0);
    denied = false;
    tap(true, false);
    await settle();
    expect(new Set(sources.map(src => src.split('tune=')[1])).size).toBe(3);
    expect(state.playing).toBe(true);
    expect(listeners.size).toBe(0);
    controller.stopLiveStream();
    tap(true, false);
    controller.startLiveStream(true, true);
    expect(sources).toHaveLength(3);
    expect(state.userPaused).toBe(true);
  });

  test('a delayed stream opening and a slow metadata response cannot move the host or music cue', () => {
    const begin = html.indexOf('const liveBurstMs =');
    const end = html.indexOf('function syncScriptHighlight(', begin);
    let now = 1000;
    const audio = { currentTime: 0 };
    const state: any = { channel: 1, playing: true };
    const clock = new Function('performance', 'state', 'audio', 'isTvMode',
      html.slice(begin, end) + '\nreturn { connectClock, ch1Elapsed, applyProgram, advanceProgram, speakingLine };'
    )({now: () => now}, state, audio, false);
    clock.connectClock(now, 0);
    // The station opened this mount 2.8s after src assignment. Its epoch
    // and performance.now() are unrelated. The host starts at media time 4.
    const zero = 1797991400000;
    const program = (at: number, opening = false) => ({
      nowPlaying: {id:'talk'}, history: [], upcoming: [],
      playout: { sampledAtMs: zero + at, ...(opening ? {mediaZeroMs: zero} : {}),
        ageMs: at + 6000, following: {ageMs: at - 5500, nowPlaying: {id:'music'}} }
    });
    now = 8100;
    audio.currentTime = 4;
    clock.applyProgram(program(7000, true), now);
    expect(clock.ch1Elapsed()).toBeCloseTo(10);
    expect(clock.speakingLine([{startSec:0}, {startSec:10}], clock.ch1Elapsed())).toBe(1);
    now += 8200; // an asymmetric API delay while the decoder is stalled
    clock.applyProgram(program(13500), now);
    expect(clock.ch1Elapsed()).toBeCloseTo(10);
    expect(clock.advanceProgram()).toBe(false);
    audio.currentTime = 5.5;
    expect(clock.advanceProgram()).toBe(true);
    expect(state.ch1.nowPlaying.id).toBe('music');
    clock.connectClock(now, 30);
    audio.currentTime = 0;
    // At 35s the 29.5s rewind lands exactly on the music cue. One
    // and a half seconds earlier it is still the host's turn.
    clock.applyProgram(program(33500), now);
    expect(clock.ch1Elapsed()).toBeCloseTo(10);
    expect(state.ch1.nowPlaying.id).toBe('talk');
    audio.currentTime = 1.5;
    expect(clock.advanceProgram()).toBe(true);
    expect(clock.ch1Elapsed()).toBe(0);
  });

  test('stream stamps are bounded, short-lived and selected by an opaque per-load key', () => {
    const start = serverSrc.indexOf('const MAX_PLAYOUT_MS');
    const end = serverSrc.indexOf('// Both sides of a handoff', start);
    const code = new Bun.Transpiler({loader:'ts'}).transformSync(serverSrc.slice(start,end));
    const { markStream, mediaZeroFor, streamStarts } = new Function(code +
      '\nreturn {markStream,mediaZeroFor,streamStarts};')();
    const id = 'd'.repeat(32);
    markStream(null, 42000);
    markStream('invalid', 42000);
    expect(streamStarts.size).toBe(0);
    markStream(id, 42000);
    expect(mediaZeroFor(id, 47000)).toBeCloseTo(42000 - 65535 * 8 / 192);
    expect(mediaZeroFor('a'.repeat(32), 47000)).toBeUndefined();
    expect(mediaZeroFor(id, 197000)).toBeUndefined();
    for (let n = 0; n < 2100; n++) markStream(n.toString(16).padStart(32, '0'), 200000+n);
    expect(streamStarts.size).toBeLessThanOrEqual(2048);
    markStream(id, 210000, 12000); // rewind ring actually sent half a second
    expect(mediaZeroFor(id, 210100)).toBe(209500);
  });

  test('one decoder clock holds the final host through a stall and takes both bumper boundaries', () => {
    const begin = html.indexOf('const liveBurstMs =');
    const end = html.indexOf('function syncScriptHighlight(', begin);
    expect(begin).toBeGreaterThan(0);
    let now = 10_000;
    const audio = { currentTime: 0 };
    const state: any = { channel: 1, playing: true };
    const clock = new Function('performance', 'state', 'audio', 'isTvMode',
      html.slice(begin, end) + '\nreturn { connectClock, heardTime, ch1Elapsed, applyProgram, advanceProgram, speakingLine };'
    )({now: () => now}, state, audio, false);
    clock.connectClock(now, 0);
    const origin = clock.heardTime();
    expect(now - origin).toBeCloseTo(2730.625);
    const talk = {id:'one'}, bumper = {id:'music'}, next = {id:'two'};
    now += 4000;
    audio.currentTime = 1;
    const cue = origin + 3000;
    const data = (first: any, second: any, start: number, cut: number) => ({
      nowPlaying: first, history: [], upcoming: [second], streamDelaySec: 5.9,
      playout: {ageMs: now - start, following: {nowPlaying: second, ageMs: now - cut}}
    });
    clock.applyProgram(data(talk, bumper, cue - 40000, cue), now);
    expect(clock.ch1Elapsed()).toBeCloseTo(38);
    now += 6200; // Decoder stalled. A wall-clock player shows the bumper here.
    clock.applyProgram(data(talk, bumper, cue - 40000, cue), now);
    expect(clock.ch1Elapsed()).toBeCloseTo(38);
    expect(state.ch1.nowPlaying).toBe(talk);
    audio.currentTime = 3;
    expect(clock.advanceProgram()).toBe(true);
    expect(state.ch1.nowPlaying).toBe(bumper);
    expect(state.ch1.history[0]).toBe(talk);
    expect(clock.ch1Elapsed()).toBe(0);
    audio.currentTime = 14.9;
    now += 13900;
    clock.applyProgram(data(bumper, next, cue, cue + 12000), now);
    expect(state.ch1.nowPlaying).toBe(bumper);
    audio.currentTime = 15.05;
    expect(clock.advanceProgram()).toBe(true);
    expect(state.ch1.nowPlaying).toBe(next);
    expect(clock.ch1Elapsed()).toBeCloseTo(.05);
    expect(clock.advanceProgram()).toBe(false);
    expect(clock.speakingLine([{startSec:0,endSec:4.1},{startSec:4,endSec:9}],4)).toBe(1);
    audio.currentTime = 0;
    clock.connectClock(now, 30);
    expect(clock.heardTime()).toBe(now - 29500);
    clock.connectClock(now, 0);
    expect(clock.heardTime()).toBeCloseTo(now - 2730.625);
    state.playing = false;
    clock.applyProgram({elapsedSec: 7,streamDelaySec: 5.9}, now);
    state.ch1FetchedAt = now;
    now += 1000;
    expect(clock.ch1Elapsed()).toBe(8);
  });

  test('transcript sync runs every 50ms in place without double-subtracting server streamDelaySec', () => {
    expect(html).toContain('function syncScriptHighlight(');
    expect(html).toContain('now - lastScriptSync >= 50');
    expect(html).toContain('state.scriptRenderKey === renderKey');
    // /api/now-playing elapsedSec ALREADY subtracts STREAM_PLAYOUT_DELAY_MS — never double-subtract delaySec!
    expect(html).not.toContain('(Number(elapsedSec) || 0) - (Number(delaySec) || 0)');
  });

  test('new GUI exposes Studio Auth button + PIN modal (/api/studio-unlock & /api/studio-lock) and /api/v2/cast includes Fred Nix', async () => {
    expect(html).toContain('id="studioAuthBtn"');
    expect(html).toContain('id="studioAuthBackdrop"');
    expect(html).toContain('/api/studio-unlock');
    expect(html).toContain('/api/studio-lock');
    expect(html).toContain('FRED · STUDIO');

    const { CORE_CAST_PROFILES, PUBLIC_CREW_PROFILES } = await import('./cast-lore.ts');
    expect(CORE_CAST_PROFILES.length).toBe(9);
    expect(PUBLIC_CREW_PROFILES[0]?.id).toBe('fred');
    expect(PUBLIC_CREW_PROFILES[0]?.portraitUrl).toBe('/v2/cast/fred.jpg');
    expect(serverSrc).toContain('PUBLIC_CREW_PROFILES.map');

    // Top bar CH 01/CH 02 listener counts reconcile with LIVE CITIES geo counts (never 1 LIVE vs 3 LIVE CITIES!)
    expect(html).toContain('Math.max(Number(state.ch1?.channelListeners?.ch1 || 0), Number(state.geo?.ch1Count || 0))');
    expect(html).toContain('/api/ch2/state?passive=1');
    expect(serverSrc).toContain('const ch1Now = Math.max(ch1Icecast, geoSnap.ch1Count);');
    expect(serverSrc).toContain("url.searchParams.get('passive') !== '1'");

    // Top Note composer: direct + NOTE button for verified Fred, Banner Only vs Hosts Comment mode toggle, TTL pills & Clear
    expect(html).toContain('id="studioNoteTopBtn"');
    expect(html).toContain('id="studioNoteModeBanner"');
    expect(html).toContain('id="studioNoteModeOnAir"');
    expect(html).toContain('id="studioNoteClearBtn"');
    expect(html).toContain('id="studioBannerClearTopBtn"');
    expect(html).toContain('id="studioNoteTtlUntilCleared"');
    expect(html).toContain('data-note-ttl="0"');
    expect(html).toContain('body: JSON.stringify({ text, durationMin, persistent, readOnAir })');
    expect(html).toContain("fetch('/api/studio-banner', { method: 'DELETE' })");
    expect(serverSrc).toContain('readOnAir: wantOnAir');
    expect(serverSrc).toContain('persistent: isPersistent');
  });

  test('NOTE banner scrolls on demand, public chat supports threaded replies for anyone, and transcript header/scroll never clip hosts', () => {
    // 1. On-demand crawl and full text on the player, existing Tesla crawl in the car.
    expect(html).toContain('id="studioBannerTrack"');
    expect(html).toContain('noteAnimation = track.animate(');
    expect(html).toContain('on = on && !noteMotion.matches;');
    expect(html).toContain('noteDialog.showModal()');
    expect(html).toContain('setNoteScroll(false)');
    expect(html).toContain('id="toggleStudioScroll"');
    expect(html).toContain('state.lastRenderedBannerKey');
    expect(teslaHtml).toContain('id="tBannerTrack"');
    expect(teslaHtml).toContain('@keyframes tBannerCrawl');

    // 2. Public threaded chat replies for ANYONE (not gated to Verified Fred)
    expect(html).toContain('id="chatReplyBar"');
    expect(html).toContain('id="chatReplyCancelBtn"');
    expect(html).toContain('chat-reply-quote');
    expect(html).toContain('const replyToId = state.chatReplyTo?.id || undefined;');
    expect(html).toContain('setChatReplyTarget');
    expect(teslaHtml).toContain('id="tChatReplyBar"');
    expect(teslaHtml).toContain('t-chat-reply-quote');
    expect(teslaHtml).toContain('replyToId: teslaChatReplyTo.id');

    // 3. Transcript header shows all hosts compactly without truncating & sync scroll keeps active card unclipped
    expect(html).toContain('is-cast-3');
    expect(html).toContain('is-cast-4');
    expect(html).toContain("String(n).replace(/\\s*\\([^)]*\\)/g, '').trim()");
    expect(html).toContain('overflow-wrap: anywhere;');
    expect(html).toContain('if (activeBottom > targetTop + paneH - 12)');

    // 4. OpenGraph / X sharesheet card injects right after </title> (well inside Twitterbot's 64 KB cap!)
    const seasonEngineSrc = readFileSync(join(import.meta.dir, 'season-engine.ts'), 'utf8');
    expect(serverSrc).toContain('activeSeasonMeta.ogImagePath');
    expect(seasonEngineSrc).toContain('/v2/og-station-nix1.jpg');
    expect(seasonEngineSrc).toContain('/v2/og-nix-deep-1.jpg');
    expect(serverSrc).toContain('html.replace(/<\\/title>/i');
    expect(Buffer.byteLength(html.slice(0, html.indexOf('</title>')), 'utf8')).toBeLessThan(2048);

    // 5. Next Season public vote + links to /sub, /train, /vault, /polar and How-Its-Made blueprint
    expect(serverSrc).toContain("path === '/api/season-poll'");
    expect(serverSrc).toContain("path === '/api/season-vote'");
    expect(serverSrc).toContain('getActiveSeasonPollCandidates');
    expect(seasonEngineSrc).toContain('SEASON_3_POLL_CANDIDATES');
    expect(seasonEngineSrc).toContain('SEASON_4_POLL_CANDIDATES');
    expect(serverSrc).toContain('renderSeasonDeckBallotHtml');
    expect(html).toContain('Vote Next Season (S${poll.seasonTarget})');
    expect(html).toContain('Vote on the next topic');
    expect(html).toContain('renderPoll(d.seasonPoll || d.topicPoll)');
    expect(html).toContain("pollHowLink.href = '/library'");
    expect(html).toContain('href="/space"');
    expect(html).toContain('How S2 Is Made');
    expect(html).toContain('/api/season-vote');
    expect(html).toContain('poll-info-link');
    expect(teslaHtml).toContain('VOTE NEXT SEASON (S3)');
    expect(teslaHtml).toContain('/api/season-vote');
    expect(teslaHtml).toContain('href="/space"');

    // 6. Click-the-artwork live URL routing + destination badge across Broadcast Wall, Tesla, and Classic UIs
    expect(html).toContain('id="artUrlBadge"');
    expect(html).toContain('function resolveActiveArtworkLink(');
    expect(html).toContain('function applyActiveArtworkLink(');
    expect(html).toContain('el.artLink.title = `Click artwork to open ${safeUrl}`');
    expect(html).toContain('applyActiveArtworkLink(spinLink,');
    expect(teslaHtml).toContain('id="tArtLink"');
    expect(teslaHtml).toContain('function resolveTeslaArtworkUrl(');
    expect(teslaHtml).toContain('setArtworkLink(');
    expect(indexHtml).toContain('function resolveClassicArtworkLink(');
    expect(indexHtml).toContain('function applyClassicArtworkLink(');

    // Inline scripts in new.html, index.html, and tesla.html all parse with zero syntax errors
    for (const doc of [html, indexHtml, teslaHtml]) {
      const scripts = [...doc.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
      expect(scripts.length).toBeGreaterThan(0);
      for (const m of scripts) {
        if (m[1]?.trim()) expect(() => new Function(m[1]!)).not.toThrow();
      }
    }
  });
});
