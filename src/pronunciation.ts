// Broadcast speech cleanup & universal URL/domain/tech-term pronunciation for natural human TTS.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import techLexicon from './tech-pronunciation.json' with { type: 'json' };
import { formatSpokenOmarchyVersion } from './omarchy-grounding.ts';

interface TechLexiconEntry {
  term: string;
  spoken: string;
  elevenLabsSpoken?: string;
  caseSensitive?: boolean;
  category?: string;
}

export interface StudioPronunciationOverride {
  term: string;
  spoken: string;
  caseSensitive?: boolean;
  updatedAt: string;
  updatedBy?: string;
}

const STUDIO_OVERRIDES_FILENAME = 'pronunciation-overrides.json';
const STUDIO_OVERRIDE_CACHE_TTL_MS = 2000;

let studioOverrideCache: {
  path: string;
  checkedAt: number;
  mtimeMs: number;
  entries: StudioPronunciationOverride[];
  rules: Array<[RegExp, string]>;
} | null = null;

export function getStudioOverridesPath(stateDir?: string): string {
  const base = (stateDir ?? process.env.NIXFM_STATE_DIR ?? '/var/lib/nixfm').trim() || '/var/lib/nixfm';
  return join(base, STUDIO_OVERRIDES_FILENAME);
}

export function resetStudioOverrideCache(): void {
  studioOverrideCache = null;
}

function compileStudioOverrideRules(entries: StudioPronunciationOverride[]): Array<[RegExp, string]> {
  return [...entries]
    .filter((e) => typeof e?.term === 'string' && typeof e?.spoken === 'string' && e.term.trim().length >= 2 && e.spoken.trim().length >= 1)
    .sort((a, b) => b.term.length - a.term.length)
    .map((entry) => [
      new RegExp(
        `(?<![A-Za-z0-9_])${escapeRegExp(entry.term.trim())}(?![A-Za-z0-9_])`,
        entry.caseSensitive ? 'g' : 'gi',
      ),
      entry.spoken.trim(),
    ]);
}

function loadStudioOverrideState(stateDir?: string): { entries: StudioPronunciationOverride[]; rules: Array<[RegExp, string]> } {
  const filePath = getStudioOverridesPath(stateDir);
  const now = Date.now();
  if (
    studioOverrideCache
    && studioOverrideCache.path === filePath
    && now - studioOverrideCache.checkedAt < STUDIO_OVERRIDE_CACHE_TTL_MS
  ) {
    return { entries: studioOverrideCache.entries, rules: studioOverrideCache.rules };
  }

  let mtimeMs = -1;
  try {
    if (existsSync(filePath)) {
      mtimeMs = statSync(filePath).mtimeMs;
    }
  } catch {
    mtimeMs = -1;
  }

  if (studioOverrideCache && studioOverrideCache.path === filePath && studioOverrideCache.mtimeMs === mtimeMs) {
    studioOverrideCache.checkedAt = now;
    return { entries: studioOverrideCache.entries, rules: studioOverrideCache.rules };
  }

  let entries: StudioPronunciationOverride[] = [];
  if (mtimeMs >= 0) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
      entries = rawList.filter(
        (e: unknown): e is StudioPronunciationOverride =>
          Boolean(e)
          && typeof (e as StudioPronunciationOverride).term === 'string'
          && typeof (e as StudioPronunciationOverride).spoken === 'string'
          && (e as StudioPronunciationOverride).term.trim().length >= 2
          && (e as StudioPronunciationOverride).spoken.trim().length >= 1,
      );
    } catch {
      entries = [];
    }
  }

  const rules = compileStudioOverrideRules(entries);
  studioOverrideCache = { path: filePath, checkedAt: now, mtimeMs, entries, rules };
  return { entries, rules };
}

export function listStudioPronunciationOverrides(stateDir?: string): StudioPronunciationOverride[] {
  return [...loadStudioOverrideState(stateDir).entries];
}

export function saveStudioPronunciationOverride(
  stateDir: string,
  termRaw: string,
  spokenRaw: string,
  opts?: { caseSensitive?: boolean; updatedBy?: string; lexiconJsonPath?: string },
): { entry: StudioPronunciationOverride; totalOverrides: number; syncedLexicon: boolean } {
  const term = String(termRaw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const spoken = String(spokenRaw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (term.length < 2 || term.length > 64) {
    throw new Error('Term must be between 2 and 64 characters.');
  }
  if (spoken.length < 1 || spoken.length > 120) {
    throw new Error('Spoken pronunciation must be between 1 and 120 characters.');
  }

  const caseSensitive = Boolean(opts?.caseSensitive);
  const entry: StudioPronunciationOverride = {
    term,
    spoken,
    ...(caseSensitive ? { caseSensitive: true } : {}),
    updatedAt: new Date().toISOString(),
    updatedBy: opts?.updatedBy || 'Fred',
  };

  resetStudioOverrideCache();
  const existing = listStudioPronunciationOverrides(stateDir);
  const filtered = existing.filter((e) => {
    if (caseSensitive || e.caseSensitive) return e.term !== term;
    return e.term.toLowerCase() !== term.toLowerCase();
  });
  const nextEntries = [entry, ...filtered].slice(0, 400);

  const filePath = getStudioOverridesPath(stateDir);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify({ updatedAt: entry.updatedAt, entries: nextEntries }, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, filePath);
  resetStudioOverrideCache();

  // Best-effort sync into src/tech-pronunciation.json if present & writable
  let syncedLexicon = false;
  if (opts?.lexiconJsonPath && existsSync(opts.lexiconJsonPath)) {
    try {
      const lexRaw = JSON.parse(readFileSync(opts.lexiconJsonPath, 'utf8'));
      if (lexRaw && Array.isArray(lexRaw.entries)) {
        const lexFiltered = (lexRaw.entries as TechLexiconEntry[]).filter((e) => {
          if (caseSensitive || e.caseSensitive) return e.term !== term;
          return e.term.toLowerCase() !== term.toLowerCase();
        });
        lexFiltered.push({
          term,
          spoken,
          ...(caseSensitive ? { caseSensitive: true } : {}),
          category: 'studio-override',
        });
        lexRaw.entries = lexFiltered;
        const lexTmp = `${opts.lexiconJsonPath}.tmp.${process.pid}.${Date.now()}`;
        writeFileSync(lexTmp, JSON.stringify(lexRaw, null, 2) + '\n', 'utf8');
        renameSync(lexTmp, opts.lexiconJsonPath);
        syncedLexicon = true;
      }
    } catch {
      syncedLexicon = false;
    }
  }

  return { entry, totalOverrides: nextEntries.length, syncedLexicon };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Compile data-driven tech pronunciation lexicon longest-term-first so compound terms
// (PostgreSQL, NoSQL, JSONL, HTTP/3, x86_64, llama.cpp) always win over shorter stems.
const SORTED_LEXICON_ENTRIES: TechLexiconEntry[] = [...(techLexicon.entries as TechLexiconEntry[])]
  .sort((a, b) => b.term.length - a.term.length);

const LEXICON_RULES: Array<[RegExp, string]> = SORTED_LEXICON_ENTRIES.map((entry) => [
  new RegExp(
    `(?<![A-Za-z0-9_])${escapeRegExp(entry.term)}(?![A-Za-z0-9_])`,
    entry.caseSensitive ? 'g' : 'gi',
  ),
  entry.spoken,
]);

// Neural lexicon shared by ElevenLabs and all Hex voices. Uses natural
// `elevenLabsSpoken` overrides when provided (skipping identity entries so ElevenLabs keeps
// fluent native pronunciation for world cities while STILL fixing genuine traps like
// Omarchy -> omartchi, Circular Quay -> Circular Key, Oia -> Eeya, USA -> U S A, etc.).
const ELEVENLABS_LEXICON_RULES: Array<[RegExp, string]> = SORTED_LEXICON_ENTRIES
  .filter((entry) => (entry.elevenLabsSpoken ?? entry.spoken) !== entry.term)
  .map((entry) => [
    new RegExp(
      `(?<![A-Za-z0-9_])${escapeRegExp(entry.term)}(?![A-Za-z0-9_])`,
      entry.caseSensitive ? 'g' : 'gi',
    ),
    entry.elevenLabsSpoken ?? entry.spoken,
  ]);

const UNIT_RULES: Array<[RegExp, string]> = [
  [/\b(\d+(?:\.\d+)?)\s*Gbps\b/gi, '$1 gigabits per second'],
  [/\b(\d+(?:\.\d+)?)\s*Mbps\b/gi, '$1 megabits per second'],
  [/\b(\d+(?:\.\d+)?)\s*kbps\b/gi, '$1 kilobits per second'],
  [/\b(\d+(?:\.\d+)?)\s*kHz\b/gi, '$1 kilohertz'],
  [/\b(\d+(?:\.\d+)?)\s*MHz\b/g, '$1 megahertz'],
  [/\b(\d+(?:\.\d+)?)\s*GHz\b/g, '$1 gigahertz'],
  [/\b(\d+(?:\.\d+)?)\s*ms\b/g, '$1 milliseconds'],
  [/\b(\d+(?:\.\d+)?)\s*TiB\b/g, '$1 tebibytes'],
  [/\b(\d+(?:\.\d+)?)\s*GiB\b/g, '$1 gibibytes'],
  [/\b(\d+(?:\.\d+)?)\s*MiB\b/g, '$1 mebibytes'],
  [/\b(\d+(?:\.\d+)?)\s*TB\b/g, '$1 terabytes'],
  [/\b(\d+(?:\.\d+)?)\s*GB\b/g, '$1 gigabytes'],
  [/\b(\d+(?:\.\d+)?)\s*MB\b/g, '$1 megabytes'],
  [/\b(\d+(?:\.\d+)?)\s*KB\b/g, '$1 kilobytes'],
  // Bare unit abbreviations without a leading number (prevents PocketTTS saying "cuckerhertz" for kHz!)
  [/\bkHz\b/g, 'kilohertz'],
  [/\bMHz\b/g, 'megahertz'],
  [/\bGHz\b/g, 'gigahertz'],
  [/\bGbps\b/g, 'gigabits per second'],
  [/\bMbps\b/g, 'megabits per second'],
  [/\bkbps\b/g, 'kilobits per second'],
];

export const TECH_LEXICON_COUNT = LEXICON_RULES.length;

const TLD_SET = new Set([
  'com', 'org', 'net', 'io', 'dev', 'cloud', 'app', 'tech', 'ai', 'live',
  'technology', 'builders', 'run', 'gg', 'co', 'me', 'fm', 'tv', 'sh', 'us',
]);

const LABEL_MAP: Record<string, string> = {
  nixfm: 'Nix F M',
  nixfred: 'nix fred',
  nixnet: 'nix net',
  omarchy: 'omartchi',
  infomarchy: 'infomartchi',
  omadesign: 'oma design',
  omarchyspaces: 'omartchi spaces',
  myowndatacenter: 'my own data center',
  playsigkill: 'play sig kill',
  buildlarry: 'build larry',
  oatlug: 'oat lug',
  aiwatch: 'A I watch',
  townhop: 'town hop',
  homelab: 'home lab',
  haeb: 'H A E B',
  skywalrus: 'sky walrus',
  yourdoingitallwrong: 'your doing it all wrong',
  blamethe: 'blame the',
  theregister: 'the register',
  ycombinator: 'Y combinator',
  murdertrain: 'murder train',
  murder: 'murder',
  jamestown: 'james town',
  substack: 'sub stack',
  cognitionmesh: 'cognition mesh',
  'cognition-mesh': 'cognition dash mesh',
  io: 'I O',
  ai: 'AI',
  v8: 'V eight',
  '404': 'four oh four',
  json: 'J S O N',
};

const KNOWN_ACRONYMS = new Set([
  'AI', 'API', 'APIS', 'URL', 'URLS', 'CPU', 'CPUS', 'GPU', 'GPUS', 'RAM', 'VRAM',
  'LLM', 'LLMS', 'SSH', 'SQL', 'DNS', 'HTTP', 'HTTPS', 'TCP', 'UDP', 'TLS', 'SSL',
  'MCP', 'CLI', 'GUI', 'TUI', 'UI', 'UX', 'OS', 'VM', 'VMS', 'IP', 'IPS', 'VPN',
  'HTML', 'CSS', 'JS', 'TS', 'JSON', 'JSONL', 'YAML', 'TOML', 'QML', 'TTY', 'ROI',
  'VC', 'VCS', 'CV', 'US', 'UK', 'EU', 'FCC', 'NASA', 'CIA', 'NSA', 'FBI', 'FM',
  'AM', 'ET', 'EST', 'EDT', 'PST', 'PDT', 'CST', 'UTC', 'GMT', 'PR', 'PRS', 'CI',
  'CD', 'SSD', 'HDD', 'NVME', 'FPS', 'SDK', 'IDE', 'RAG', 'TTS', 'SFX', 'MP3',
  'WAV', 'RSS', 'OG', 'CEO', 'CTO', 'CFO', 'AWS', 'GCP', 'LAN', 'WAN', 'NAS',
  'LXC', 'KVM', 'ZFS', 'RPM', 'ISO', 'USB', 'HDMI', 'PCI', 'ATX', 'DIY', 'FAQ',
  'DM', 'DMS', 'X', 'NIX', 'PM', 'KB', 'MB', 'GB', 'TB', 'RC1', 'RC2', 'RC3', 'RC4', 'SC26',
  'DHH', 'GNU', 'GPL', 'MIT', 'BSD', 'ARM', 'AMD', 'IBM', 'HP', 'LG', 'TV', 'QR',
  'RFC', 'EOF', 'PID', 'UUID', 'JWT', 'OAuth', 'CORS', 'CSRF', 'XSS', 'CVE', 'DDOS',
  'NPU', 'TPU', 'ASIC', 'FPGA', 'BIOS', 'UEFI', 'GRUB', 'EFI', 'ACPI', 'DRM', 'KMS',
  'VRR', 'HDR', 'SDR', 'OLED', 'LCD', 'DPI', 'HID', 'BT', 'BLE', 'NFC', 'GPS',
  'RTMP', 'HLS', 'DASH', 'WEBRTC', 'SIP', 'SMTP', 'IMAP', 'POP3', 'FTP', 'SFTP',
  'IOMMU', 'HSM', 'DMA', 'DKMS', 'MOK', 'MOKS', 'OOM', 'UCM', 'DTB', 'DTBS', 'XBOOTLDR',
]);

// Protect every ALL-CAPS lexicon entry (ONNX, CUDA, QEMU, WASM, VLAN, DHCP, PQC, HNDL, etc.)
// from being downcased by normalizeAllCapsForTts() before LEXICON_RULES runs.
for (const entry of techLexicon.entries as TechLexiconEntry[]) {
  if (/^[A-Z]{2,}$/.test(entry.term)) {
    KNOWN_ACRONYMS.add(entry.term);
  }
}

export function stripMarkdownLinks(text: string): string {
  // Collapse Markdown links [label](url):
  // - If label is itself a URL (e.g. [https://foo](https://foo)), keep the clean URL ONCE.
  // - Otherwise keep the human label (e.g. [The Register](https://...)) so TTS never doubles or reads raw slugs.
  return text.replace(/\[([^\]]{1,260})\]\((https?:\/\/[^)\s]+)\)/gi, (_full, label: string, url: string) => {
    const cleanLabel = label.trim();
    if (/^https?:\/\//i.test(cleanLabel) || /^[a-z0-9-]+\.[a-z]{2,}/i.test(cleanLabel)) {
      return url.trim();
    }
    return cleanLabel;
  });
}

export function normalizeSpokenStationUrl(text: string): string {
  // Station spoken-brand cutover: always render & speak "NixFM.com" instead of legacy "radio.nixfred.com"
  // so old RGMS memories or LLM habits never slip back to the old subdomain on air.
  return text.replace(
    /\b(?:https?:\/\/)?(?:www\.)?radio\.nixfred\.com(\/[A-Za-z0-9._~/-]*)?/gi,
    (_full, rawPath: string | undefined) => {
      const cleaned = rawPath ? rawPath.replace(/\/+$/, '') : '';
      return cleaned ? `NixFM.com${cleaned}` : 'NixFM.com';
    },
  );
}

export function sanitizeStaleVersions(text: string): string {
  // Ground truth: live upstream Omarchy Linux version (never let hosts cite outdated 3.x versions like 3.14).
  return normalizeSpokenStationUrl(
    text.replace(/\bOmarchy\s+(?:v|version\s+)?3(?:\.\d+){1,2}(?:[-a-z0-9]*)?\b/gi, `Omarchy ${formatSpokenOmarchyVersion()}`),
  );
}

// Final script safety boundary before English TTS (inspired by SUB/WAVE spoken-script-policy #2432):
// English espeak/Kokoro/PocketTTS reads leaked CJK/non-Latin codepoints or raw emojis as awkward
// character classes ("Japanese letter") or glitches. Scrub them cleanly while keeping Latin/punctuation intact.
const NON_LATIN_TTS_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]+/gu;

