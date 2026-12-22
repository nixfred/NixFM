// Studio audio mixing helpers for NIX/FM:
// 1. Per-host signature broadcast mic EQ (level-neutral so every host stays locked at -19.0 LUFS pre-master)
// 2. Conversational micro-overlaps (85ms-135ms) on natural interruptions & snappy cross-speaker reactions
// 3. Continuous warm studio room-tone bed instead of dead digital silence between turns

export interface MixTurnCandidate {
  kind: 'turn' | 'sfx' | 'rawAudio' | 'phoneRing';
  speaker?: string;
  text?: string;
  durationSec: number;
}

export interface MixPlacement {
  index: number;
  startSec: number;
  endSec: number;
  /** Positive = pause gap before this item; Negative = natural conversational overlap with previous turn */
  offsetFromPrevEndSec: number;
}

// Energetic openings where real FM co-hosts naturally step onto the last ~100ms of the previous host's breath/tail
const OVERLAP_JUMP_IN_RE =
  /^(?:wait|hold on|hang on|stop|no way|nah|naah|oh come on|come on|exactly|right|yes|nope|haha|heh|whoa|listen|look|excuse me|bullshit|oh please|please|seriously|oh man|bro|dude|okay wait|wait a second|hold everything|are you kidding)\b/i;

/**
 * Per-host studio microphone EQ fingerprint (Shure SM7B / RE20 broadcast booth character).
 * All curves stay closely energy-balanced because tts.py already levels every host to -19.0 LUFS.
 */
export function getHostBoothEqFilter(voice: string, panFilter: string): string {
  const v = String(voice || '').toLowerCase();
  // Fred Nix real ElevenLabs v4 voice: already mastered with close-mic SM7B EQ & -15.5 LUFS leveling!
  if (v === 'fred_elevenlabs') {
    return panFilter;
  }
  // Bright female studio voices: silky SM7B warmth + gentle dual-band de-esser
  if (v === 'anna' || v === 'cosette' || v === 'eponine' || v === 'fantine' || v === 'alba') {
    return `highpass=f=75,equalizer=f=215:t=q:w=1.1:g=1.4,equalizer=f=5200:t=q:w=1.8:g=-1.8,equalizer=f=7400:t=q:w=1.6:g=-1.4,${panFilter}`;
  }
  // British / resonant anchor voices: tighter low-cut to remove chest mud + crisp articulation presence
  if (v === 'stuart_bell' || v === 'jean') {
    return `highpass=f=85,equalizer=f=2800:t=q:w=1.4:g=1.5,equalizer=f=5800:t=q:w=1.8:g=-1.1,${panFilter}`;
  }
  // Warm conversational lead voices (Larry cloned, Devon, Vera): balanced studio proximity + clean vocal cut
  if (v === 'am_eric' || v === 'larry' || v === 'larry_cloned' || v === 'paul' || v === 'vera') {
    return `highpass=f=70,equalizer=f=190:t=q:w=1.0:g=1.0,equalizer=f=3100:t=q:w=1.5:g=1.1,equalizer=f=6800:t=q:w=1.7:g=-1.3,${panFilter}`;
  }
  // Dedicated Kokoro international cruise & street guest voices (cruise_*, atl_*):
  // Smooth out Kokoro's 5-9 kHz synthetic sheen & sibilance with a silky ribbon-mic roll-off
  // plus warm close-mic body so new cruise guests & celebs sit buttery-smooth beside PocketTTS & Fred!
  if (v.startsWith('cruise_') || v.startsWith('atl_')) {
    return `highpass=f=80,equalizer=f=210:t=q:w=1.1:g=1.6,equalizer=f=2800:t=q:w=1.4:g=-1.2,equalizer=f=5200:t=q:w=1.6:g=-2.6,equalizer=f=7500:t=q:w=1.4:g=-2.4,lowpass=f=10500,${panFilter}`;
  }
  // Default / announcer voices: clean broadcast curve
  return `highpass=f=70,equalizer=f=200:t=q:w=1.0:g=1.2,equalizer=f=4800:t=q:w=1.8:g=-1.5,equalizer=f=7000:t=q:w=1.6:g=-1.2,${panFilter}`;
}

/**
 * Compute natural human transition timing (gap or micro-overlap) between consecutive broadcast items.
 * Never overlaps SFX, phone callers, same-speaker turns, or ultra-short (<1.4s) previous turns.
 */
