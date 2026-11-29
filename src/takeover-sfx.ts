// Procedural broadcast-grade SFX & voice-filter engine for NIX/FM Takeover segments.
// Uses pure FFmpeg lavfi synthesis (zero external audio files, zero licensing issues).
// Every SFX is peak-limited and leveled conservatively so glitches, static, and cyber
// connections sound crisp and realistic without ever clipping or blasting listeners,
// and the final stitched track runs through the standard -16 LUFS broadcast master chain.

export type SfxKind =
  | 'STATIC_BURST'
  | 'GLITCH'
  | 'CYBER_CONNECT'
  | 'COMPUTER_LOCK'
  | 'TERMINAL_DENY'
  | 'SYSTEM_CHIME'
  | 'DROPOUT'
  | 'SIGNAL_RESTORE';

export type VoiceEffect = 'clean' | 'glitch' | 'pirate' | 'system';

export const VALID_SFX_KINDS = new Set<SfxKind>([
  'STATIC_BURST',
  'GLITCH',
  'CYBER_CONNECT',
  'COMPUTER_LOCK',
  'TERMINAL_DENY',
  'SYSTEM_CHIME',
  'DROPOUT',
  'SIGNAL_RESTORE',
]);

async function runFfmpeg(args: string[]): Promise<void> {
  const proc = Bun.spawn(['ffmpeg', '-y', '-loglevel', 'error', ...args], {
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`ffmpeg failed (${code}): ${stderr.slice(-300)}`);
  }
}

// Render a 24 kHz mono WAV SFX clip peak-limited to <= -6 dBFS so it sits cleanly
// underneath -16 LUFS studio voices without harshness or clipping.
export async function renderSfxWav(kind: SfxKind, outWav: string): Promise<number> {
  let expr = '';
  let durationSec = 0.6;
  let postFilter = 'highpass=f=120,lowpass=f=7500,alimiter=limit=0.45:attack=2:release=40';

  switch (kind) {
    case 'STATIC_BURST': {
      // Classic FM carrier crackle -> brief 110ms dead-air dropout -> squelch snap
      durationSec = 0.58;
      await runFfmpeg([
        '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=24000:amplitude=0.35:duration=0.58',
        '-af',
        'bandpass=f=2200:width_type=h:w=3200,' +
        "volume='if(between(t,0.22,0.34),0.02,if(lt(t,0.03),t/0.03,if(gt(t,0.52),(0.58-t)/0.06,1.1)))':eval=frame," +
        'alimiter=limit=0.35:attack=2:release=35',
        '-ar', '24000', '-ac', '1', outWav,
      ]);
      return durationSec;
    }
    case 'DROPOUT': {
      // Short static pop -> sudden 0.34s dead-air cut -> return pop
      durationSec = 0.50;
      await runFfmpeg([
        '-f', 'lavfi', '-i', 'anoisesrc=color=white:sample_rate=24000:amplitude=0.28:duration=0.50',
        '-af',
        'bandpass=f=1800:width_type=h:w=2400,' +
        "volume='if(lt(t,0.08),0.75*(1-t/0.08),if(gt(t,0.42),0.75*((t-0.42)/0.08),0))':eval=frame," +
        'alimiter=limit=0.35:attack=2:release=30',
        '-ar', '24000', '-ac', '1', outWav,
      ]);
      return durationSec;
    }
    case 'GLITCH': {
      // Digital bitstream tear + rhythmic stutter pulses (bitcrushed synthetic carrier)
      durationSec = 0.48;
      expr =
        '0.26*(sin(2*PI*(420+980*floor(mod(t*24,4)))*t)*lt(mod(t*18,1),0.65)' +
        '+0.35*sin(2*PI*1860*t)*gt(sin(2*PI*31*t),0))';
      postFilter =
        'acrusher=level_in=1:level_out=0.85:bits=6:mode=log:aa=1,' +
        'highpass=f=180,lowpass=f=6200,volume=-9dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.42:d=0.06,' +
        'alimiter=limit=0.35:attack=2:release=35';
      break;
    }
    case 'CYBER_CONNECT': {
      // Retro cyber-handshake: FSK data tones -> rising carrier warble -> crisp connection lock beep
      durationSec = 1.05;
      expr =
        '0.24*(' +
        'lt(t,0.18)*sin(2*PI*1100*t)+' +
        'between(t,0.18,0.34)*sin(2*PI*1650*t)+' +
        'between(t,0.34,0.68)*(0.7*sin(2*PI*(1200+550*sin(2*PI*22*t))*t)+0.3*sin(2*PI*2400*t))+' +
        'between(t,0.74,0.98)*sin(2*PI*1760*t)*(1-(t-0.74)/0.26)' +
        ')';
      postFilter =
        'bandpass=f=1600:width_type=h:w=2600,aecho=0.8:0.7:28:0.15,volume=-4dB,' +
        'afade=t=in:st=0:d=0.02,afade=t=out:st=0.96:d=0.09,' +
        'alimiter=limit=0.35:attack=2:release=40';
      break;
    }
    case 'COMPUTER_LOCK': {
      // Rapid terminal key-tap clicks followed by a clean two-tone system lock chime
      durationSec = 0.72;
      expr =
        '0.25*(' +
        'lt(t,0.36)*sin(2*PI*2200*t)*lt(mod(t*16,1),0.14)+' +
        'between(t,0.40,0.52)*sin(2*PI*880*t)+' +
        'between(t,0.54,0.68)*sin(2*PI*1320*t)' +
        ')';
      postFilter =
        'highpass=f=300,lowpass=f=5500,volume=-8dB,afade=t=out:st=0.64:d=0.08,' +
        'alimiter=limit=0.35:attack=2:release=35';
      break;
    }
    case 'TERMINAL_DENY': {
      // Classic two-pulse "permission denied" terminal error buzz
      durationSec = 0.62;
      expr =
        '0.25*(' +
        '(between(t,0.02,0.22)+between(t,0.28,0.54))*(0.6*sin(2*PI*220*t)+0.4*sin(2*PI*311*t)+0.2*sin(2*PI*440*t))' +
        ')';
      postFilter =
        'highpass=f=140,lowpass=f=2400,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.54:d=0.08,' +
        'alimiter=limit=0.35:attack=2:release=35';
      break;
    }
    case 'SYSTEM_CHIME': {
      // Cheesy broadcast-booth corporate 3-note PA chime (C5 -> E5 -> G5)
      durationSec = 0.92;
      expr =
        '0.24*(' +
        'between(t,0.02,0.28)*sin(2*PI*523.25*t)*exp(-5*(t-0.02))+' +
        'between(t,0.28,0.56)*sin(2*PI*659.25*t)*exp(-5*(t-0.28))+' +
        'between(t,0.56,0.90)*sin(2*PI*783.99*t)*exp(-4*(t-0.56))' +
        ')';
      postFilter =
        'aecho=0.85:0.75:35:0.18,volume=-4dB,afade=t=out:st=0.84:d=0.08,' +
        'alimiter=limit=0.35:attack=2:release=40';
      break;
    }
    case 'SIGNAL_RESTORE': {
      // Crisp ascending carrier re-lock sweep + soft relay click settling cleanly
      durationSec = 0.80;
      expr =
        '0.23*(' +
        'lt(t,0.48)*sin(2*PI*(340+900*t/0.48)*t)*(0.4+0.6*t/0.48)+' +
        'between(t,0.50,0.68)*sin(2*PI*1046.5*t)*exp(-9*(t-0.50))' +
        ')';
      postFilter =
        'highpass=f=200,lowpass=f=5000,volume=-7dB,afade=t=in:st=0:d=0.03,afade=t=out:st=0.70:d=0.10,' +
        'alimiter=limit=0.35:attack=2:release=40';
      break;
    }
  }

  await runFfmpeg([
    '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=24000:d=${durationSec.toFixed(2)}`,
    '-af', postFilter,
    '-ar', '24000', '-ac', '1', outWav,
  ]);
  return durationSec;
}