export function scrubNonLatinForSpeech(text: string): string {
  if (!text) return text;
  NON_LATIN_TTS_RE.lastIndex = 0;
  if (!NON_LATIN_TTS_RE.test(text)) return text;
  NON_LATIN_TTS_RE.lastIndex = 0;
  return text
    .replace(NON_LATIN_TTS_RE, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/(^|\s)[-–—]+(?=[A-Za-z0-9])/g, '$1')
    .replace(/\b(?:with|by|from|in)\s*([,.;:!?])/gi, '$1')
    .replace(/([!?])\1+/g, '$1')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function expandTechIT(text: string): string {
  // Information Technology "IT" / "I.T." -> spoken "I T" BEFORE normalizeAllCapsForTts(),
  // without breaking shouted ALL-CAPS pronoun "IT" ("DAMN IT", "YOU DON'T GET IT!", "IT'S BROKEN").
  let s = text.replace(/\bI\.T\.(?=\s|$|[.,!?;:])/g, 'I T');
  const IT_NOUNS =
    '(?:department|departments|dept|team|teams|guy|guys|gal|gals|staff|support|admin|admins|' +
    'administrator|administrators|engineer|engineers|ops|operations|infra|infrastructure|' +
    'helpdesk|help\\s+desk|desk|shop|shops|budget|budgets|manager|managers|director|directors|' +
    'exec|execs|executive|executives|leader|leaders|leadership|security|sec|audit|audits|' +
    'consulting|consultant|consultants|pro|pros|professional|professionals|folks|people|person|' +
    'crowd|world|industry|sector|career|careers|job|jobs|work|worker|workers|stack|ticket|tickets|' +
    'policy|policies|governance|compliance|vendor|vendors|asset|assets|service|services|management|' +
    'specialist|specialists|architect|architects|guru|gurus|nerd|nerds|geek|geeks|closet|room|' +
    'rack|racks|squad|crew|division|group|unit|org|organization|backbone|pipeline|automation|' +
    'monitoring|tooling|spend|spending|bill|bills|hardware|software|systems?|network|networking|' +
    'strategy|roadmap|portal|project|projects|migration|outage|incident|queue|backlog|tech|techs)';
  // 1. "IT <tech/org noun>" (case-sensitive IT so lowercase "it works" stays untouched!)
  s = s.replace(new RegExp(`\\bIT(?=\\s+${IT_NOUNS}\\b)`, 'g'), 'I T');
  // 2. "<IT qualifier> IT" when NOT inside an ALL-CAPS shouted clause
  const IT_QUAL =
    '(?:real|corporate|enterprise|shadow|legacy|modern|traditional|old[- ]school|in[- ]house|' +
    'internal|external|managed|outsourced|central|centralized|small[- ]business|healthcare|' +
    'hospital|school|campus|government|federal|bank|retail|actual|worked\\s+in|working\\s+in|' +
    'works\\s+in|work\\s+in|years\\s+in|career\\s+in|job\\s+in|background\\s+in|veteran\\s+in|' +
    'life\\s+in|survive\\s+in|from\\s+home\\s+in|stuck\\s+in|head\\s+of|VP\\s+of|director\\s+of|' +
    'chief\\s+of)';
  s = s.replace(
    new RegExp(`\\b(${IT_QUAL})\\s+IT\\b(?![’']s\\b)(?!\\s+[A-Z]{2,}\\b)`, 'g'),
    (full, qual: string) => {
      // Skip if the qualifier itself was shouted ALL-CAPS (e.g. "REAL IT")
      if (/^[A-Z\s-]+$/.test(qual) && qual !== 'VP of') return full;
      return `${qual} I T`;
    },
  );
  return s;
}

function normalizeAllCapsForTts(text: string): string {
  // Prevent PocketTTS from spelling stray ALL-CAPS words like CARO, JANE, VOLT, SLAM letter-by-letter.
  return text.replace(/\b([A-Z]{2,})\b/g, (word) => {
    if (KNOWN_ACRONYMS.has(word)) return word;
    if (/^[A-Z]+\d+$/.test(word)) return word;
    return word[0]! + word.slice(1).toLowerCase();
  });
}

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
    /\b(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(\/[a-z0-9._~/%-]*)?/gi,
    (full, hostPart: string, pathPart: string | undefined) => {
      const labels = hostPart.replace(/^www\./i, '').split('.');
      const tld = labels[labels.length - 1]!.toLowerCase();
      // Only treat as a URL if the last label is a real TLD (avoids breaking version numbers like 0.33.0 or 4.7.2)
      if (!TLD_SET.has(tld)) return full;

      const spokenHost = labels.map((l) => speakDomainLabel(l)).join(' dot ');
      if (!pathPart || pathPart === '/') return spokenHost;

      const segs = pathPart
        .replace(/\/+$/, '')
        .split('/')
        .filter(Boolean);
      if (!segs.length) return spokenHost;

      // NEVER read long hyphenated news/article slugs aloud (causes clunky 20-second URL reads & TTS timeouts).
      // Speak only the clean root domain; listeners click the exact full link in their browser.
      const dashCount = (pathPart.match(/-/g) || []).length;
      const hasDateOrNumericId = /\/\d{4}\/\d{2}\/|\/\d{5,}\b/.test(pathPart);
      if (pathPart.length > 26 || dashCount >= 3 || segs.length > 2 || hasDateOrNumericId) {
        return spokenHost;
      }

      const spokenSegs = segs.map((s) => speakPathSegment(s));
      return `${spokenHost} slash ${spokenSegs.join(' slash ')}`;
    },
  );
}

