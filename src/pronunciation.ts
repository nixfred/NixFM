// Broadcast speech cleanup & universal URL/domain/acronym pronunciation for natural human TTS.

const TLD_SET = new Set([
  'com', 'org', 'net', 'io', 'dev', 'cloud', 'app', 'tech', 'ai', 'live',
  'technology', 'builders', 'run', 'gg', 'co', 'me', 'fm', 'tv', 'sh', 'us',
]);

const LABEL_MAP: Record<string, string> = {
  nixfred: 'nix fred',
  nixnet: 'nix net',
  omarchy: 'Omarki',
  infomarchy: 'Info-marki',
  omadesign: 'Oma-design',
  omarchyspaces: 'Omarki spaces',
  myowndatacenter: 'my own data center',
  playsigkill: 'play sig-kill',
  buildlarry: 'build larry',
  oatlug: 'oat lug',
  aiwatch: 'A I watch',
  townhop: 'town hop',
  homelab: 'home lab',
  haeb: 'H A E B',
  skywalrus: 'sky walrus',
  yourdoingitallwrong: 'your doing it all wrong',
  blamethe: 'blame the',
  'cognition-mesh': 'cognition dash mesh',
  io: 'I O',
  ai: 'A I',
  v8: 'V eight',
  '404': 'four oh four',
  json: 'J S O N',
};

function speakDomainLabel(seg: string): string {
  const low = seg.toLowerCase();
  if (LABEL_MAP[low]) return LABEL_MAP[low]!;
  if (low.includes('-')) {
    return low
      .split('-')
      .map((p) => LABEL_MAP[p] || p)
      .join(' dash ');
  }
  return seg;
}

function speakPathSegment(seg: string): string {
  const low = seg.toLowerCase();
  if (LABEL_MAP[low]) return LABEL_MAP[low]!;
  if (seg.includes('.')) {
    return seg
      .split('.')
      .filter(Boolean)
      .map((p) => speakPathSegment(p))
      .join(' dot ');
  }
  if (seg.includes('-')) {
    return seg
      .split('-')
      .filter(Boolean)
      .map((p) => LABEL_MAP[p.toLowerCase()] || p)
      .join(' dash ');
  }
  return seg;
}

function expandUrls(text: string): string {
  // Match any domain (2+ dot-separated labels) plus optional multi-segment /path/to/thing
  return text.replace(
    /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)(\/[a-z0-9._~/%-]*)?/gi,
    (full, hostPart: string, pathPart: string | undefined) => {
      const labels = hostPart.split('.');
      const tld = labels[labels.length - 1]!.toLowerCase();
      // Only treat as a URL if the last label is a real TLD (avoids breaking version numbers like 0.33.0 or 4.7.2)
      if (!TLD_SET.has(tld)) return full;

      const spokenHost = labels.map((l) => speakDomainLabel(l)).join(' dot ');
      if (!pathPart || pathPart === '/') return spokenHost;

      const segs = pathPart
        .replace(/\/+$/, '')
        .split('/')
        .filter(Boolean)
        .map((s) => speakPathSegment(s));
      if (!segs.length) return spokenHost;
      return `${spokenHost} slash ${segs.join(' slash ')}`;
    },
  );
}

const VERB_LIVE_PRE_RE = /\b(to|i|who|people|folks|users|builders|humans|apps|files|repos|sites|pages|docs|code|data|models|configs|secrets|keys|containers|vms|can|will|would|could|should|must|may|might|do|does|did|don['’]t|doesn['’]t|didn['’]t|won['’]t|can['’]t|couldn['’]t|never|where\s+[a-z0-9]+)\s*$/i;
const VERB_LIVE_POST_RE = /^\s*(?:in\s+(?:a|an|the|your|his|her|their|our|my|this|that|atlanta|georgia)\b|inside\b|together\b|forever\b|without\b|off\b|out\b|through\b|by\b|up\s+to\b)/i;

