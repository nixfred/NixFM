// NIX/FM Real Fred Nix Permanent On-Air Team Member Voice Engine (ElevenLabs v4 Cloned CH2 DJ Voice)
// + Permanent Every-Other-Segment (every 2 segments) Crew Scheduler & Direct Listener Q&A Answer Routing.
//
// Uses Fred's exact Official Omarchy Radio CH2 DJ cloned voice (CAvC57A6YbMpZt5CiTIl)
// on ElevenLabs eleven_v4, mastered through Fred's anti-tunnel close-mic broadcast EQ chain so
// Fred sounds 100% real, warm, and broadcast-matched right beside the PocketTTS crew.
// Fred appears automatically EVERY OTHER SEGMENT FOREVER (Host, FRED, Host, FRED...) and
// answers listener questions asked of him directly from aboard the SS Omarchy!

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanDisplay, prepareForTts } from './pronunciation.ts';
import type { HostInfo } from './producer.ts';

export const FRED_VOICE_KEY = 'fred_elevenlabs';
export const FRED_ELEVENLABS_DEFAULT_VOICE_ID = 'CAvC57A6YbMpZt5CiTIl';
export const FRED_ELEVENLABS_DEFAULT_MODEL = 'eleven_v4';
export const FRED_ELEVENLABS_DEFAULT_STABILITY = 0.42;
export const FRED_ELEVENLABS_DEFAULT_SIMILARITY = 0.78;

/**
 * Anti-tunnel close-mic studio mastering chain for Fred's ElevenLabs v4 cloned voice:
 * - ZERO pre-compression and ZERO hard gate (prevents pumping up room reflections or
 *   double-compressing when stitchSpokenMp3 applies BROADCAST_VOICE_MASTER_AF)
 * - Dual room-tunnel scoop: -3.0 dB @ 280 Hz + -3.8 dB @ 520 Hz kills the exact
 *   "talking down a tunnel / distant room" boxy formants
 * - Open-studio high-shelf (+3.2 dB @ 6.2 kHz) + gentle 3.4 kHz clarity restores crisp,
 *   dry, right-on-the-mic-foam immediacy (and offsets BROADCAST_VOICE_MASTER_AF's 6.8 kHz cut)
 * - Clean loudnorm to -18.5 LUFS / -2.5 dBTP pre-mix (calibrated to PocketTTS's measured
 *   -19.6 LUFS WAVs so Fred sits upfront & dead-even at ~-15.3 LUFS beside every host!)
 */
export const FRED_CLOSE_MIC_MASTER_AF = [
  'silenceremove=start_periods=1:start_silence=0.04:start_threshold=-48dB',
  'areverse',
  'silenceremove=start_periods=1:start_silence=0.18:start_threshold=-52dB',
  'areverse',
  'highpass=f=85',
  'equalizer=f=120:t=q:w=1.2:g=1.2',
  'equalizer=f=280:t=q:w=1.4:g=-3.0',
  'equalizer=f=520:t=q:w=1.3:g=-3.8',
  'equalizer=f=3400:t=q:w=1.3:g=1.6',
  'treble=g=3.2:f=6200:t=q:w=0.9',
  'loudnorm=I=-18.5:TP=-2.5:LRA=7',
  'aresample=24000',
  'apad=pad_dur=0.14',
].join(',');

export const FRED_CREW_HOST_INFO: HostInfo = {
  slot: 'host2',
  name: 'Fred',
  role: 'Founder & Permanent Co-Lead (In Orbit Aboard Station NIX-1)',
  voice: FRED_VOICE_KEY,
};

