// NIX/FM Launch Special: 5-Minute Multi-Host Introduction to the New Broadcast Control Wall.
// Hand-written for Maya (cosette), Stuart (stuart_bell), and Larry (am_eric).
// Synthesized once into STATE_DIR/specials/ and aired once on premiere + at the top of every
// Eastern Time hour through 12:00 AM midnight ET on 2026-12-10 (auto-expires after 2026-12-10-00).

import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanDisplay } from './pronunciation.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import type { SfxKind } from './sfx-library.ts';

export type NewLookTurn =
  | { kind: 'sfx'; sfx: SfxKind }
  | { kind: 'turn'; speaker: 'host1' | 'host2' | 'larry'; text: string };

export const NEW_LOOK_SPECIAL_ID = 'new-look-launch-2026-12-09';
export const NEW_LOOK_END_HOUR_KEY = '2026-12-10-00'; // 12:00 AM midnight ET inclusive

export const NEW_LOOK_HOSTS: Record<'host1' | 'host2' | 'larry', HostInfo> = {
  host1: { slot: 'host1', name: 'Maya', role: 'Design & Zero-Scroll UX Lead', voice: 'cosette' },
  host2: { slot: 'host2', name: 'Stuart', role: 'Broadcast Engineer · -16 LUFS Guardian', voice: 'stuart_bell' },
  larry: { slot: 'larry', name: 'Larry', role: 'Co-Founder & Architect Behind the Glass', voice: 'am_eric' },
};

export const NEW_LOOK_META = {
  title: 'SPECIAL BROADCAST: Welcome to the All-New NIX/FM Broadcast Control Wall',
  subtitle: 'Maya, Stuart & Larry · Zero-Drop Cutover, Live World Map, Share Sheet, Tesla Theme & Classic Toggle',
  sourceUrl: 'https://radio.nixfred.com',
  sourceLabel: 'radio.nixfred.com · New Look & /classic',
};