export function computeTurnTransitionSec(prev: MixTurnCandidate, next: MixTurnCandidate): number {
  if (prev.kind === 'phoneRing' || prev.kind === 'sfx' || next.kind === 'sfx' || next.kind === 'phoneRing') {
    return 0.11;
  }
  if (prev.kind === 'rawAudio' || next.kind === 'rawAudio') {
    // Never step on a live human caller's last syllable
    return 0.22;
  }

  const prevText = (prev.text || '').trim();
  const nextText = (next.text || '').trim();
  const diffSpeaker = Boolean(prev.speaker && next.speaker && prev.speaker !== next.speaker);

  if (diffSpeaker && prev.durationSec >= 1.4 && next.durationSec >= 0.5) {
    // Previous host got cut off mid-thought ("...-" or trailing "...") -> tight 130ms interruption overlap
    if (/(?:--|-|—|\.\.\.|…)$/.test(prevText)) {
      return -0.13;
    }
    // Next host fires back with an energetic reaction / interruption ("Wait,", "Hold on!", "Haha,", "Exactly!")
    if (OVERLAP_JUMP_IN_RE.test(nextText)) {
      return -0.095;
    }
    // Ultra-snappy exclamation reply (<= 55 chars) -> crisp 85ms overlap
    if (nextText.length <= 55 && nextText.endsWith('!')) {
      return -0.085;
    }
  }

  // Natural conversational breathing gaps when not overlapping
  if (nextText.length <= 52) return 0.085;
  if (prevText.length < 95 || prevText.endsWith('?') || prevText.endsWith('!')) return 0.14;
  return 0.20;
}

/**
 * Plan exact start/end seconds for every clip on a shared broadcast timeline (supports micro-overlaps).
 */
export function planBroadcastMixTimeline(items: MixTurnCandidate[]): {
  placements: MixPlacement[];
  totalDurationSec: number;
} {
  const placements: MixPlacement[] = [];
  let cursor = 0;
  let maxEnd = 0;

  for (let i = 0; i < items.length; i++) {
    const cur = items[i]!;
    let offset = 0;
    if (i > 0) {
      offset = computeTurnTransitionSec(items[i - 1]!, cur);
      cursor = Math.max(0, cursor + offset);
    }
    const startSec = Number(cursor.toFixed(3));
    const endSec = Number((cursor + cur.durationSec).toFixed(3));
    placements.push({
      index: i,
      startSec,
      endSec,
      offsetFromPrevEndSec: offset,
    });
    cursor += cur.durationSec;
    if (cursor > maxEnd) maxEnd = cursor;
  }

  return {
    placements,
    totalDurationSec: Number(maxEnd.toFixed(3)),
  };
}

// Meter the decoded MP3, including fades and encoder overshoot. If necessary
// re-render from the same lossless inputs. Never normalize a lossy copy twice.
export const PROGRAM_LUFS = -16;
type MixCommand = (args:string[]) => Promise<{code:number; stderr:string}>;
export function programMeter(report: string) {
  const lufs = Number(/\bI:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(report)?.[1]);
  const peak = Number(/\bPeak:\s+(-?\d+(?:\.\d+)?) dBFS/.exec(report)?.[1]);
  if (!Number.isFinite(lufs) || !Number.isFinite(peak) || lufs < -40)
    throw new Error('[studio-mix] silent or unmeasured programme');
  return {lufs, peak};
}

export async function renderProgramMaster(
  file: string, run: MixCommand, render: (post: string) => Promise<void>, studio: boolean,
) {
  await render('');
  if (!studio) return;
  const measure = async () => {
    const res = await run(['ffmpeg', '-nostdin', '-hide_banner', '-nostats', '-i', file,
      '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-']);
    if (res.code !== 0) throw new Error('[studio-mix] meter failed: ' + res.stderr.slice(-160));
    return programMeter(res.stderr);
  };
  let meter = await measure();
  const gain = PROGRAM_LUFS - meter.lufs;
  if (Math.abs(gain) > 0.5 || meter.peak > -1.1) {
    if (Math.abs(gain) > 6) throw new Error('[studio-mix] suspect master level ' + meter.lufs);
    await render(',aresample=44100,volume=' + gain.toFixed(2) +
      'dB,alimiter=limit=0.76:attack=5:release=70:level=0:latency=1');
    meter = await measure();
  }
  console.log('[studio-mix]', file.split('/').pop(), meter.lufs, 'LUFS,', meter.peak, 'dBTP');
  if (Math.abs(PROGRAM_LUFS - meter.lufs) > 1 || meter.peak > -1)
    throw new Error('[studio-mix] refusing out-of-range master');
}