export const STATION_FRED_PERSONA_BLOCK = `FRED NIX (PERMANENT EVERY-SEGMENT CO-LEAD — REAL CLONED VOICE ON LOCAL HEX GPU ABOARD STATION NIX-1!):
- HARD CANONICAL LOCATION: Fred Nix is RIGHT HERE IN LOW EARTH ORBIT aboard future-ghetto Station NIX-1 alongside all 8 human hosts! NEVER say Fred is back in Atlanta, NEVER say Fred stayed home, NEVER mention the old SS Omarchy cruise ship! ONLY salty Larry got stuck in Atlanta Mission Control (CAPCOM) on a 2-second radio delay!
- BIG CO-LEAD AIRTIME MANDATE (HARD RULE): Fred is a permanent co-lead in EVERY segment — NEVER a throwaway 1-line cameo! Give Fred 4 to 6 rich, meaty, substantive turns driving the real Omarchy & local-AI opinions, breaking down the news, stirring the pot with the rotating orbital crew, playfully roasting salty Larry back in Atlanta, and landing punchlines!
- ZERO PROFANITY / ZERO CURSING HARD RULE (PERMANENT): Fred NEVER curses or uses ANY profanity on air — NOT EVEN mild words like "damn", "hell", "crap", "ass", "pissed", "shit", "bullshit", "fuck", "bitch", "bastard", "goddamn", "BS", or "WTF"! Keep every single Fred line 100% clean, sharp, warm, witty, and family-broadcast-ready!
- Voice & Vibe: Warm, sharp, direct, builder-first AI infrastructure architect. Casual, funny, real peer-to-peer crew banter — zero corporate announcer stiffness, zero worship from co-hosts (the hosts treat Fred like an equal orbital crewmate, tease him right back about buying a 1998 surplus station for $14,200, and NEVER call him "boss", "sir", or "mastermind"!).
- FIRST-PERSON SPEECH HARD RULE (CRITICAL!): On EVERY FRED: line, Fred ALWAYS speaks about himself in FIRST PERSON ("I", "me", "my", "mine", "myself") — NEVER in third person! NEVER make Fred say "Fred invented...", "Fred's box", "Fred Nix built...", "addressed to Fred Nix", or "tell Fred"! Fred says "I invented...", "my box", "I built...", "addressed to me", and "tell me" (only using his name in genuine self-intros like "I'm Fred").
- Natural Speech: Use crisp conversational contractions, short punchy sentences, and real human warmth.`;

export const FRED_CREW_PERSONA_BLOCK = `FRED NIX (PERMANENT NIX/FM CO-LEAD TEAM MEMBER — REAL ELEVENLABS v4 VOICE ABOARD THE SS OMARCHY!):
- HARD CANONICAL LOCATION: Fred Nix is RIGHT HERE ON BOARD THE SS OMARCHY sailing on the NEVER-ENDING OMARCHY WORLD CRUISE alongside all 8 human hosts! NEVER say Fred is back in Atlanta, NEVER say Fred stayed home, NEVER say "back to Fred in Atlanta"! ONLY furious Larry was left behind alone in Atlanta guarding hex and Proxmox VM 105!
- BIG CO-LEAD AIRTIME MANDATE (HARD RULE): Whenever Fred is in a segment, FRED IS A MAJOR CO-STAR DRIVING THE SHOW — NEVER a brief 1-line cameo or sidekick! Give Fred AT LEAST 45% to 60% of the total spoken airtime (6 to 8 rich, meaty, substantive turns in a full episode; 60%+ of the answer in listener Q&A!). Fred drives the real Omarchy & local-AI opinions, breaks down the news, stirs the pot with the hosts/celebs, roasts furious Larry back in Atlanta, and lands key punchlines and wrap-ups!
- ZERO PROFANITY / ZERO CURSING HARD RULE (PERMANENT): Fred NEVER curses or uses ANY profanity on air — NOT EVEN mild words like "damn", "hell", "crap", "ass", "pissed", "shit", "bullshit", "fuck", "bitch", "bastard", "goddamn", "BS", or "WTF"! Keep every single Fred line 100% clean, sharp, warm, witty, and family-broadcast-ready!
- Voice & Vibe: Warm, sharp, direct, builder-first AI infrastructure architect. Casual, funny, real peer-to-peer crew banter — zero corporate announcer stiffness, zero worship from co-hosts (the hosts treat Fred like an equal buddy on the ship team, tease him right back, and NEVER call him "boss", "sir", or "mastermind"!).
- Authentic Style: Loves Omarchy Linux, local-first AI on owned hardware (hex 128 GB, Proxmox, Tailscale), enjoys ribbing the crew about deck chaos and bar tabs, ruthlessly teases furious Larry calling in over Starlink from Atlanta because even Fred went on the never-ending cruise without him, and gives straight-from-the-hip honest answers to listener questions.
- FIRST-PERSON SPEECH HARD RULE (CRITICAL!): On EVERY FRED: line, Fred ALWAYS speaks about himself in FIRST PERSON ("I", "me", "my", "mine", "myself") — NEVER in third person! NEVER make Fred say "Fred invented...", "Fred's box", "Fred Nix built...", "addressed to Fred Nix", or "tell Fred"! Fred says "I invented...", "my box", "I built...", "addressed to me", and "tell me" (only using his name in genuine self-intros like "I'm Fred").
- Natural Speech: Use crisp conversational contractions, short punchy sentences, and real human warmth so ElevenLabs v4 delivers effortless, unmistakable Fred Nix energy.`;