const VERB_LIVE_PRE_RE = /\b(to|i|who|people|folks|users|builders|humans|we|you|they|can|will|would|could|should|must|may|might|do|does|did|don['’]t|doesn['’]t|didn['’]t|won['’]t|can['’]t|couldn['’]t|never)\s*$/i;
const VERB_LIVE_POST_RE = /^\s*(?:in\s+(?:atlanta|georgia|decatur|midtown|cabbagetown|inman\s+park|a\s+house|a\s+city|the\s+city|the\s+world|the\s+south|the\s+real\s+world|the\s+same)\b|inside\b|long\b|together\b|forever\b|without\b|off\b|out\b|through\b|by\b|up\s+to\b|with\b|here\b|there\b)/i;
const PLURAL_LIVES_PRE_RE = /\b(our|their|your|my|his|her|its|human|real|everyday|daily|digital|distinct|separate|different|saving|save|saves|saved|changing|change|changes|changed|three|two|four|five|nine|multiple|many|more|few|extra|whole|entire|busy|modern|personal|private|own)\s*$/i;

function fixLiveHomograph(text: string): string {
  // 0. Fix verb "lives" (/lɪvz/, e.g. "it lives in the background", "where Atlanta really lives")
  // so PocketTTS (including cloned Larry am_eric) never mispronounces it as plural noun /laɪvz/.
  let s = text.replace(/\blives\b/gi, (match, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 35), offset);
    const after = full.slice(offset + match.length, offset + match.length + 35);
    // Preserve genuine plural noun ("three lives", "our lives", "four distinct lives", "lives of")
    if (PLURAL_LIVES_PRE_RE.test(before) || /^\s*(?:of\b|are\b|were\b|left\b|matter|depend)/i.test(after)) {
      return match;
    }
    if (/^\s*(?:in\s+the\s+background|on\s+(?:proxmox|hex|vm|disk|metal|hardware|tailscale|forgejo|github|localhost)|locally|offline)/i.test(after)) {
      return 'runs';
    }
    if (/\breally\s*$/i.test(before)) return 'thrives';
    return 'sits';
  });

  // ALL station voices — including Larry (am_eric -> pocket-tts-cloned) — run on PocketTTS,
  // a neural letter-to-sound model with NO phoneme dictionary where raw "live", "lyve", and
  // "lighve" reliably drift to /lɪv/ ("live long and prosper") or "Lyft"/"left".
  // Eliminate broadcast adjective/adverb "live" into natural FM English ("on the air", "on-air",
  // "in real time", "real-time", "active") while preserving genuine /lɪv/ residence verbs.

  // 1. Compound livestream forms -> natural streaming phrases
  s = s.replace(/\blive[- ]?streaming\b/gi, 'streaming in real time');
  s = s.replace(/\blive[- ]?streamed\b/gi, 'streamed in real time');
  s = s.replace(/\blive[- ]?streams\b/gi, 'real-time streams');
  s = s.replace(/\blive[- ]?stream\b/gi, 'real-time stream');

  const matchCase = (src: string, rep: string): string =>
    /^[A-Z]/.test(src) ? rep.charAt(0).toUpperCase() + rep.slice(1) : rep;

  // 2. Explicit broadcast idioms FIRST (prevents double "on the air on air")
  s = s.replace(/\blive\s+on\s+(?:the\s+)?air\b/gi, (m) => matchCase(m, 'on the air'));
  s = s.replace(/\blive\s+on\s+(Nix(?:\s+F\s+M)?|NIX(?:\s+F\s+M)?|Channel\s+\w+|CH\s*\d+|Station\s+\w+|the\s+radio)\b/gi, (m, dest: string) =>
    matchCase(m, `on the air with ${dest}`),
  );
  s = s.replace(/\blive\s+at\s+(Nix(?:\s+F\s+M)?|NIX(?:\s+F\s+M)?)\b/gi, (m, dest: string) =>
    matchCase(m, `on the air at ${dest}`),
  );
  s = s.replace(/\b(we are|we['’]re|you are|you['’]re|they are|they['’]re|it is|it['’]s|that is|that['’]s|coming|back|stay|go|going|went|broadcasting|rolling|here)\s+live\b/gi, '$1 on the air');
  s = s.replace(/\b(call|calling|called|dial|dialing|dialed|tuned|tuning|listen|listening|watch|watching|reporting|joining|checking)\s+(in\s+)?live\b/gi, (_, v: string, p: string = '') => `${v} ${p}on the air`);
  s = s.replace(/\b(answer|answering|ask|asking)(\s+(?:larry|us|them|it|questions?))?\s+live\b/gi, (_, v: string, obj: string = '') => `${v}${obj} on the air`);
  s = s.replace(/\blive\s+from\b/gi, (m) => matchCase(m, 'on the air from'));

  // 3. Adverbial verb + "live" -> "in real time"
  s = s.replace(/\b(running|runs|run|happening|correcting\s+it|fixing\s+it|updating|streaming|working|testing|debugging|shipping|deploying|building)\s+live\b/gi, '$1 in real time');

  // 4. Specific noun/tech phrases
  s = s.replace(/\blive\s+(fm\s+podcast|podcast|tech\s+show|radio\s+show|radio|show|broadcast|question|q\s+and\s+a|drop[- ]in|call|studio)\b/gi, 'on-air $1');
  s = s.replace(/\blive\s+(right\s+now|now|today|tonight)\b/gi, 'active $1');
  s = s.replace(/\blive\s+(in\s+(?:the\s+)?(?:omarchy|catalog|catalogue|repo|browser|terminal|prod|production|studio|booth|background))\b/gi, 'active $1');
  s = s.replace(/\blive\s+(website|websites|site|sites|page|pages|app|apps|tool|tools|plugin|plugins|server|servers|brain|brains|system|systems|instance|instances|demo|demos|preview|previews|mixer|wallpaper|community|sources?|at\b|and\s+working\b)\b/gi, 'active $1');
  s = s.replace(/\blive\s+(metrics|telemetry|data|feed|feeds|hud|dashboard|dashboards|sonar|radar|webgl|hardware|gauges|logs|signal|briefing|update|updates|status|wire|memory|shared|centralized|transcription|dictation|audio|video|theme|sessions?|views?|two[- ]way|reaction|artwork|art|news|b2)\b/gi, 'real-time $1');

  // 5. Predicate "is/are live" (when not followed by a noun already handled above)
  s = s.replace(/\b(is|are|was|were)\s+live(?=$|[.,!?;:\s-])/gi, '$1 on the air');

  // 6. Final catch-all for any remaining adjective/adverb "live" (preserve only clear /lɪv/ verbs)
  s = s.replace(/\blive\b/gi, (match, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 35), offset);
    const after = full.slice(offset + match.length, offset + match.length + 35);
    if (VERB_LIVE_POST_RE.test(after)) return match;
    if (VERB_LIVE_PRE_RE.test(before) && !/^\s*(?:on\s+(?:the\s+)?(?:air|radio|nix)|from\b|right\s+now|today|tonight)/i.test(after)) {
      return match;
    }
    if (/^\s*(?:$|[.,!?;:])/.test(after)) return 'in real time';
    return 'real-time';
  });

  // 7. Keep "a/an" grammatically smooth after substituting vowel-initial "active" / "on-air"
  s = s.replace(/\b(a)\s+(active|on-air)\b/gi, '$1n $2');
  // Collapse any accidental duplicate "on the air on the air"
  s = s.replace(/\bon\s+the\s+air\s+on\s+(?:the\s+)?air\b/gi, 'on the air');

  return s;
}