function fixLiveHomograph(text: string, engine: 'pocket' | 'kokoro' = 'pocket'): string {
  // Kokoro has an exact IPA phoneme dictionary where "lyve" is guaranteed 100% /lˈaɪv/ ("alive" rhyme).
  // PocketTTS is a neural letter-to-sound model with NO phoneme dictionary — voices like bill_boerst still
  // randomly pronounce "lyve" or "lighve" as /lɪv/ ("house"). For PocketTTS, we eliminate the broadcast
  // adjective homograph cleanly into natural FM English ("on the air", "on-air", "real-time", "active")
  // so it is mathematically impossible for any PocketTTS host to mispronounce it.
  if (engine === 'kokoro') {
    const fixedCompound = text.replace(/\blive[- ]?stream(s|ing|ed|er|ers)?\b/gi, (_, suf: string = '') => `lyve stream${suf}`);
    return fixedCompound.replace(/\blive\b/gi, (match, offset: number, full: string) => {
      const before = full.slice(Math.max(0, offset - 35), offset);
      const after = full.slice(offset + match.length, offset + match.length + 35);
      if (VERB_LIVE_POST_RE.test(after) || (VERB_LIVE_PRE_RE.test(before) && !/^\s*(?:on\s+(?:air|nix)|from\b|stream|broadcast|right\s+now|today|tonight)/i.test(after))) {
        return match;
      }
      return 'lyve';
    });
  }

  let s = text;
  // 1. Compound livestream forms -> natural streaming phrases
  s = s.replace(/\blive[- ]?streaming\b/gi, 'streaming in real time');
  s = s.replace(/\blive[- ]?streamed\b/gi, 'streamed in real time');
  s = s.replace(/\blive[- ]?streams\b/gi, 'real-time streams');
  s = s.replace(/\blive[- ]?stream\b/gi, 'real-time stream');

  // 2. Specific noun/tech phrases FIRST (so "it's live shared memory" -> "it's real-time shared memory", not "on the air shared memory")
  s = s.replace(/\blive\s+(tech\s+show|radio\s+show|radio|show|broadcast|question|q\s+and\s+a|drop[- ]in|call)\b/gi, 'on-air $1');
  s = s.replace(/\brunning\s+live\b/gi, 'running in real time');
  s = s.replace(/\blive\s+(right\s+now|now|today|tonight)\b/gi, 'active $1');
  s = s.replace(/\blive\s+(website|websites|site|sites|page|pages|app|apps|tool|tools|plugin|plugins|server|servers|brain|brains|system|systems|instance|instances|demo|demos|preview|previews|at\b)\b/gi, 'active $1');
  s = s.replace(/\blive\s+(metrics|telemetry|data|feed|feeds|hud|dashboard|dashboards|sonar|webgl|hardware|gauges|logs|signal|briefing|update|updates|status|wire|memory|shared|centralized|transcription|dictation|audio|video|theme|sessions?|views?)\b/gi, 'real-time $1');

  // 3. Broadcast / on-air idioms
  s = s.replace(/\b(we are|we['’]re|you are|you['’]re|they are|they['’]re|it is|it['’]s|that is|that['’]s|coming|back|stay|go|going|broadcasting|rolling|here)\s+live\b/gi, '$1 on the air');
  s = s.replace(/\blistening\s+live\b/gi, 'listening on the air');
  s = s.replace(/\blive\s+on\s+(?:the\s+)?air\b/gi, 'on the air');
  s = s.replace(/\blive\s+on\s+(Nix|NIX)/g, 'on the air on $1');
  s = s.replace(/\blive\s+from\b/gi, 'on the air from');

  // 4. Final catch-all for any remaining adjective "live" (preserve only clear /lɪv/ residence verbs)
  s = s.replace(/\blive\b/gi, (match, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 35), offset);
    const after = full.slice(offset + match.length, offset + match.length + 35);
    if (VERB_LIVE_PRE_RE.test(before) || VERB_LIVE_POST_RE.test(after)) return match;
    return 'real-time';
  });

  return s;
}

const CORRECTIONS: Array<[RegExp, string]> = [
  [/\bblue\s*ally\b/gi, ''],
  [/\baiwatch\b/gi, 'A I watch'],
  [/\bnixfred\b/gi, 'nix fred'],
  [/\bNixNet\b/gi, 'Nix Net'],
  [/\bInfomarchy\b/gi, 'Info-mar-chee'],
  [/\bOmarchy\b/gi, 'Oh-mar-chee'],
  [/\bOmarki\b/gi, 'Oh-mar-chee'],
  [/\bOh-Mah-Chee\b/gi, 'Oh-mar-chee'],
  [/\bHyprland\b/gi, 'Hyper-land'],
  [/\bOATLUG\b/gi, 'Oat-lug'],
  [/\bSIGKILL\b/gi, 'Sig-kill'],
  [/\bNix64\b/gi, 'Nix sixty four'],
  [/\bInfoDash\b/gi, 'Info Dash'],
  [/\bvm2lxc\b/gi, 'V M to L X C'],
  [/\bLGMS\b/gi, 'L G M S'],
  [/\bSQLite\b/gi, 'S Q Lite'],
  [/\bTTL\b/g, 'T T L'],
  [/\bProxmox\b/gi, 'Procks-mocks'],
  [/\bQML\b/g, 'Q M L'],
  [/\bGTK4\b/gi, 'G T K four'],
  [/\bNPU\b/g, 'N P U'],
  [/\bLXC\b/g, 'L X C'],
  [/\bZFS\b/g, 'Z F S'],
  [/\bMCP\b/g, 'M C P'],
  [/\bLLM\b/g, 'L L M'],
  [/\bLLMs\b/g, "L L M's"],
  [/\bGPU\b/g, 'G P U'],
  [/\bGPUs\b/g, 'G P use'],
  [/\bAPI\b/g, 'A P I'],
  [/\bAPIs\b/g, 'A P eyes'],
  [/\bCLI\b/g, 'C L I'],
  [/\bCLIs\b/g, 'C L eyes'],
  [/\bVM\b/g, 'V M'],
  [/\bVMs\b/g, "V M's"],
  [/\bNAS\b/g, 'N A S'],
  [/\bPBS\b/g, 'P B S'],
  [/\bHUD\b/g, 'H U D'],
  [/\b127\.0\.0\.1\b/g, 'one twenty seven dot zero dot zero dot one'],
  [/\b127\s+dot\s+0\s+dot\s+0\s+dot\s+1\b/gi, 'one twenty seven dot zero dot zero dot one'],
  [/\bsystemctl\b/gi, 'system control'],
  [/\bLUFS\b/g, 'luffs'],
  [/\bPID\b/g, 'P I D'],
  [/\bPTO\b/g, 'P T O'],
  [/\bSOS\b/g, 'S O S'],
  [/\bSSH\b/g, 'S S H'],
  [/\bLAN\b/g, 'L A N'],
  [/\bFPS\b/g, 'F P S'],
];

export function prepareForTts(raw: string, voice = ''): string {
  const engine: 'pocket' | 'kokoro' = /^(?:am|bm|af|bf)_/.test(voice) ? 'kokoro' : 'pocket';
  let text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~|]/g, '')
    .replace(/\[[^\]]{1,40}\]/g, ' ')
    .replace(/\((?:dry\s+)?(?:laugh(?:s|ing)?|chuckle(?:s|ing)?|sigh(?:s|ing)?|groan(?:s|ing)?|whisper(?:s|ing)?|pause(?:s)?|deadpan|beat|laughs\s+softly|snicker(?:s)?)\)/gi, ' ')
    .replace(/^(?:groans|laughs|chuckles|sighs)\s+/i, '')
    .replace(/[—–]/g, ', ')
    .replace(/\bNIX\/FM\b/gi, 'Nix F M')
    .replace(/\b24\/7\b/g, 'twenty four seven')
    .replace(/\bhttps?:\/\/(www\.)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Expand EVERY URL/domain/path (every dot and every slash!) before general word rules
  text = expandUrls(text);

  // Convert any remaining standalone word/path slashes like "/portfolio" -> "slash portfolio"
  text = text.replace(/(^|\s)\/([a-z0-9][a-z0-9._-]*)/gi, (_, pre: string, seg: string) => `${pre}slash ${speakPathSegment(seg)}`);

  for (const [re, rep] of CORRECTIONS) {
    text = text.replace(re, rep);
  }
  text = fixLiveHomograph(text, engine);
  return text.replace(/\s+/g, ' ').trim();
}

export function cleanDisplay(raw: string): string {
  return raw
    .replace(/[*_`#>]/g, '')
    .replace(/\((?:dry\s+)?(?:laugh(?:s|ing)?|chuckle(?:s|ing)?|sigh(?:s|ing)?|groan(?:s|ing)?|whisper(?:s|ing)?|pause(?:s)?|deadpan|beat|laughs\s+softly|snicker(?:s)?)\)/gi, ' ')
    .replace(/^(?:groans|laughs|chuckles|sighs)\s+/i, '')
    .replace(/[—–]/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}