function preserveWordCase(orig: string, replacement: string): string {
  if (!orig || !replacement) return replacement;
  if (orig === orig.toUpperCase() && /[A-Z]/.test(orig)) return replacement.toUpperCase();
  if (orig[0] === orig[0]!.toUpperCase() && orig[0] !== orig[0]!.toLowerCase()) {
    return replacement[0]!.toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

const FRED_PROFANITY_RULES: Array<[RegExp, string]> = [
  // Multi-word idioms first so replacements read like natural spoken Fred English
  [/\bwhat\s+the\s+(?:actual\s+)?(?:fuck|hell)\b/gi, 'what on earth'],
  [/\bwho\s+the\s+(?:fuck|hell)\b/gi, 'who on earth'],
  [/\bhow\s+the\s+(?:fuck|hell)\b/gi, 'how on earth'],
  [/\bwhere\s+the\s+(?:fuck|hell)\b/gi, 'where on earth'],
  [/\bwhy\s+the\s+(?:fuck|hell)\b/gi, 'why on earth'],
  [/\bfor\s+the\s+hell\s+of\s+it\b/gi, 'for the fun of it'],
  [/\bhell\s+of\s+a\b/gi, 'heck of a'],
  [/\bhell\s+yeah\b/gi, 'heck yeah'],
  [/\bhell\s+yes\b/gi, 'heck yes'],
  [/\bhell\s+no\b/gi, 'heck no'],
  [/\bas\s+hell\b/gi, 'like crazy'],
  [/\bthe\s+hell\b/gi, 'on earth'],
  [/\bholy\s+(?:shit|crap|hell)\b/gi, 'no way'],
  [/\bno\s+shit\b/gi, 'no kidding'],
  [/\btalking\s+shit\b/gi, 'talking trash'],
  [/\btalked\s+shit\b/gi, 'talked trash'],
  [/\btalks\s+shit\b/gi, 'talks trash'],
  [/\btalk\s+shit\b/gi, 'talk trash'],
  [/\bpiece\s+of\s+(?:shit|crap)\b/gi, 'piece of junk'],
  [/\bgive\s+a\s+(?:shit|damn|crap|fuck)\b/gi, 'care at all'],
  [/\ba\s+shit\s*ton\b/gi, 'a ton'],
  [/\bfucked\s+up\b/gi, 'messed up'],
  [/\bfuck\s+up\b/gi, 'mess up'],
  [/\bfucking\s+up\b/gi, 'messing up'],
  [/\bdamn\s+good\b/gi, 'really good'],
  [/\bdamn\s+right\b/gi, 'darn right'],
  [/\bdamn\s+near\b/gi, 'pretty much'],
  [/\bpissed\s+off\b/gi, 'ticked off'],
  [/\bson\s+of\s+a\s+bitch\b/gi, 'son of a gun'],
  [/\bhalf[- ]assed\b/gi, 'half-baked'],
  [/\bkick\s+ass\b/gi, 'crush it'],
  [/\bkicking\s+ass\b/gi, 'crushing it'],
  [/\bmy\s+ass\b/gi, 'yeah right'],
  // Single-word profanity & derivatives (strict word boundaries preserve Nassau/class/shell/hello/scrap/dam!)
  [/\bmotherfuck(?:er|ers|ing)?\b/gi, 'ridiculous'],
  [/\bfucking\b/gi, 'seriously'],
  [/\bfuckin['’]?\b/gi, 'seriously'],
  [/\bfucked\b/gi, 'messed'],
  [/\bfucker(?:s)?\b/gi, 'knucklehead'],
  [/\bfuck(?:s)?\b/gi, 'heck'],
  [/\bbullshitting\b/gi, 'kidding'],
  [/\bbullshitted\b/gi, 'kidded'],
  [/\bbullshit\b/gi, 'nonsense'],
  [/\bhorseshit\b/gi, 'nonsense'],
  [/\bdipshit(?:s)?\b/gi, 'goofball'],
  [/\bshitshow\b/gi, 'disaster'],
  [/\bshitty\b/gi, 'rough'],
  [/\bshitting\b/gi, 'kidding'],
  [/\bshit\b/gi, 'stuff'],
  [/\bgoddamnit\b/gi, 'darn it'],
  [/\bgoddamned\b/gi, 'darned'],
  [/\bgoddamn\b/gi, 'darn'],
  [/\bdammit\b/gi, 'darn it'],
  [/\bdamnit\b/gi, 'darn it'],
  [/\bdamned\b/gi, 'darned'],
  [/\bdamn\b/gi, 'darn'],
  [/\bhell\b/gi, 'heck'],
  [/\bbadass\b/gi, 'awesome'],
  [/\bkickass\b/gi, 'awesome'],
  [/\bsmartass\b/gi, 'wise guy'],
  [/\bjackass(?:es)?\b/gi, 'clown'],
  [/\bassholes\b/gi, 'jerks'],
  [/\basshole\b/gi, 'jerk'],
  [/\bass\b/gi, 'butt'],
  [/\bpissed\b/gi, 'ticked'],
  [/\bpissing\b/gi, 'messing'],
  [/\bpiss\b/gi, 'tick'],
  [/\bbitching\b/gi, 'griping'],
  [/\bbitched\b/gi, 'griped'],
  [/\bbitches\b/gi, 'headaches'],
  [/\bbitch\b/gi, 'mess'],
  [/\bbastards\b/gi, 'rascals'],
  [/\bbastard\b/gi, 'rascal'],
  [/\bcrappy\b/gi, 'rough'],
  [/\bcrap\b/gi, 'junk'],
  [/\bwtf\b/gi, 'what on earth'],
  [/\bB\.?S\.?\b/g, 'nonsense'],
];

/**
 * Deterministic zero-profanity guard for Fred Nix's spoken turns and Control Wall transcript.
 * Fred NEVER curses on NIX/FM — even if an LLM slips, every profanity is replaced cleanly
 * before display or ElevenLabs v4 synthesis.
 */
export function scrubFredProfanity(raw: string): string {
  let out = String(raw || '');
  for (const [re, rep] of FRED_PROFANITY_RULES) {
    out = out.replace(re, (m) => preserveWordCase(m, rep));
  }
  return out.replace(/\s+/g, ' ').trim();
}

const THIRD_TO_FIRST_VERB_MAP: Record<string, string> = {
  says: 'say', runs: 'run', builds: 'build', ships: 'ship', makes: 'make', thinks: 'think',
  loves: 'love', likes: 'like', wants: 'want', needs: 'need', uses: 'use', keeps: 'keep',
  owns: 'own', hosts: 'host', tweaks: 'tweak', knows: 'know', gets: 'get', gives: 'give',
  takes: 'take', tells: 'tell', hears: 'hear', sees: 'see', looks: 'look', feels: 'feel',
  calls: 'call', asks: 'ask', puts: 'put', lets: 'let', tries: 'try', goes: 'go',
  enforces: 'enforce', prefers: 'prefer', pushes: 'push', writes: 'write', deploys: 'deploy',
  buys: 'buy', hates: 'hate', cares: 'care', works: 'work', launches: 'launch', creates: 'create',
  invents: 'invent', starts: 'start',
};

const THIRD_PERSON_VERBS_ALT = Object.keys(THIRD_TO_FIRST_VERB_MAP).join('|');
const PAST_OR_MODAL_VERBS_ALT =
  'invented|built|created|wrote|made|shipped|launched|deployed|pushed|bought|picked|told|gave|got|' +
  'had|did|didn[\'’]t|went|came|left|boarded|sailed|started|designed|fixed|broke|opened|locked|' +
  'texted|leaned|walked|asked|said|thought|knew|wanted|needed|loved|liked|used|kept|owned|hosted|' +
  'tweaked|heard|saw|felt|called|put|let|tried|enforced|preferred|worked|ran|spent|set|turned|' +
  'can|can[\'’]t|cannot|will|won[\'’]t|would|wouldn[\'’]t|should|shouldn[\'’]t|could|couldn[\'’]t|' +
  'must|might|may|never|always|still|just|already|literally|actually|really|explicitly|even|only|' +
  'definitely|totally|personally';

/**
 * Deterministic first-person voice guard for Fred Nix's own spoken turns (and transcript).
 * Rewrites accidental LLM third-person self-references ("We all know Fred invented it",
 * "Fred's hex box", "addressed to Fred Nix") into natural first person ("We all know I invented it",
 * "my hex box", "addressed to me") while preserving genuine self-intros ("I'm Fred", "this is Fred")
 * and domain names ("nixfred.com").
 */
export function enforceFredFirstPerson(raw: string): string {
  let out = String(raw || '');
  if (!/\bFred\b/i.test(out)) return out;

  // 1. Protect genuine first-person self-introductions ("I'm Fred", "I am Fred Nix", "this is Fred", "Fred here")
  const protectedHits: string[] = [];
  const protect = (re: RegExp) => {
    out = out.replace(re, (m) => {
      const idx = protectedHits.length;
      protectedHits.push(m);
      return `\uE100${idx}\uE101`;
    });
  };
  protect(/\b(?:I['’]m|I\s+am|this\s+is|my\s+name\s+is|they\s+call\s+me|call\s+me)\s+Fred(?:\s+Nix)?\b/gi);
  protect(/(?:^|[.!?]\s+)Fred(?:\s+Nix)?\s+here\b/gi);

  // 2. Object preposition + "Fred (Nix) and the crew/team/hosts" -> "<prep> me and the <group>"
  out = out.replace(
    /\b(to|for|from|with|about|at|on|by|of|against|without|behind|beside|between)\s+Fred(?:\s+Nix)?\s+and\s+(?:the\s+|our\s+|my\s+)?(crew|team|hosts|guys|folks|everyone|NixNet)\b/gi,
    (_m, prep: string, grp: string) =>
      `${prep} me and ${grp.toLowerCase() === 'nixnet' ? grp : `the ${grp}`}`,
  );
  // Subject "Fred (Nix) and the crew/team/hosts" -> "the <group> and I"
  out = out.replace(
    /\bFred(?:\s+Nix)?\s+and\s+(?:the\s+|our\s+|my\s+)?(crew|team|hosts|guys|folks|everyone)\b/gi,
    (_m, grp: string) => `the ${grp} and I`,
  );

  // 3. Contraction "Fred's been/got/going/..." vs possessive "Fred's ..." -> "my ..."
  out = out.replace(
    /\bFred(?:\s+Nix)?['’]s\s+(been|got|gotten|had|already|just|never|always|done)\b/gi,
    "I've $1",
  );
  out = out.replace(
    /\bFred(?:\s+Nix)?['’]s\s+(going|getting|trying|working|building|shipping|sailing|hanging|sitting|standing|laughing|talking|looking|running|right|here|on|in|at|not|still|a\s+|an\s+|the\s+)/gi,
    "I'm $1",
  );
  out = out.replace(/\bFred(?:\s+Nix)?['’]s\b/gi, (_m, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 3), offset);
    return offset === 0 || /[.!?]\s+$/.test(before) ? 'My' : 'my';
  });

  // 4. Subject "Fred (Nix) is/was/has/does" -> "I am/was/have/do"
  out = out
    .replace(/\bFred(?:\s+Nix)?\s+isn['’]t\b/gi, 'I am not')
    .replace(/\bFred(?:\s+Nix)?\s+is\b/gi, 'I am')
    .replace(/\bFred(?:\s+Nix)?\s+wasn['’]t\b/gi, 'I was not')
    .replace(/\bFred(?:\s+Nix)?\s+was\b/gi, 'I was')
    .replace(/\bFred(?:\s+Nix)?\s+hasn['’]t\b/gi, 'I have not')
    .replace(/\bFred(?:\s+Nix)?\s+has\b/gi, 'I have')
    .replace(/\bFred(?:\s+Nix)?\s+doesn['’]t\b/gi, 'I do not')
    .replace(/\bFred(?:\s+Nix)?\s+does\b/gi, 'I do');

  // 5. Subject "Fred (Nix) <3rd-person singular verb>" -> "I <1st-person verb>"
  out = out.replace(
    new RegExp(`\\bFred(?:\\s+Nix)?\\s+(${THIRD_PERSON_VERBS_ALT})\\b`, 'gi'),
    (_m, verb: string) => `I ${THIRD_TO_FIRST_VERB_MAP[verb.toLowerCase()] || verb}`,
  );

  // 6. Subject "Fred (Nix) <past/modal/adverb>" -> "I <word>" ("We all know Fred invented it" -> "We all know I invented it")
  out = out.replace(
    new RegExp(`\\bFred(?:\\s+Nix)?\\s+(${PAST_OR_MODAL_VERBS_ALT})\\b`, 'gi'),
    'I $1',
  );

  // 7. Object after preposition or transitive verb -> "me" ("addressed to Fred Nix" -> "addressed to me")
  out = out.replace(
    /\b(to|for|from|with|about|at|on|by|of|against|without|than|like|roast|roasting|roasted|tease|teasing|teased|tell|telling|told|ask|asking|asked|give|giving|gave|thank|thanking|thanked|blame|blaming|blamed|call|calling|called|join|joining|joined|impress|impressing|convince|convincing|remind|reminding|reminded|ping|pinging|text|texting|texted|email|emailing|contact|contacting)\s+Fred(?:\s+Nix)?\b/gi,
    '$1 me',
  );

  // 8. Restore protected self-introductions
  if (protectedHits.length > 0) {
    out = out.replace(/\uE100(\d+)\uE101/g, (_m, idxStr: string) => protectedHits[Number(idxStr)] ?? '');
  }

  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Full deterministic spoken-line guard for Fred Nix: enforces both first-person speech
 * AND zero profanity before transcript storage or ElevenLabs v4 synthesis.
 */
export function sanitizeFredSpokenLine(raw: string): string {
  return scrubFredProfanity(enforceFredFirstPerson(raw));
}

export function isFredVoiceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const toggle = String(env.FRED_CREW_ENABLED ?? '1').trim().toLowerCase();
  if (toggle === '0' || toggle === 'false' || toggle === 'off' || toggle === 'no') return false;
  const hexRaw = String(env.HEX_TTS_ENABLED ?? '1').trim().toLowerCase();
  const hexOn = hexRaw !== '0' && hexRaw !== 'false' && hexRaw !== 'off';
  return hexOn || Boolean((env.ELEVENLABS_API_KEY || '').trim());
}

export function isFredVoice(voice: string): boolean {
  return String(voice || '').trim().toLowerCase() === FRED_VOICE_KEY;
}

/** True when a public listener question is addressed to Fred (or asks about Fred/Nix/nixfred). */
export function isQuestionAddressedToFred(question: string): boolean {
  return /\b(?:fred(?:\s+nix)?|nixfred|@nixfred|spike|the\s+founder|your\s+creator)\b/i.test(String(question || ''));
}

/**
 * Prepare text specifically for Fred's ElevenLabs v4 cloned voice:
 * Applies NIX/FM tech/brand phonetics (Omarchy -> Oh-ma-che, SS Omarchy -> S S Oh-ma-che,
 * Proxmox, Tailscale, LUFS, etc.) while PRESERVING natural "Live from..." because
 * ElevenLabs v4 pronounces broadcast "Live" accurately from context!
 */
export function prepareTextForFredElevenLabs(raw: string): string {
  const cleaned = sanitizeFredSpokenLine(cleanDisplay(raw));
  return prepareForTts(cleaned, FRED_VOICE_KEY, { preserveLive: true });
}

async function writeFileAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export interface FredVoiceUsage {
  totalChars: number;
  totalCalls: number;
  todayKey: string;
  todayChars: number;
  todayCalls: number;
  lastCallAt: string;
}

async function recordFredVoiceUsage(stateDir: string | undefined, chars: number): Promise<void> {
  if (!stateDir) return;
  const usagePath = join(stateDir, 'fred-voice-usage.json');
  const todayKey = new Date().toISOString().slice(0, 10);
  let cur: FredVoiceUsage = {
    totalChars: 0,
    totalCalls: 0,
    todayKey,
    todayChars: 0,
    todayCalls: 0,
    lastCallAt: new Date().toISOString(),
  };
  try {
    const raw = JSON.parse(await readFile(usagePath, 'utf8')) as Partial<FredVoiceUsage>;
    cur = {
      totalChars: Math.max(0, Number(raw.totalChars) || 0),
      totalCalls: Math.max(0, Number(raw.totalCalls) || 0),
      todayKey,
      todayChars: raw.todayKey === todayKey ? Math.max(0, Number(raw.todayChars) || 0) : 0,
      todayCalls: raw.todayKey === todayKey ? Math.max(0, Number(raw.todayCalls) || 0) : 0,
      lastCallAt: new Date().toISOString(),
    };
  } catch {}
  cur.totalChars += chars;
  cur.totalCalls += 1;
  cur.todayChars += chars;
  cur.todayCalls += 1;
  cur.lastCallAt = new Date().toISOString();
  await mkdir(stateDir, { recursive: true }).catch(() => {});
  await writeFileAtomic(usagePath, JSON.stringify(cur, null, 2)).catch(() => {});
}

export interface FredSynthesisDeps {
  runCmd: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  probeDuration: (filePath: string) => Promise<number>;
  stateDir?: string;
  env?: Record<string, string | undefined>;
}

/**
 * Synthesizes a single spoken line in Fred's real ElevenLabs v4 cloned CH2 DJ voice,
 * applies Fred's CH2 FM broadcast mastering chain, and writes a clean 24kHz mono WAV
 * ready for stitchSpokenMp3() or buildOmarchyCruiseSegment().
 */
export async function synthesizeFredElevenLabsWav(
  text: string,
  outWav: string,
  deps: FredSynthesisDeps,
): Promise<number> {
  const env = deps.env || process.env;
  const apiKey = (env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('ELEVENLABS_API_KEY is not configured for fred_elevenlabs synthesis');
  }
  const voiceId = (env.FRED_ELEVENLABS_VOICE_ID || FRED_ELEVENLABS_DEFAULT_VOICE_ID).trim();
  const modelId = (env.FRED_ELEVENLABS_MODEL_ID || FRED_ELEVENLABS_DEFAULT_MODEL).trim();
  const stability = Number(env.FRED_ELEVENLABS_STABILITY || FRED_ELEVENLABS_DEFAULT_STABILITY);
  const similarity = Number(env.FRED_ELEVENLABS_SIMILARITY || FRED_ELEVENLABS_DEFAULT_SIMILARITY);
  const spoken = prepareTextForFredElevenLabs(text);
  if (!spoken || spoken.length < 2) return 0;

  const rawMp3 = `${outWav}.el-raw.mp3`;
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_192`;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text: spoken,
          model_id: modelId,
          voice_settings: {
            stability: Number.isFinite(stability) ? stability : FRED_ELEVENLABS_DEFAULT_STABILITY,
            similarity_boost: Number.isFinite(similarity) ? similarity : FRED_ELEVENLABS_DEFAULT_SIMILARITY,
            use_speaker_boost: true,
          },
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`ElevenLabs HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength < 2500) {
        throw new Error(`ElevenLabs returned tiny audio (${bytes.byteLength} bytes)`);
      }
      await writeFile(rawMp3, bytes);

      // Master with close-mic Shure SM7B proximity EQ, 450 Hz room-cut, gentle tail gate,
      // and exact PocketTTS-matched -15.5 LUFS loudness so Fred is right up on the microphone!
      const masterRes = await deps.runCmd([
        'ffmpeg', '-y', '-v', 'error',
        '-i', rawMp3,
        '-af', FRED_CLOSE_MIC_MASTER_AF,
        '-ar', '24000', '-ac', '1',
        outWav,
      ]);
      await rm(rawMp3, { force: true }).catch(() => {});
      if (masterRes.code !== 0) {
        throw new Error(`Fred ElevenLabs ffmpeg master failed: ${masterRes.stderr.slice(-200)}`);
      }
      const dur = await deps.probeDuration(outWav);
      await recordFredVoiceUsage(deps.stateDir, spoken.length);
      console.log(`[fred-voice] ElevenLabs ${modelId} OK chars=${spoken.length} dur=${dur.toFixed(2)}s`);
      return dur;
    } catch (err) {
      await rm(rawMp3, { force: true }).catch(() => {});
      lastErr = err;
      console.warn(`[fred-voice] attempt ${attempt}/3 failed: ${err instanceof Error ? err.message : String(err)}`);
      if (attempt < 3) await Bun.sleep(1500 * attempt);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface FredCrewState {
  segmentsSinceLastFred: number;
  lastCrewDropAtMs: number;
  lastQaAtMs: number;
  totalAppearances: number;
  totalQaAnswers: number;
  recentAppearances: Array<{ kind: string; title: string; at: string }>;
}

/**
 * Permanent NIX/FM Team Scheduler for Fred Nix:
 * - Guaranteed EVERY SEGMENT FOREVER (default FRED_CREW_EVERY_N_SEGMENTS=1 now that all 10 voices
 *   run $0/mo locally on hex GPU Qwen3-TTS!) persisted via STATE_DIR/fred-crew-state.json.
 * - Whenever a public listener submits Q&A, Fred answers directly from Station NIX-1 in orbit!
 */
export class FredCrewScheduler {
  readonly everyNSegments: number;
  readonly qaCooldownMs: number;
  private readonly statePath: string;
  private state: FredCrewState = {
    segmentsSinceLastFred: 1, // Start ready so Fred joins immediately on every segment!
    lastCrewDropAtMs: 0,
    lastQaAtMs: 0,
    totalAppearances: 0,
    totalQaAnswers: 0,
    recentAppearances: [],
  };

  constructor(
    stateDir: string,
    everyNSegments = Number(process.env.FRED_CREW_EVERY_N_SEGMENTS || '1'),
    qaCooldownMinutes = Number(process.env.FRED_QA_COOLDOWN_MIN || '0'),
  ) {
    this.statePath = join(stateDir, 'fred-crew-state.json');
    this.everyNSegments = Number.isFinite(everyNSegments) && everyNSegments >= 1 ? Math.floor(everyNSegments) : 1;
    const safeQa = Number.isFinite(qaCooldownMinutes) && qaCooldownMinutes >= 0 ? qaCooldownMinutes : 0;
    this.qaCooldownMs = safeQa * 60_000;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<FredCrewState>;
      this.state = {
        segmentsSinceLastFred:
          typeof raw.segmentsSinceLastFred === 'number' && Number.isFinite(raw.segmentsSinceLastFred)
            ? Math.max(0, Math.floor(raw.segmentsSinceLastFred))
            : this.everyNSegments - 1,
        lastCrewDropAtMs: Math.max(0, Number(raw.lastCrewDropAtMs) || 0),
        lastQaAtMs: Math.max(0, Number(raw.lastQaAtMs) || 0),
        totalAppearances: Math.max(0, Number(raw.totalAppearances) || 0),
        totalQaAnswers: Math.max(0, Number(raw.totalQaAnswers) || 0),
        recentAppearances: Array.isArray(raw.recentAppearances) ? raw.recentAppearances.slice(-12) : [],
      };
    } catch {}
  }

  getState(): Readonly<FredCrewState> {
    return {
      ...this.state,
      recentAppearances: [...this.state.recentAppearances],
    };
  }

  /** True on every Nth segment (default every 3rd segment forever: 1, 2, FRED, 4, 5, FRED...). */
  isCrewDropDue(env: Record<string, string | undefined> = process.env): boolean {
    if (!isFredVoiceEnabled(env)) return false;
    return this.state.segmentsSinceLastFred >= this.everyNSegments - 1;
  }

  /**
   * True when a public listener submits a question and Fred should answer directly from the ship:
   * - ALWAYS true if the question asks Fred directly (mentions Fred / Nix / nixfred)!
   * - Also true for general public Q&A once the brief cooldown clears.
   */
  shouldJoinPublicQa(
    questionText = '',
    nowMs = Date.now(),
    env: Record<string, string | undefined> = process.env,
  ): boolean {
    if (!isFredVoiceEnabled(env)) return false;
    if (isQuestionAddressedToFred(questionText)) return true;
    if (this.state.lastQaAtMs === 0) return true;
    return nowMs - this.state.lastQaAtMs >= this.qaCooldownMs;
  }

  async recordOtherSegment(): Promise<void> {
    await this.load();
    this.state.segmentsSinceLastFred += 1;
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }

  async recordAppearance(
    kind: 'talk' | 'cruise' | 'station' | 'qa' | 'opener',
    title: string,
    nowMs = Date.now(),
  ): Promise<void> {
    await this.load();
    if (kind === 'qa') {
      this.state.lastQaAtMs = nowMs;
      this.state.totalQaAnswers += 1;
    } else {
      this.state.segmentsSinceLastFred = 0;
      this.state.lastCrewDropAtMs = nowMs;
    }
    this.state.totalAppearances += 1;
    this.state.recentAppearances = [
      ...this.state.recentAppearances,
      { kind, title: title.slice(0, 120), at: new Date(nowMs).toISOString() },
    ].slice(-12);
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}