const READ_PAST_COMPOUND_PRE_RE = /\b(?:well|widely|half|most|best|little|much|seldom|rarely|barely|broadly|extensively|heavily|thoroughly)[-\s]+$/i;
const READ_TECH_POST_RE = /^(?:[-/](?:only|heavy|write|ahead|through|replicas?|mostly|first|back|out|in|only)\b|\s+(?:only|heavy|and\s+write|speeds?|latenc(?:y|ies)|throughput|access|permissions?|operations?|paths?|heads?|locks?|buffers?|caches?|quer(?:y|ies)|requests?|rates?|errors?|limits?|times?|budgets?|loops?|cycles?|patterns?|workloads?|modes?|replicas?|performance|bandwidth)\b)/i;
const READ_NOUN_PRE_RE = /\b(?:must[-\s]+|(?:a|an|the|this|that|one|another)\s+(?:(?:pretty|really|very|super|truly|genuinely)\s+)?(?:good|great|solid|quick|short|long|deep|close|cold|first|second|fascinating|essential|mandatory|required|recommended|worthwhile|fantastic|awesome|brilliant|wild|fun|easy|tough|heavy|light|interesting|compelling|important|useful|helpful|clean|smart|sharp|brief|fast|slow|dirty|phantom|raw|sequential|random|disk|file|memory|cache|database|direct|full|brief)\s+|worth\s+a\s+|sequential\s+|random\s+|dirty\s+|phantom\s+|disk\s+|file\s+|memory\s+|cache\s+)$/i;
const READ_MODAL_OR_INF_PRE_RE = /\b(?:to|will|won['’]t|['’]ll|would|wouldn['’]t|can|can['’]t|cannot|could|couldn['’]t|should|shouldn['’]t|must|mustn['’]t|may|might|shall|do|does|did|don['’]t|doesn['’]t|didn['’]t|let|lets|let['’]s|gonna|wanna|gotta|hafta|please|go|come)(?:\s+(?:not|never|actually|then|really|just|even|still|only|also|always|quickly|barely|ever|probably|definitely|gladly|easily|happily|fully|directly)){0,2}\s*$/i;
const READ_PAST_AUX_PRE_RE = /\b(?:have|has|had|['’]ve|['’]d|is|are|was|were|be|been|being|get|gets|got|gotten|getting|seem|seems|seemed|stay|stays|stayed|remain|remains|remained)(?:\s+(?:not|n['’]t|never|ever|already|just|recently|previously|earlier|actually|finally|barely|hardly|even|still|only|also|really|completely|carefully|widely|thoroughly|half|mostly|partially|seldom|rarely)){0,3}\s*$/i;
const READ_PERFECT_Q_PRE_RE = /\b(?:have|has|had)\s+(?:i|you|we|they|he|she|it|fred|larry|stuart|maya|marcus|devon|anna|claire|nora|vera|anyone|anybody|everyone|someone|[A-Z][a-z]+)(?:\s+(?:ever|never|already|just|really|actually|even|yet)){0,2}\s*$/i;
const READ_PAST_SUBJ_ADV_PRE_RE = /\b(?:i|we|you|they|he|she|it|fred|larry|stuart|maya|marcus|devon|anna|claire|nora|vera|someone|somebody|nobody|everyone|everybody)\s+(?:just|already|recently|previously|earlier|once|finally|actually|literally)\s*$/i;
const READ_3SG_PAST_PRE_RE = /\b(?:he|she|it|fred|larry|stuart|maya|marcus|devon|anna|claire|nora|vera|joe|someone|somebody|nobody|everyone|everybody)\s*$/i;
const READ_HABITUAL_POST_RE = /\b(?:every\s+(?:day|morning|night|week|month|year|hour|time)|daily|weekly|monthly|always|often|usually|regularly|constantly|all\s+the\s+time)\b/i;
const READ_PAST_TIME_POST_RE = /\b(?:yesterday|last\s+(?:night|week|month|year)|earlier\s+today|this\s+morning|an?\s+hour\s+ago|\d+\s+(?:minutes?|hours?|days?|weeks?)\s+ago|back\s+in\s+\d{4})\b/i;

/**
 * Fix the English "read" homograph (/riːd/ present/infinitive/noun vs /rɛd/ past tense/participle).
 * PocketTTS defaults ambiguous "read" to past tense "red" (/rɛd/), causing hosts to say
 * "click to red the breakdown" or "we will red your README". Convert /riːd/ uses to "reed"
 * (matching README -> "reed me") while preserving genuine past-tense/past-participle "read" (/rɛd/).
 * Never alters display transcripts (cleanDisplay stays untouched).
 */
export function fixReadHomograph(text: string): string {
  return text.replace(/\bread\b/gi, (match, offset: number, full: string) => {
    const asReed = () => (match[0] === match[0]!.toUpperCase() && match[0] !== match[0]!.toLowerCase() ? 'Reed' : 'reed');
    const before = full.slice(Math.max(0, offset - 55), offset);
    const after = full.slice(offset + match.length, offset + match.length + 55);

    // 1. Compound past-participle adjectives & "marked as read" -> always /rɛd/ ("read")
    if (READ_PAST_COMPOUND_PRE_RE.test(before) || /\bas\s*$/i.test(before)) {
      return match;
    }

    // 2. Unambiguous /riːd/ tech compounds, noun phrases, infinitives ("to read"), and modals ("will/can/don't read")
    if (READ_TECH_POST_RE.test(after) || READ_NOUN_PRE_RE.test(before) || READ_MODAL_OR_INF_PRE_RE.test(before)) {
      return asReed();
    }

    // 3. Explicit past time markers right after ("read it yesterday", "read that last night") -> /rɛd/
    if (READ_PAST_TIME_POST_RE.test(after)) {
      return match;
    }

    // 4. Passive / perfect auxiliaries ("has read", "have already read", "was read", "been read", "Have you read")
    //    and passive trailing contrast ("being audited, not just read.") -> /rɛd/
    if (
      READ_PAST_AUX_PRE_RE.test(before)
      || READ_PERFECT_Q_PRE_RE.test(before)
      || /\bnot\s+(?:just|merely|only)\s*$/i.test(before)
    ) {
      return match;
    }

    // 5. Subject + explicit past adverb ("I just read", "we already read", "he recently read") -> /rɛd/
    if (READ_PAST_SUBJ_ADV_PRE_RE.test(before)) {
      return match;
    }

    // 6. Plural coordinated subject ("while Larry and a co-host read", "while me and Nora read", "a co-host and I read")
    //    or causative ("let Larry read", "watch Fred read") -> /riːd/
    if (
      /\b(?:and|or)\s+(?:i|a\s+[\w-]+\s+host|a\s+co-host|co-host|larry|stuart|maya|marcus|devon|anna|claire|nora|vera|fred)\s*$/i.test(before)
      || /\b(?:let|lets|make|makes|made|help|helps|helped|watch|watches|watched|hear|hears|heard)\s+[\w'-]+\s*$/i.test(before)
    ) {
      return asReed();
    }

    // 7. 3rd-person singular subject + bare "read" ("he read", "Fred read", "Larry read") is grammatically
    //    past tense in English (present would be "reads") -> /rɛd/
    if (READ_3SG_PAST_PRE_RE.test(before)) {
      return match;
    }

    // 8. Bare "I read ..." -> past tense /rɛd/ unless habitual ("I read Hacker News every morning")
    if (/(?:^|[.!?,;:\s])i\s+$/i.test(before) && !READ_HABITUAL_POST_RE.test(after)) {
      return match;
    }

    // 9. Remaining uses (imperatives, coordinated verbs "open the link and read", "if/when/make sure you read",
    //    "while ... read", etc.) -> /riːd/ ("reed")
    return asReed();
  });
}

const LEAD_METAL_POST_RE = /^(?:[-\s]+(?:pipe|pipes|paint|acid|weight|weights|balloon|solder|free|shielding|lined|shot|sinker|poisoning|crystal|belly))\b/i;
const LEAD_METAL_PRE_RE = /\b(?:(?:made|full|heavy|built)\s+(?:of|as|with)|pencil)\s+$/i;

/**
 * Fix remaining high-frequency English tech/broadcast homographs for PocketTTS:
 * - "lead" (/liːd/ verb/front/time -> "leed" vs metal /lɛd/ "lead")
 * - "bass" (/beɪs/ audio/music -> "base" vs fish /bæs/)
 * - "tear" (/tɛər/ "tear down/apart/wear and tear" -> "tare" vs crying /tɪər/)
 * - "sake" (Japanese drink -> "sah key" ONLY in explicit drink context, never "for God's sake")
 */
export function fixTechHomographs(text: string): string {
  let s = text;

  // 1. "lead" -> "leed" in tech/broadcast/verb contexts (preserve metal lead!)
  s = s.replace(/\blead\b/gi, (match, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 30), offset);
    const after = full.slice(offset + match.length, offset + match.length + 30);
    if (LEAD_METAL_POST_RE.test(after) || LEAD_METAL_PRE_RE.test(before)) return match;
    const isLeed =
      /^\s*(?:time|times|sec|secs|seconds?|engineer|dev|developer|architect|host|singer|guitar|role|story|into|to\b|with\b|by\b|the\b|us\b|you\b|them\b|it\b|out\b|off\b|up\b|on\b|from\b|through\b)/i.test(after)
      || /\b(?:to|will|won['’]t|['’]ll|would|can|can['’]t|could|should|must|may|might|don['’]t|didn['’]t|doesn['’]t|take\s+the|in\s+the|hold\s+the|keep\s+the|tech|team|queued|big|huge|early|commanding|narrow|wide|slight|strong|clear)\s*$/i.test(before);
    if (!isLeed) return match;
    return match[0] === match[0]!.toUpperCase() && match[0] !== match[0]!.toLowerCase() ? 'Leed' : 'leed';
  });

  // 2. Audio/music "bass" (/beɪs/) -> "base"
  s = s.replace(/\b(sub)[-\s]+bass\b/gi, '$1 base');
  s = s.replace(/\bbass([-\s]+(?:drop|drops|line|lines|boost|boosted|heavy|guitar|speaker|speakers|beat|beats|drum|drums|hit|hits|note|notes|freq|frequency|frequencies|response|kick|punch|groove|thump|riff))\b/gi, 'base$1');
  s = s.replace(/\b(heavy|deep|punchy|thumping|pumping|booming|low|tight|warm|fat|massive|drop\s+the|crank\s+the|feel\s+the)\s+bass\b/gi, '$1 base');
  s = s.replace(/\bbassline(s?)\b/gi, 'base line$1');

  // 3. "tear down / tear apart / wear and tear" (/tɛər/) -> "tare"
  s = s.replace(/\btear(\s+(?:down|apart|up|through|into|off|out|open))\b/gi, 'tare$1');
  s = s.replace(/\b(wear\s+and)\s+tear\b/gi, '$1 tare');
  s = s.replace(/\bteardown(s?)\b/gi, 'tare down$1');

  // 4. Japanese drink "sake" -> "sah key" ONLY in clear drink/Tokyo context (never "for God's sake")
  s = s.replace(/\b(warm|cold|hot|chilled|cup\s+of|glass\s+of|shot\s+of|shots\s+of|bottle\s+of|sipping|drinking|pour(?:ing|ed)?|ordered|local|tokyo|japanese|izakaya|too\s+much)\s+sake\b/gi, '$1 sah key');
  s = s.replace(/\bsake\s+(bar|bars|bomb|bombs|cup|cups|flight|flights|tasting|bottle|bottles|brewery)\b/gi, 'sah key $1');

  return s;
}

const BASE_CORRECTIONS: Array<[RegExp, string]> = [
  [/\bblue\s*ally\b/gi, ''],
  [/\b127\.0\.0\.1\b/g, 'one twenty seven dot zero dot zero dot one'],
  [/\b127\s+dot\s+0\s+dot\s+0\s+dot\s+1\b/gi, 'one twenty seven dot zero dot zero dot one'],
  // PocketTTS letter-to-sound reads "ea" in sweat* as /iː/ ("sweeting"); force short /ɛ/ while keeping transcript display intact
  [/\bsweating\b/gi, 'swetting'],
  [/\bsweated\b/gi, 'swetted'],
  [/\bsweaty\b/gi, 'swetty'],
  [/\bsweats\b/gi, 'swets'],
  [/\bsweaters\b/gi, 'swetters'],
  [/\bsweater\b/gi, 'swetter'],
  [/\bsweatshirts\b/gi, 'swet shirts'],
  [/\bsweatshirt\b/gi, 'swet shirt'],
  [/\bsweat\b/gi, 'swet'],
  // PocketTTS letter-to-sound reads short "nah" with a flat/clipped vowel (/æ/ or /ʌ/) on several voices;
  // lowercase "naah" forces a clean open /ɑː/ ("naa", rhyming with "blah") across all 9 voices without
  // ever triggering ALL-CAPS letter spelling ("N-A-A"), while keeping transcript display intact ("nah").
  [/\bnah+\b/gi, 'naah'],
  // Audited PocketTTS slang traps (raw "pwned" -> "pond", "uhg" -> "OGG"/"erg"; "uhh" keeps natural groan)
  [/\bpwned\b/gi, 'poaned'],
  [/\bugh\b/gi, 'uhh'],
  // Channel shorthand & versioned model names (CH 01 -> Channel 1, bare uppercase CH -> channel, Qwen4 -> Kwen 4)
  [/\b(?:CH|Ch)\s*0?([12])\b/g, 'Channel $1'],
  [/\bCH\b/g, 'channel'],
  [/\bQwen(\d+(?:\.\d+)?)\b/gi, 'Kwen $1'],
  ...UNIT_RULES,
];

const CORRECTIONS: Array<[RegExp, string]> = [...BASE_CORRECTIONS, ...LEXICON_RULES];
const ELEVENLABS_CORRECTIONS: Array<[RegExp, string]> = [...BASE_CORRECTIONS, ...ELEVENLABS_LEXICON_RULES];

function smoothVersionsAndSymbols(text: string): string {
  let s = text;
  // Release-candidate version strings: 4.6rc1 / v4.6.0-rc3 -> "4 point 6 R C 3", standalone rc3 -> "R C 3"
  s = s.replace(/\bv?(\d+)\.(\d+)(?:\.(\d+))?[- ]?rc(\d+)\b/gi, (_, maj: string, min: string, patch: string | undefined, rc: string) =>
    patch && patch !== '0'
      ? `${maj} point ${min} point ${patch} R C ${rc}`
      : `${maj} point ${min} R C ${rc}`,
  );
  s = s.replace(/\brc(\d+)\b/gi, 'R C $1');
  // Model quantization tags (covers both underscore and squashed forms like Q4_K_M / Q4KM / Q8_0 / Q80)
  s = s.replace(/\bQ([2-8])_?K(?:_?([SML]|XL|XS))?\b/gi, (_, bits: string, tier: string | undefined) =>
    tier ? `Q ${bits} K ${tier.toUpperCase()}` : `Q ${bits} K`,
  );
  s = s.replace(/\bQ([2-8])_?0\b/gi, 'Q $1 zero');
  // Linux network interfaces (prevents PocketTTS saying "tailscaliu" for tailscale0!)
  s = s.replace(/\b(tailscale|eth|wlan|wg|tun|tap|vmbr)(\d+)\b/gi, (_, iface: string, num: string) => {
    const low = iface.toLowerCase();
    const spokenNum = num === '0' ? 'zero' : num;
    if (low === 'wlan') return `W lan ${spokenNum}`;
    if (low === 'wg') return `wireguard ${spokenNum}`;
    if (low === 'vmbr') return `V M bridge ${spokenNum}`;
    return `${low} ${spokenNum}`;
  });
  // Expand semantic/version strings: v2.14.3 -> "version 2 point 14 point 3", 6.12.1 -> "6 point 12 point 1"
  // (skip 4-octet IPv4 addresses like 127.0.0.1)
  s = s.replace(/\bv(\d+(?:\.\d+){1,2})\b/gi, (_, ver: string) => `version ${ver.replace(/\./g, ' point ')}`);
  s = s.replace(/(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g, '$1 point $2 point $3');
  // Bare throughput/rate units BEFORE generic slash smoothing turns "tok/s" into "tok and s"
  s = s
    .replace(/\btok\/s\b/gi, 'tokens per second')
    .replace(/\breq\/s\b/gi, 'requests per second')
    .replace(/\bops\/s\b/gi, 'operations per second')
    .replace(/\bTiB\/s\b/g, 'tebibytes per second')
    .replace(/\bGiB\/s\b/g, 'gibibytes per second')
    .replace(/\bMiB\/s\b/g, 'mebibytes per second')
    .replace(/\bKiB\/s\b/g, 'kibibytes per second')
    .replace(/\bTB\/s\b/g, 'terabytes per second')
    .replace(/\bGB\/s\b/g, 'gigabytes per second')
    .replace(/\bMB\/s\b/g, 'megabytes per second')
    .replace(/\bKB\/s\b/g, 'kilobytes per second');
  // Expand code/doc filenames (CHANGELOG.md -> "Changelog dot M D", radio.liq -> "radio dot lick", server.ts -> "server dot T S")
  const FILE_EXT_SPOKEN: Record<string, string> = {
    md: 'M D', ts: 'T S', tsx: 'T S X', js: 'J S', jsx: 'J S X', mjs: 'M J S', cjs: 'C J S',
    json: 'jay sawn', jsonl: 'jay sawn L', yaml: 'yammel', yml: 'yammel', toml: 'tommel',
    sh: 'S H', py: 'pie', rs: 'R S', sql: 'sequel', css: 'C S S', scss: 'S C S S',
    html: 'H T M L', xml: 'X M L', csv: 'C S V', conf: 'conf', cfg: 'config', ini: 'I N I',
    env: 'env', liq: 'lick', lua: 'loo ah', nix: 'nix', zig: 'zig', wasm: 'wazum',
  };
  s = s.replace(
    /\b([A-Za-z][A-Za-z0-9_-]{1,36})\.(md|ts|tsx|js|jsx|mjs|cjs|json|jsonl|yaml|yml|toml|sh|py|rs|sql|css|scss|html|xml|csv|conf|cfg|ini|env|liq|lua|nix|zig|wasm)\b/gi,
    (full, stem: string, ext: string) => {
      const lowFull = full.toLowerCase();
      if (lowFull === 'readme.md' || lowFull === 'lobste.rs') return full; // handled by LEXICON_RULES
      const spExt = FILE_EXT_SPOKEN[ext.toLowerCase()] || ext;
      const cleanStem = /^[A-Z]{2,}$/.test(stem) && !KNOWN_ACRONYMS.has(stem) ? stem[0]! + stem.slice(1).toLowerCase() : stem;
      return `${cleanStem} dot ${spExt}`;
    },
  );
  // Standalone short version tags (v0..v9, V0..V9 -> "V 8") and short uppercase tech codes (B2, S1, X2, T3, N1, Q4, KB7, L5P)
  s = s.replace(/\b[vV](\d{1,2})\b/g, 'V $1');
  s = s.replace(/\b(B2|S1|X2|T3|N1|Q4|Q8)\b/g, (_, code: string) => `${code[0]} ${code.slice(1)}`);
  s = s.replace(/\b(KB7|L5P)\b/g, (_, code: string) => code.split('').join(' '));
  // Spoken rates like "20k/gpu", "100/sec", "5/min", "10/user" -> "per"
  s = s.replace(/\b(\d+(?:\.\d+)?[kKmMbB]?)\/(gpu|cpu|node|core|host|user|sec|second|min|minute|hr|hour|day|month|year|token|req|request)\b/gi, '$1 per $2');
  // Spoken operators & technical symbols
  s = s
    .replace(/\s*(?:->|=>)\s*/g, ' to ')
    .replace(/\s*>=\s*/g, ' greater than or equal to ')
    .replace(/\s*<=\s*/g, ' less than or equal to ')
    .replace(/\s*!=\s*/g, ' not equal to ')
    .replace(/\s*&&\s*/g, ' and ')
    .replace(/\s+[&+]\s+/g, ' and ')
    .replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')
    .replace(/#(\d+)\b/g, 'number $1')
    .replace(/\b(\d+)\/(\d+)\b/g, '$1 of $2');
  return s;
}

function smoothBroadcastCadence(text: string): string {
  let s = text
    // Smooth any remaining mid-word slashes (like "FP4/BF16" or "read/write") after URL & lexicon passes
    .replace(/([A-Za-z0-9])\/([A-Za-z0-9])/g, '$1 and $2')
    // Turn short parenthetical asides into natural comma-paused spoken clauses
    .replace(/\(([^()]{2,65})\)/g, ', $1, ')
    // Semicolons and mid-sentence colons pause smoother as commas for neural TTS
    .replace(/\s*;\s*/g, ', ')
    .replace(/([A-Za-z0-9]):\s+/g, '$1, ')
    // Collapse awkward repeated or trailing punctuation
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/,\s*,+/g, ', ')
    .replace(/\s+([,!?])/g, '$1')
    .replace(/\.{4,}/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
  // Ensure every spoken turn ends with clean terminal punctuation so PocketTTS resolves intonation smoothly
  if (s && !/[.!?]$/.test(s)) {
    s += '.';
  }
  return s;
}

const US_STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri',
  MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
  OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  DC: 'D C',
};

const COUNTRY_CODE_NAMES: Record<string, string> = {
  US: 'the United States', UK: 'the U K', GB: 'the U K', NL: 'the Netherlands',
  DK: 'Denmark', IE: 'Ireland', DE: 'Germany', FR: 'France', FI: 'Finland',
  SE: 'Sweden', NO: 'Norway', AU: 'Australia', NZ: 'New Zealand', JP: 'Japan',
  BR: 'Brazil', ES: 'Spain', IT: 'Italy', CH: 'Switzerland', PL: 'Poland',
  SG: 'Singapore', KR: 'South Korea', BE: 'Belgium', AT: 'Austria', PT: 'Portugal',
  MX: 'Mexico', CZ: 'Czechia', ZA: 'South Africa', IL: 'Israel', TW: 'Taiwan',
};

// Expand "Rocklin, CA" / "Rocklin CA" -> "Rocklin, California", "Copenhagen, 84, DK" -> "Copenhagen, Denmark"
// so PocketTTS never reads postal codes like CA ("Cah") or DK ("dick") literally.
export function expandSpokenGeoAbbreviations(text: string): string {
  let s = text;
  // 1. "City, <2-letter/numeric sub-region>, <ISO2 country>" (e.g. "Copenhagen, 84, DK", "Amsterdam, NH, NL", "Dublin, L, IE")
  s = s.replace(
    /(\b[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}),\s*(?:[0-9]{1,3}|[A-Z]{1,2}),\s*([A-Z]{2})\b/g,
    (full, city: string, cc: string) => {
      if (cc === 'CA') return `${city}, Canada`;
      const country = COUNTRY_CODE_NAMES[cc];
      return country ? `${city}, ${country}` : full;
    },
  );
  // 2. "City, <US_STATE>" or "City <US_STATE>" (Title-Case city only so shouted ALL-CAPS like "DAMN IT!" never becomes "Damn, Italy!")
  s = s.replace(
    /(\b[A-Z][a-z.'-]+(?:\s+[A-Z][a-z.'-]+){0,2})(?:,\s*|\s+)([A-Z]{2})(?=(?:[,.;:!?)}\]]|\s+(?:and|or|in|on|from|right|tuning|checking|listening|tonight|today|this|for|with|at|out|over)\b|$))/g,
    (full, city: string, code: string) => {
      if (US_STATE_NAMES[code]) return `${city}, ${US_STATE_NAMES[code]}`;
      if (COUNTRY_CODE_NAMES[code]) return `${city}, ${COUNTRY_CODE_NAMES[code]}`;
      return full;
    },
  );
  return s;
}

const NON_STAGE_LY_WORDS = new Set([
  'daily', 'weekly', 'monthly', 'yearly', 'hourly', 'quarterly', 'only', 'early',
  'family', 'italy', 'sicily', 'reply', 'supply', 'assembly', 'bitly', 'calendly',
  'fastly', 'netlify', 'plotly', 'grammarly', 'holy', 'ugly', 'ally', 'rally',
  'tally', 'belly', 'jelly', 'kelly', 'molly', 'polly', 'sally', 'billy', 'willy',
  'lilly', 'lily', 'july', 'fly', 'sly', 'ply',
]);

const LAUGH_CUE_INNER =
  '(?:(?:soft|light|quiet|little|short|nervous|warm|gentle|brief|quick)\\s+)?(?:giggle(?:s|ing)?|laugh(?:s|ing)?(?:\\s+(?:softly|quietly|warmly|out\\s+loud|hard))?)';
const CHUCKLE_CUE_INNER =
  '(?:(?:dry|soft|quiet|low|short|wry|slight|little|brief)\\s+)?(?:chuckle(?:s|ing)?|snicker(?:s|ing)?|dry\\s+laugh(?:s|ing)?)';
const EXCITED_CUE_INNER =
  '(?:(?:very|super|genuinely|visibly|audibly)\\s+)?(?:excitedly|enthusiastically|eagerly|gleefully|happily|cheerfully|animatedly|excited|with\\s+excitement)';
const GENERAL_STAGE_CUE_INNER =
  '(?:(?:soft|quiet|deep|long|short|brief|heavy|slight|half|barely|trying\\s+not\\s+to|with\\s+a|dramatic|visibly|audibly)\\s+)?' +
  '(?:giggle(?:s|ing)?|laugh(?:s|ing|ter)?|chuckle(?:s|ing)?|snicker(?:s|ing)?|snort(?:s|ing)?|scoff(?:s|ing)?|smirk(?:s|ing)?|' +
  'grin(?:s|ning)?|wink(?:s|ing)?|sigh(?:s|ing)?|groan(?:s|ing)?|whisper(?:s|ing|ed)?|' +
  'shout(?:s|ing)?|yell(?:s|ing)?|gasp(?:s|ing)?|cough(?:s|ing)?|pause(?:s|ing)?|' +
  'beat|a\\s+beat|deadpan|hushed|clears?\\s+throat|taps?\\s+(?:mic|desk|fingers|table)|leans?\\s+(?:in|forward|back)|' +
  'eyes?\\s+(?:narrow(?:s|ing)?|widen(?:s|ing)?|roll(?:s|ing)?)|rolls?\\s+eyes?|narrows?\\s+eyes?|' +
  'stares?(?:\\s+(?:blankly|intently|in\\s+disbelief|at\\s+\\w+))?|blinks?(?:\\s+twice|\\s+slowly)?|squints?|' +
  'crosses?\\s+arms|sips?\\s+(?:coffee|espresso|tea|water)|takes?\\s+a\\s+(?:sip|deep\\s+breath)|' +
  'air\\s+quotes|raises?\\s+eyebrows?|shakes?\\s+head|nods?|shrugs?|claps?|applause|cheering|drumroll|' +
  'excited|amused|impressed|skeptical|sarcastic|playful|serious|dramatic|under\\s+(?:his\\s+|her\\s+|their\\s+)?breath|' +
  'to\\s+self|off\\s+mic|on\\s+mic|into\\s+mic|with\\s+(?:excitement|a\\s+grin|a\\s+smirk|a\\s+chuckle|a\\s+laugh|a\\s+sigh))' +
  '(?:\\s+(?:softly|quietly|warmly|out\\s+loud|hard|dramatically|nervously|sarcastically|dryly|heavily|loudly|slowly|awkwardly|in\\s+disbelief))?';

// Catches whole-line bare stage actions that leaked without parentheses/asterisks (e.g. "Maya: sighs dramatically" or "Maya: eyes narrowing")
const PURE_STAGE_LINE_RE = new RegExp(`^[\\s.,!?;:—–-]*${GENERAL_STAGE_CUE_INNER}[\\s.,!?;:—–-]*$`, 'i');

export function isPureStageDirection(text: string): boolean {
  const s = String(text || '').replace(/[*_()[\]]/g, '').trim();
  if (!s) return true;
  if (PURE_STAGE_LINE_RE.test(s)) return true;
  if (/^[a-z]{4,20}ly[.!?]?$/i.test(s) && !NON_STAGE_LY_WORDS.has(s.replace(/[.!?]+$/, '').toLowerCase())) {
    return true;
  }
  return false;
}

const LEADING_LAUGH_RE = new RegExp(`^\\s*(?:\\(\\s*${LAUGH_CUE_INNER}\\s*\\)|\\[\\s*${LAUGH_CUE_INNER}\\s*\\]|\\*\\s*${LAUGH_CUE_INNER}\\s*\\*)\\s*`, 'i');
const LEADING_CHUCKLE_RE = new RegExp(`^\\s*(?:\\(\\s*${CHUCKLE_CUE_INNER}\\s*\\)|\\[\\s*${CHUCKLE_CUE_INNER}\\s*\\]|\\*\\s*${CHUCKLE_CUE_INNER}\\s*\\*)\\s*`, 'i');
const EXCITED_TAG_RE = new RegExp(`(?:\\(\\s*${EXCITED_CUE_INNER}\\s*\\)|\\[\\s*${EXCITED_CUE_INNER}\\s*\\]|\\*\\s*${EXCITED_CUE_INNER}\\s*\\*)`, 'gi');
const ANY_STAGE_TAG_RE = new RegExp(`(?:\\(\\s*${GENERAL_STAGE_CUE_INNER}\\s*\\)|\\[\\s*${GENERAL_STAGE_CUE_INNER}\\s*\\]|(?<!\\*)\\*\\s*${GENERAL_STAGE_CUE_INNER}\\s*\\*(?!\\*))`, 'gi');
const SINGLE_ADVERB_STAGE_RE = /(?:\(\s*([a-z]{4,20}ly)\s*\)|\[\s*([a-z]{4,20}ly)\s*\]|(?<!\*)\*\s*([a-z]{4,20}ly)\s*\*(?!\*))/gi;
// Broadcast/orbital radio timing & SFX stage directions the LLM sometimes leaks verbatim
// (e.g. "(two second delay)", "(2-second delay)", "[quindar beep]", "(radio static)", "(pause)")
const RADIO_TIMING_STAGE_TAG_RE =
  /(?:\([^)]{2,64}\)|\[[^\]]{2,64}\]|(?<!\*)\*[^*\n]{2,64}\*(?!\*))/g;