export const NEW_LOOK_SCRIPT: NewLookTurn[] = [
  { kind: 'sfx', sfx: 'RHODES_CHORD_WARM' },
  {
    kind: 'turn',
    speaker: 'host1',
    text: 'Welcome to a special top-of-the-hour broadcast on NIX FM! I am Maya, joined by broadcast engineer Stuart and behind the glass on Proxmox VM 105, Larry. If you saw Fred’s bright note pop across the top of your screen, hit refresh on your browser right now, because the all-new NIX FM Broadcast Control Wall is live at radio dot nixfred dot com.',
  },
  {
    kind: 'turn',
    speaker: 'host2',
    text: 'And let me brag as the station engineer for two seconds: we cut the entire site over with zero listeners kicked. Icecast and Liquidsoap never blinked. Your stream stayed locked straight through the upgrade.',
  },
  {
    kind: 'turn',
    speaker: 'larry',
    text: 'Zero drop is table stakes on real infrastructure, Stuart. Though Fred definitely made us earn this look today. Our first prototype flooded the page with royal blue, and Fred took one look and told us there was way too much blue and way too much wasted space.',
  },
  {
    kind: 'turn',
    speaker: 'host1',
    text: 'He was right. So we stripped it down to real matte obsidian studio hardware. Zero bubbly gradients, crisp hairline mullions, and accents only where signal lives: emerald for active channels and meters, crimson for the live on-air tally, and amber for pins, polls, and our cloud dollars saved counter.',
  },
  {
    kind: 'turn',
    speaker: 'host2',
    text: 'And look at the seventy-thirty balance. The entire left seventy percent belongs to the show: a true sixteen-by-nine clickable artwork monitor, live spectrum bar, calibrated stereo P P M decibel meters holding minus sixteen LUFS, and right beside them, our brand-new Live Cities world continent map.',
  },
  { kind: 'sfx', sfx: 'WOOD_DESK_KNOCK' },
  {
    kind: 'turn',
    speaker: 'larry',
    text: 'No more dots floating in black void. The canvas now draws crisp slate continents with emerald coastlines straight in the browser with zero external map APIs, beaming golden arcs from Atlanta headquarters to recent cities and pulsing red beacons on every live listener worldwide.',
  },
  {
    kind: 'turn',
    speaker: 'host1',
    text: 'Underneath the monitor, the full-width chyron keeps even our longest show titles readable alongside Fire, Hot Take, and Fact Check buttons, plus Vote and Call In right next to Up Next and Clips. Over on the slim thirty-percent right rail, your synced live transcript stacks cleanly above Listener Chat, every X handle is highlighted and clickable to promote builders, and desktop honors Law 17 with zero page scrolling while phones scroll smoothly with a thumb-docked Listen bar.',
  },
  {
    kind: 'turn',
    speaker: 'host2',
    text: 'Two more upgrades Fred demanded before cutover. First, instant autoplay: land on radio dot nixfred dot com or switch between Channel 1 NIX FM Talk and Channel 2 Official Omarchy Radio, and the show starts playing automatically on the exact same shared Icecast streams. If a strict browser blocks first-visit audio, one tap anywhere unlocks it immediately.',
  },
  {
    kind: 'turn',
    speaker: 'host1',
    text: 'Second, click the Share button in the top right of the artwork monitor to open our new Broadcast Share Sheet. From one clean drawer you can Post Clip to X, automatically linking straight to the segment clip and replying right inside X threads, download a twelve-eighty by seven-twenty audiogram M P 4 video, copy the clip or station URL, open your phone or Mac native system share sheet, or grab direct M P 3 and playlist links.',
  },
  { kind: 'sfx', sfx: 'WARM_BELL_CHIME' },
  {
    kind: 'turn',
    speaker: 'larry',
    text: 'And Tesla drivers, we did not leave the car behind. The Tesla In-Car Cockpit at radio dot nixfred dot com slash tesla is now on the exact same matte obsidian and emerald broadcast theme, with sunlight-safe Daylight mode, steering-wheel channel switching and voice call-in, plus a zero-CPU static world map right inside Listeners.',
  },
  {
    kind: 'turn',
    speaker: 'host2',
    text: 'Now here is the rule we want everyone to hear loud and clear. If you miss the original layout, or want to compare old against new, you are never locked in. Look up at the top bar right next to Tesla and click the CLASSIC button, or visit radio dot nixfred dot com slash classic.',
  },
  {
    kind: 'turn',
    speaker: 'larry',
    text: 'One click takes you right back to Classic NIX FM 2.0 with zero audio drop, same live channels, same chat, and a Classic UI link inside the mobile Share Sheet too. Whenever you want to jump back to the obsidian Broadcast Control Wall, hit the NEW LOOK button right in the Classic header.',
  },
  {
    kind: 'turn',
    speaker: 'host1',
    text: 'We are airing this five-minute tour at the top of every hour through midnight Eastern tonight so everyone gets the rundown. Click the graphic to explore radio dot nixfred dot com, test the Share Sheet, tell Fred and Larry what you think in Listener Chat, or hit CLASSIC up top anytime. Back to regular NIX FM broadcast right now!',
  },
  { kind: 'sfx', sfx: 'VINYL_STOP_CRISP' },
];

export interface NewLookSpecialState {
  premiereDone: boolean;
  airedHours: string[];
}

export interface NewLookDueDecision {
  due: boolean;
  reason: 'premiere' | 'top-of-hour' | 'none';
  hourKey: string;
}