// Apply an optional broadcast voice effect to a rendered TTS turn WAV in place.
// Returns the path to use (same path if clean, filtered path otherwise).
export async function applyVoiceEffect(
  inWav: string,
  effect: VoiceEffect,
  outWav: string,
): Promise<string> {
  if (effect === 'clean') return inWav;

  let af = '';
  if (effect === 'pirate') {
    // Filtered outside pirate-radio signal: narrow radio bandpass + gentle bitcrush + subtle phaser
    af =
      'highpass=f=320,lowpass=f=2950,' +
      'acrusher=level_in=1:level_out=0.95:bits=10:mode=log:aa=1,' +
      'aphaser=in_gain=0.85:out_gain=0.92:delay=2.0:decay=0.30:speed=1.6,' +
      'acompressor=threshold=-20dB:ratio=3:attack=10:release=140,' +
      'alimiter=limit=0.78:attack=2:release=40';
  } else if (effect === 'system') {
    // Cheesy station-booth automated PA system voice
    af =
      'highpass=f=380,lowpass=f=3500,' +
      'aecho=0.85:0.8:20:0.16,flanger=delay=1.8:depth=1.2:speed=0.7,' +
      'alimiter=limit=0.78:attack=2:release=40';
  } else if (effect === 'glitch') {
    // Subtle digital stutter wobble as a host begins glitching off-script
    af =
      'highpass=f=220,lowpass=f=4800,' +
      'tremolo=f=14:d=0.35,' +
      'alimiter=limit=0.80:attack=2:release=40';
  }

  await runFfmpeg(['-i', inWav, '-af', af, '-ar', '24000', '-ac', '1', outWav]);
  return outWav;
}