const RADIO_TIMING_STAGE_KEYWORDS_RE =
  /\b(?:(?:one|two|three|four|five|\d+)(?:\s*[-–]\s*|\s+)(?:sec(?:ond)?s?|s)\s+(?:delay|pause|gap|lag|silence)|delay|quindar|beep(?:s|ing)?|tone|static|crackle(?:s|ing)?|radio\s+(?:hiss|click|delay|pause|beep|tone|check|interference)|mic\s+(?:click|key|check|cut|static)|eva\s+(?:helmet|mic|suit)|calling\s+from\s+atlanta|over\s+radio|transmission\s+(?:delay|pause|beep)|brief\s+(?:pause|silence|delay)|long\s+(?:pause|silence|delay)|short\s+(?:pause|silence|delay)|awkward\s+(?:pause|silence)|dead\s+air|sfx)\b/i;

/**
 * Strip acting/script stage directions like `(giggles)`, `(excitedly)`, `(dry laugh)`,
 * `*chuckles*`, `[whispers]` so hosts NEVER read stage directions aloud on air.
 * Leading laughter cues become natural spoken `Haha, ` / `Heh, ` and `(excitedly)` cues
 * elevate the first sentence punctuation to `!` so PocketTTS delivers excited prosody.
 */
export function stripStageDirections(raw: string): string {
  let text = raw;
  let hadExcitedCue = false;
  let leadingLaughPrefix = '';

  if (EXCITED_TAG_RE.test(text)) {
    hadExcitedCue = true;
    EXCITED_TAG_RE.lastIndex = 0;
    text = text.replace(EXCITED_TAG_RE, ' ');
  }

  if (LEADING_LAUGH_RE.test(text)) {
    text = text.replace(LEADING_LAUGH_RE, '');
    leadingLaughPrefix = 'Haha, ';
  } else if (LEADING_CHUCKLE_RE.test(text)) {
    text = text.replace(LEADING_CHUCKLE_RE, '');
    leadingLaughPrefix = 'Heh, ';
  }

  text = text.replace(ANY_STAGE_TAG_RE, ' ');
  text = text.replace(RADIO_TIMING_STAGE_TAG_RE, (full) => (RADIO_TIMING_STAGE_KEYWORDS_RE.test(full) ? ' ' : full));
  text = text.replace(SINGLE_ADVERB_STAGE_RE, (full, p1?: string, p2?: string, p3?: string) => {
    const word = (p1 || p2 || p3 || '').toLowerCase();
    if (!word || NON_STAGE_LY_WORDS.has(word)) return full;
    return ' ';
  });

  // Strip bare leading action words or leaked delay prefixes like "Two second delay, ..." / "Groans, ..."
  text = text
    .replace(/^(?:(?:one|two|three|four|five|\d+)(?:\s*[-–]\s*|\s+)(?:sec(?:ond)?s?|s)\s+(?:radio\s+|quindar\s+|nasa\s+)?(?:delay|pause)|quindar\s+beep|radio\s+static)[,:\s–—-]+(?=[A-Za-z"'])/i, '')
    .replace(/^(?:groans|laughs|chuckles|sighs|giggles|snickers|scoffs|smirks|blinks)(?:\s+(?:dramatically|softly|quietly|nervously|heavily|loudly|dryly))?[,:\s]+(?=[A-Za-z"'])/i, '')
    .replace(/^(?:eyes\s+narrowing|rolls\s+eyes|leans\s+in|shakes\s+head|clears\s+throat)[,:\-]+\s*/i, '')
    .replace(/^(?:excitedly|sarcastically|dryly|deadpan|enthusiastically|playfully|warmly|dramatically)[,:\-]+\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  // If the entire turn was a bare acting direction ("sighs dramatically", "eyes narrowing", "Dramatically."), return empty so parsers drop it!
  if (isPureStageDirection(text)) return '';

  if (leadingLaughPrefix && text && !/^(?:ha+h?a*|heh|lol)\b/i.test(text)) {
    text = `${leadingLaughPrefix}${text}`;
  }

  // If the script asked for `(excitedly)` and the opening sentence ended in a flat period,
  // elevate it to `!` so PocketTTS delivers genuine vocal excitement instead of flat prose.
  if (hadExcitedCue && text && !/[!?]/.test(text.slice(0, 120))) {
    text = text.replace(/^([^.!?]{4,120})\.(?=\s|$)/, '$1!');
  }

  return text;
}

const CAMEL_BRAND_ALLOWLIST = new Set([
  'iphone', 'ipad', 'icloud', 'itunes', 'ebay', 'openai', 'github', 'youtube',
  'javascript', 'typescript', 'postgresql', 'pytorch', 'devops', 'fastapi',
  'duckdb', 'clickhouse', 'graphql', 'webrtc', 'webgpu', 'nixos', 'macos',
  'ios', 'pcloud', 'ublock', 'mdns', 'ebpf', 'vllm', 'xai', 'airpods',
  'blueferry', 'omasheets', 'omavoice', 'omadesign', 'omawrite', 'esphome',
  'coredns', 'gnupg', 'chacha20', 'poly1305', 'glusterfs', 'system76',
]);

/**
 * Algorithmic fallback for unseen tech/code tokens AFTER the main lexicon pass:
 * - Splits snake_case identifiers ("foo_bar_baz" -> "foo bar baz")
 * - Splits lower-start camelCase code identifiers ("strictNullChecks" -> "strict null checks")
 * - Expands unknown Linux *ctl commands ("virtctl" -> "virt control")
 */
const SPOKEN_ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const SPOKEN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];

function spokenInt0to59(n: number): string {
  if (n < 20) return SPOKEN_ONES[n] ?? String(n);
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return ones === 0 ? (SPOKEN_TENS[tens] ?? String(n)) : `${SPOKEN_TENS[tens]} ${SPOKEN_ONES[ones]}`;
}

const STANDALONE_TZ_NAMES: Record<string, string> = {
  EST: 'Eastern Standard Time',
  EDT: 'Eastern Daylight Time',
  CST: 'Central Standard Time',
  CDT: 'Central Daylight Time',
  MST: 'Mountain Standard Time',
  MDT: 'Mountain Daylight Time',
  PST: 'Pacific Standard Time',
  PDT: 'Pacific Daylight Time',
  AKST: 'Alaska Standard Time',
  AKDT: 'Alaska Daylight Time',
  HST: 'Hawaii Standard Time',
  CEST: 'Central European Summer Time',
  CET: 'Central European Time',
  EEST: 'Eastern European Summer Time',
  EET: 'Eastern European Time',
  JST: 'Japan Standard Time',
  KST: 'Korea Standard Time',
  SGT: 'Singapore Time',
  AEDT: 'Australian Eastern Daylight Time',
  AEST: 'Australian Eastern Standard Time',
  ACDT: 'Australian Central Daylight Time',
  ACST: 'Australian Central Standard Time',
  AWST: 'Australian Western Standard Time',
  NZDT: 'New Zealand Daylight Time',
  NZST: 'New Zealand Standard Time',
  GMT: 'Greenwich Mean Time',
  UTC: 'U T C',
};

// Ambiguous timezone codes that collide with Linux/tech/English terms (CT = Proxmox container,
// AST = Abstract Syntax Tree, COT = Chain of Thought, SAST = security scan, BST = Binary Search Tree,
// WET/WEST = English words) are expanded ONLY right after a spoken clock time!
const CONTEXT_ONLY_TZ_NAMES: Record<string, string> = {
  ET: 'Eastern Time',
  CT: 'Central Time',
  MT: 'Mountain Time',
  PT: 'Pacific Time',
  AST: 'Atlantic Standard Time',
  ADT: 'Atlantic Daylight Time',
  WET: 'Western European Time',
  WEST: 'Western European Summer Time',
  BST: 'British Summer Time',
  BRT: 'Brasilia Time',
  COT: 'Colombia Time',
  SAST: 'South Africa Time',
  IST: 'India Standard Time',
};

/**
 * Teach BOTH PocketTTS hosts AND Fred's ElevenLabs v4 voice to speak broadcast clock times
 * and time zones cleanly (fixes PocketTTS smashing "6:05 AM EST" into "6.05 AMS" and raw
 * machine offsets like "GMT+11", "GMT-5", "GMT+0"). Never alters display transcripts.
 */
export function expandSpokenTimesAndTimezones(text: string): string {
  let s = text;

  // 1. Explicit clock times with minutes + AM/PM: "6:05 AM" -> "six oh five A M", "10:00 PM" -> "ten P M"
  s = s.replace(
    /\b(1[0-2]|0?[1-9]):([0-5]\d)\s*(a\.?m\.?|p\.?m\.?)(?![A-Za-z0-9])/gi,
    (_full, hrStr: string, minStr: string, periodRaw: string) => {
      const hr = Number(hrStr);
      const min = Number(minStr);
      const period = periodRaw.toLowerCase().startsWith('a') ? 'A M' : 'P M';
      const spokenHr = spokenInt0to59(hr);
      if (min === 0) return `${spokenHr} ${period}`;
      if (min < 10) return `${spokenHr} oh ${spokenInt0to59(min)} ${period}`;
      return `${spokenHr} ${spokenInt0to59(min)} ${period}`;
    },
  );

  // 2. Hour-only clock times with AM/PM: "3 PM" -> "three P M", "11 a.m." -> "eleven A M"
  s = s.replace(
    /\b(1[0-2]|0?[1-9])\s*(a\.?m\.?|p\.?m\.?)(?![A-Za-z0-9])/gi,
    (_full, hrStr: string, periodRaw: string) => {
      const hr = Number(hrStr);
      const period = periodRaw.toLowerCase().startsWith('a') ? 'A M' : 'P M';
      return `${spokenInt0to59(hr)} ${period}`;
    },
  );

  // 3. Explicit numeric GMT/UTC offsets: "GMT+11" -> "G M T plus eleven", "GMT+0" -> "Greenwich Mean Time"
  s = s.replace(
    /\b(GMT|UTC)\s*([+-])\s*(\d{1,2})(?::([0-5]\d))?\b/g,
    (_full, base: string, sign: string, hrsStr: string, minsStr?: string) => {
      const hrs = Number(hrsStr);
      const mins = minsStr ? Number(minsStr) : 0;
      if (hrs === 0 && mins === 0) {
        return base === 'GMT' ? 'Greenwich Mean Time' : 'U T C';
      }
      const spokenBase = base === 'GMT' ? 'G M T' : 'U T C';
      const spokenSign = sign === '+' ? 'plus' : 'minus';
      const spokenHrs = spokenInt0to59(hrs);
      if (mins > 0) {
        return `${spokenBase} ${spokenSign} ${spokenHrs} ${mins < 10 ? `oh ${spokenInt0to59(mins)}` : spokenInt0to59(mins)}`;
      }
      return `${spokenBase} ${spokenSign} ${spokenHrs}`;
    },
  );

  // 4. Context-only uppercase timezone codes right after a spoken clock time ("three P M ET" -> "three P M Eastern Time")
  const ctxKeys = Object.keys(CONTEXT_ONLY_TZ_NAMES).sort((a, b) => b.length - a.length).join('|');
  s = s.replace(
    new RegExp(`\\b(A M|P M|o'clock|noon|midnight)\\s+(${ctxKeys})\\b`, 'g'),
    (_full, timeTail: string, code: string) => `${timeTail} ${CONTEXT_ONLY_TZ_NAMES[code] || code}`,
  );

  // 5. Unambiguous standalone uppercase timezone abbreviations ("EST" -> "Eastern Standard Time", "JST" -> "Japan Standard Time")
  const tzKeys = Object.keys(STANDALONE_TZ_NAMES).sort((a, b) => b.length - a.length).join('|');
  s = s.replace(
    new RegExp(`(?<![A-Za-z0-9_])(${tzKeys})(?![A-Za-z0-9_])`, 'g'),
    (_full, code: string) => STANDALONE_TZ_NAMES[code] || code,
  );

  return s;
}

export function expandUnknownCodeIdentifiers(text: string, isElevenLabs = false): string {
  const activeLexicon = isElevenLabs ? ELEVENLABS_LEXICON_RULES : LEXICON_RULES;
  const applyLexiconToFragment = (frag: string): string => {
    let out = frag;
    for (const [re, rep] of activeLexicon) {
      out = out.replace(re, rep);
    }
    return out;
  };
  let s = text;
  // 1. Unknown snake_case identifiers -> clean spoken words (and apply lexicon so omarchy_tableau -> "omartchi tableau")
  s = s.replace(/\b([A-Za-z0-9]+(?:_[A-Za-z0-9]+)+)\b/g, (m) => applyLexiconToFragment(m.replace(/_+/g, ' ')));
  // 2. Strip any remaining stray standalone underscores
  s = s.replace(/_/g, '');
  // 3. Lowercase-initial camelCase code identifiers (e.g., strictNullChecks, startSec, prewarmSfxCache)
  s = s.replace(/\b([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)\b/g, (word) => {
    if (CAMEL_BRAND_ALLOWLIST.has(word.toLowerCase())) return word;
    const parts = word
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/\s+/)
      .map((p) => {
        const low = p.toLowerCase();
        if (low === 'sfx') return 'S F X';
        if (low === 'url' || low === 'urls') return low === 'urls' ? 'U R Ls' : 'U R L';
        if (low === 'sec') return 'seconds';
        if (low === 'id') return 'I D';
        return low;
      });
    return applyLexiconToFragment(parts.join(' '));
  });
  // 4. Unknown Linux *ctl CLI tools (e.g., virtctl -> "virt control")
  s = s.replace(/\b([a-z]{3,14})ctl\b/g, '$1 control');
  return s;
}

const STATION_NAME = /\b(?:nix|n[. ]+i[. ]+x\.?|nicks|nike['’]?s)\s*[-/]?\s*f\.?\s*m\b/gi;

// "Nix" rhymes with "sticks". Use the familiar word "Nicks" only at the
// speech boundary. URL expansion, the tech lexicon and "live on Nix" need
// the original spelling first. The prerecorded DJ scripts already contain
// performance cues and phonetics, so they use just this final step.
export function pronounceNixForSpeech(text: string): string {
  return text
    .replace(/\bradio dot nixfred dot com\b/gi, 'Nicks F M dot com')
    .replace(STATION_NAME, 'Nicks F M')
    .replace(/\bnixfred\b/gi, 'Nicks Fred')
    // Only split known project names. A catch-all prefix would corrupt Nixon and Nixie.
    .replace(/\bnix(bash|core|deep|net|station|ville|web)\b/gi, 'Nicks $1')
    .replace(/\bnix\b/gi, 'Nicks');
}

// The shared lexicon (including spoken URLs) emits "omartchi". The DJ scripts
// also use "Omachee" and "Oh-MAH-chee". Keep Infomarchy and Sonomarchy intact.
function pronounceFredOmarchy(text: string): string {
  return text.replace(/\b(?:omarchy|omartchi|omachee|oh-mah-chee)\b/gi, 'Oh-ma-che');
}

export function pronounceFredDjScript(text: string): string {
  return pronounceNixForSpeech(pronounceFredOmarchy(text));
}

export function prepareForTts(
  raw: string,
  voice = '',
  opts: { preserveLive?: boolean; neuralLexicon?: boolean } = {},
): string {
  let text = stripStageDirections(scrubNonLatinForSpeech(sanitizeStaleVersions(stripMarkdownLinks(raw))))
    .replace(/```[\s\S]*?```/g, ' ')
    // Normalize curly Unicode quotes (prevents PocketTTS distorting opening syllables like “Run -> "ruin")
    .replace(/[“”]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/"/g, ' ')
    .replace(/\bx86[_-]64\b/gi, 'X eighty six sixty four')
    .replace(/\s*(?:->|=>)\s*/g, ' to ')
    .replace(/\s*>=\s*/g, ' greater than or equal to ')
    .replace(/\s*<=\s*/g, ' less than or equal to ')
    // Strip markdown formatting symbols while preserving internal snake_case underscores until after LEXICON_RULES
    .replace(/(^|\s)_([^_\s][^_]*?)_(?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/[*`#>~|]/g, '')
    .replace(/\[[^\]]{1,40}\]/g, ' ')
    .replace(/[—–]/g, ', ')
    .replace(/\bStation\s+NIX[- ]1\b/gi, 'Station Nix One')
    .replace(/\b24\/7\b/g, 'twenty four seven')
    .replace(/\bhttps?:\/\/(www\.)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Expand EVERY URL/domain/path cleanly (short paths spoken, long news slugs trimmed to clean root domain!)
  // Resolve complete hosts before splitting NixFM into spoken words.
  text = expandUrls(text.replace(/\bnixfm\.nixfred\.com\b/gi, 'NixFM.com'))
    .replace(STATION_NAME, 'Nix F M');

  // Convert any remaining standalone word/path slashes like "/portfolio" -> "slash portfolio"
  text = text.replace(/(^|\s)\/([a-z0-9][a-z0-9._-]*)/gi, (_, pre: string, seg: string) => `${pre}slash ${speakPathSegment(seg)}`);

  // Smooth versions, operators, and technical symbols before lexicon pass
  text = smoothVersionsAndSymbols(text);

  // Expand US state & country abbreviations ("Rocklin, CA" -> "Rocklin, California") BEFORE downcasing ALL-CAPS
  text = expandSpokenGeoAbbreviations(text);

  // Expand broadcast clock times & time zones ("6:05 AM EST", "10:30 PM GMT+11") BEFORE downcasing ALL-CAPS
  text = expandSpokenTimesAndTimezones(text);

  // Convert Information Technology "IT" / "I.T." -> "I T" BEFORE downcasing stray ALL-CAPS words
  text = expandTechIT(text);

  // Apply hot-reloaded studio pronunciation overrides ("Say It Like Fred") before ALL-CAPS/lexicon rules
  // using PUA placeholders so Fred's exact phonetic spelling is never clobbered by downstream rules.
  const studioHits: string[] = [];
  const { rules: studioRules } = loadStudioOverrideState();
  for (const [re, rep] of studioRules) {
    text = text.replace(re, () => {
      const idx = studioHits.length;
      studioHits.push(rep);
      return `\uE000${idx}\uE001`;
    });
  }

  // Normalize stray ALL-CAPS words (CARO, JANE, VOLT, SLAM) before lexicon pass
  text = normalizeAllCapsForTts(text);

  const isFred = /^(?:fred_elevenlabs|fred)$/i.test(String(voice).trim());
  const neuralLexicon = opts.neuralLexicon ?? isFred;
  const activeCorrections = neuralLexicon ? ELEVENLABS_CORRECTIONS : CORRECTIONS;
  for (const [re, rep] of activeCorrections) {
    text = text.replace(re, rep);
  }
  text = expandUnknownCodeIdentifiers(text, neuralLexicon);
  if (isFred) text = pronounceFredOmarchy(text);
  if (studioHits.length > 0) {
    text = text.replace(/\uE000(\d+)\uE001/g, (_, idxStr: string) => studioHits[Number(idxStr)] ?? '');
  }
  const keepLive = opts.preserveLive ?? isFred;
  if (!keepLive) {
    text = fixLiveHomograph(text);
  }
  text = fixReadHomograph(text);
  text = fixTechHomographs(text);
  return smoothBroadcastCadence(pronounceNixForSpeech(text));
}

export function cleanDisplay(raw: string): string {
  return stripStageDirections(sanitizeStaleVersions(stripMarkdownLinks(raw)))
    .replace(/[*_`#>]/g, '')
    .replace(/[—–]/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Shuffled non-repeating synonym decks to eliminate overused LLM crutch adjectives
// ("wild", "terrifying", "unsettling", "insane", "mind-blowing", "game-changer", "crazy") on air.
// Keep every replacement natural, everyday spoken radio English (no archaic thesaurus words like "unruly", "brazen", "nifty", "wacky").
const ADJECTIVE_DECKS: Record<string, string[]> = {
  wild: [
    'bold', 'unexpected', 'ambitious', 'surprising', 'impressive', 'clever', 'sharp',
    'slick', 'fresh', 'remarkable', 'standout', 'smart', 'legit', 'unusual', 'gutsy', 'creative',
  ],
  terrifying: [
    'sobering', 'serious', 'heavy', 'tricky', 'high-stakes', 'tough', 'dicey',
    'messy', 'stark', 'tense', 'steep', 'real', 'brutal', 'sharp', 'daunting', 'rough', 'urgent',
  ],
  insane: [
    'absurd', 'extreme', 'outrageous', 'steep', 'staggering', 'relentless',
    'huge', 'hefty', 'over-the-top', 'intense', 'ridiculous',
  ],
  massive: [
    'hefty', 'major', 'substantial', 'serious', 'big', 'deep',
    'significant', 'heavy', 'sweeping', 'broad', 'steep', 'sizeable',
  ],
  insanely: [
    'ridiculously', 'remarkably', 'seriously', 'aggressively', 'strikingly',
    'genuinely', 'heavily', 'noticeably', 'surprisingly', 'impressively',
  ],
  mindblowing: [
    'eye-opening', 'jaw-dropping', 'remarkable', 'impressive', 'stunning',
    'slick', 'standout', 'clever', 'sharp', 'noteworthy',
  ],
  gamechanger: [
    'breakthrough', 'big shift', 'turning point', 'serious upgrade',
    'real milestone', 'major leap', 'big win', 'real upgrade',
  ],
  crazy: [
    'unexpected', 'ambitious', 'bold', 'surprising', 'unusual', 'gutsy',
    'clever', 'scrappy', 'bizarre', 'impressive', 'remarkable', 'intense',
  ],
};

const WHAT_EVEN_REWRITES = [
  'Wait, what is that?',
  'Hold on, what does that do?',
  'Wait a second, what is that all about?',
  'Wait, what are we looking at here?',
];
let whatEvenCursor = 0;
function nextWhatEvenRewrite(): string {
  const out = WHAT_EVEN_REWRITES[whatEvenCursor % WHAT_EVEN_REWRITES.length]!;
  whatEvenCursor += 1;
  return out;
}

export function cleanWeirdPhrasings(text: string): string {
  return text
    .replace(/\bwhat\s+even\s+is\s+(?:that|this)(?:\s+now)?\s*\?/gi, () => nextWhatEvenRewrite())
    .replace(/\bwhat\s+even\s+are\s+you\s+doing\s*\?/gi, 'What are you doing?')
    .replace(/\bwhat\s+even\s+is\b/gi, 'what is')
    .replace(/\bwhat\s+even\s+are\b/gi, 'what are')
    .replace(/\bis\s+that\s+a\s+thing\s+now\s*\?/gi, 'is that a real thing now?')
    .replace(/\bthat['’]s\.\.\.\s*actually\s+kind\s+of\b/gi, 'That is surprisingly')
    .replace(/\bactually\s+kind\s+of\b/gi, 'surprisingly')
    .replace(/\bthat['’]s\.\.\.\s*actually\s+not\s+terrible\b/gi, 'Not bad at all')
    .replace(/\bthat['’]s\.\.\.\s*actually\b/gi, 'That is genuinely')
    .replace(/\byou['’]re\s+not\s+even\s+trying\s+to\s+hide\s+it\b/gi, 'you are not even being subtle about it')
    .replace(/\bshop-floor\s+teammate\b/gi, 'engineering partner')
    .replace(/\breal-time\s+sync\b/gi, 'direct studio ping')
    .replace(/\boperating\s+system\s+of\s+one\b/gi, 'one-person powerhouse')
    .replace(/\bwho\s+are\s+we\s+to\s+judge\s*\?/gi, 'fair enough.');
}

const activeAdjDecks = new Map<string, string[]>();

function nextFreshAdjective(key: keyof typeof ADJECTIVE_DECKS, match: string): string {
  let deck = activeAdjDecks.get(key);
  if (!deck || deck.length === 0) {
    deck = [...ADJECTIVE_DECKS[key]!];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
    activeAdjDecks.set(key, deck);
  }
  const picked = deck.pop()!;
  if (match && match[0] === match[0]!.toUpperCase() && match[0] !== match[0]!.toLowerCase()) {
    return picked[0]!.toUpperCase() + picked.slice(1);
  }
  return picked;
}

export function pickEpisodeAdjectiveHints(count = 6): string {
  const pool = [
    ...ADJECTIVE_DECKS.wild!,
    ...ADJECTIVE_DECKS.terrifying!,
    'crisp', 'surgical', 'clean', 'punchy', 'rugged', 'brutal', 'slick', 'solid', 'smart', 'sharp',
  ];
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, count).join(', ');
}

export function mixUpOverusedAdjectives(text: string): string {
  return cleanWeirdPhrasings(sanitizeStaleVersions(text))
    // Skip replacing "wild" if inside explicit quotes like "wild" (e.g. a listener asking about the word itself)
    .replace(/(?<!["“'])\bwild\b(?!["”'])/gi, (m) => nextFreshAdjective('wild', m))
    .replace(/(?<!["“'])\b(?:kind\s+of\s+|kinda\s+|low[- ]key\s+|really\s+|pretty\s+)?(?:terrifying|unsettling)\b(?!["”'])/gi, (m) =>
      nextFreshAdjective('terrifying', m),
    )
    .replace(/\binsanely\b/gi, (m) => nextFreshAdjective('insanely', m))
    .replace(/\binsane\b/gi, (m) => nextFreshAdjective('insane', m))
    .replace(/\bmind[- ]blowing\b/gi, (m) => nextFreshAdjective('mindblowing', m))
    .replace(/\bgame[- ]changer\b/gi, (m) => nextFreshAdjective('gamechanger', m))
    .replace(/(?<!["“'])\bmassive\b(?!["”'])/gi, (m) => nextFreshAdjective('massive', m))
    .replace(/(?<!["“'])\bcrazy\b(?!["”'])/gi, (m) => nextFreshAdjective('crazy', m))
    // Keep "a/an" grammatically smooth whenever a consonant-initial adjective swapped to a vowel-initial one
    .replace(
      /\b(a)\s+(unusual|unexpected|ambitious|urgent|intense|absurd|extreme|outrageous|over-the-top|eye-opening|impressive)\b/gi,
      '$1n $2',
    );
}