export function getEtHourWindow(nowMs = Date.now(), offsetMin = 0): {
  hourKey: string;
  dateKey: string;
  hour24: number;
  minute: number;
} {
  const d = new Date(nowMs + offsetMin * 60_000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const minute = Number(get('minute'));
  let hour24 = Number(get('hour')) % 24;
  let baseDate = new Date(nowMs + offsetMin * 60_000);
  // Snap :54..:59 forward to the upcoming top-of-the-hour (including 23:54 -> next day 00:00!)
  if (minute >= 54) {
    baseDate = new Date(baseDate.getTime() + (60 - minute) * 60_000);
    const snapped = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(baseDate);
    const gs = (t: string) => snapped.find((p) => p.type === t)?.value || '';
    hour24 = Number(gs('hour')) % 24;
    const dateKey = `${gs('year')}-${gs('month')}-${gs('day')}`;
    return { hourKey: `${dateKey}-${String(hour24).padStart(2, '0')}`, dateKey, hour24, minute };
  }
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  return { hourKey: `${dateKey}-${String(hour24).padStart(2, '0')}`, dateKey, hour24, minute };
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

export class NewLookSpecialScheduler {
  private readonly statePath: string;
  private state: NewLookSpecialState = { premiereDone: false, airedHours: [] };

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'new-look-special-state.json');
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<NewLookSpecialState>;
      this.state = {
        premiereDone: Boolean(parsed.premiereDone),
        airedHours: Array.isArray(parsed.airedHours) ? parsed.airedHours.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch {
      this.state = { premiereDone: false, airedHours: [] };
    }
  }

  getDue(nowMs = Date.now(), leadMin = 5): NewLookDueDecision {
    const cur = getEtHourWindow(nowMs, 0);
    // Stop cleanly after 12:00 AM midnight ET (2026-12-10-00 is the final top-of-hour airing!)
    if (cur.hourKey > NEW_LOOK_END_HOUR_KEY) {
      return { due: false, reason: 'none', hourKey: cur.hourKey };
    }
    if (!this.state.premiereDone) {
      return { due: true, reason: 'premiere', hourKey: cur.hourKey };
    }
    const target = getEtHourWindow(nowMs, leadMin);
    const inTopOfHourWindow = target.minute >= 54 || target.minute <= 6;
    if (
      inTopOfHourWindow &&
      target.hourKey >= '2026-12-09-13' &&
      target.hourKey <= NEW_LOOK_END_HOUR_KEY &&
      !this.state.airedHours.includes(target.hourKey)
    ) {
      return { due: true, reason: 'top-of-hour', hourKey: target.hourKey };
    }
    return { due: false, reason: 'none', hourKey: target.hourKey };
  }

  async markAired(decision: NewLookDueDecision): Promise<void> {
    if (decision.reason === 'premiere') {
      this.state.premiereDone = true;
    } else if (decision.reason === 'top-of-hour') {
      if (!this.state.airedHours.includes(decision.hourKey)) {
        this.state.airedHours.push(decision.hourKey);
      }
    }
    await writeFileAtomic(this.statePath, JSON.stringify(this.state, null, 2)).catch(() => {});
  }
}

export interface NewLookCachedMaster {
  version: number;
  durationSec: number;
  timeline: TranscriptLine[];
  sfxCount: number;
  artUrl?: string;
  artRenderSec?: number;
  artModel?: string;
  artStamp?: string;
}

export interface NewLookRenderDeps {
  stateDir: string;
  tmpDir: string;
  queueDir: string;
  priorityDir: string;
  stitchItems: (
    items: Array<{ kind: 'sfx'; sfx: SfxKind } | { kind: 'turn'; speaker: HostInfo['slot']; name: string; voice: string; text: string }>,
    workDir: string,
    outMp3: string,
  ) => Promise<{ durationSec: number; timeline: TranscriptLine[]; sfxCount: number }>;
  generateArt?: (segmentId: string) => Promise<{ artUrl: string; renderSec: number; model: string; stampLabel: string } | null>;
}

const MASTER_VERSION = 1;

export async function ensureAndEnqueueNewLookSpecial(
  seq: number,
  decision: NewLookDueDecision,
  scheduler: NewLookSpecialScheduler,
  deps: NewLookRenderDeps,
): Promise<SegmentMeta> {
  const specialsDir = join(deps.stateDir, 'specials');
  await mkdir(specialsDir, { recursive: true });
  const cacheMp3 = join(specialsDir, `${NEW_LOOK_SPECIAL_ID}.mp3`);
  const cacheMetaPath = join(specialsDir, `${NEW_LOOK_SPECIAL_ID}.json`);

  let cached: NewLookCachedMaster | null = null;
  try {
    const st = await stat(cacheMp3);
    if (st.size > 100_000) {
      const parsed = JSON.parse(await readFile(cacheMetaPath, 'utf8')) as Partial<NewLookCachedMaster>;
      if (parsed.version === MASTER_VERSION && typeof parsed.durationSec === 'number' && Array.isArray(parsed.timeline)) {
        cached = parsed as NewLookCachedMaster;
      }
    }
  } catch {}

  if (!cached) {
    const items = NEW_LOOK_SCRIPT.map((item) => {
      if (item.kind === 'sfx') return item;
      const h = NEW_LOOK_HOSTS[item.speaker];
      return { kind: 'turn' as const, speaker: h.slot, name: h.name, voice: h.voice, text: cleanDisplay(item.text) };
    });
    const tmpMp3 = `${cacheMp3}.${process.pid}.tmp`;
    const [stitched, artRes] = await Promise.all([
      deps.stitchItems(items, join(deps.tmpDir, NEW_LOOK_SPECIAL_ID), tmpMp3),
      deps.generateArt ? deps.generateArt(NEW_LOOK_SPECIAL_ID).catch(() => null) : Promise.resolve(null),
    ]);
    await rename(tmpMp3, cacheMp3);
    cached = {
      version: MASTER_VERSION,
      durationSec: Number(stitched.durationSec.toFixed(1)),
      timeline: stitched.timeline,
      sfxCount: stitched.sfxCount,
      ...(artRes ? { artUrl: artRes.artUrl, artRenderSec: artRes.renderSec, artModel: artRes.model, artStamp: artRes.stampLabel } : {}),
    };
    await writeFileAtomic(cacheMetaPath, JSON.stringify(cached, null, 2));
    console.log(
      `[new-look-special] mastered cached 5-min launch special (${cached.durationSec}s, ${cached.timeline.length} turns, ${cached.sfxCount} SFX) -> ${cacheMp3}`,
    );
  }

  const targetDir = decision.reason === 'premiere' ? deps.priorityDir : deps.queueDir;
  await mkdir(targetDir, { recursive: true });
  const id = `${String(seq).padStart(6, '0')}-new-look-special-${Date.now()}`;
  const outMp3 = join(targetDir, `${id}.mp3`);
  await copyFile(cacheMp3, outMp3);

  const meta: SegmentMeta = {
    id,
    seq,
    type: 'talk',
    title: NEW_LOOK_META.title,
    subtitle: NEW_LOOK_META.subtitle,
    sourceUrl: NEW_LOOK_META.sourceUrl,
    sourceLabel: NEW_LOOK_META.sourceLabel,
    durationSec: cached.durationSec,
    audioPath: outMp3,
    createdAt: new Date().toISOString(),
    ...(cached.artUrl
      ? {
          artUrl: cached.artUrl,
          artRenderSec: cached.artRenderSec,
          artModel: cached.artModel,
          artStamp: cached.artStamp,
        }
      : {}),
    hosts: [NEW_LOOK_HOSTS.host1, NEW_LOOK_HOSTS.host2, NEW_LOOK_HOSTS.larry],
    lines: cached.timeline,
  };

  await writeFileAtomic(join(targetDir, `${id}.json`), JSON.stringify(meta, null, 2));
  await scheduler.markAired(decision);
  console.log(
    `[new-look-special] enqueued (${decision.reason}, hourKey=${decision.hourKey}, dir=${decision.reason === 'premiere' ? 'priority' : 'queue'}) ${id} (${cached.durationSec}s)`,
  );
  return meta;
}
