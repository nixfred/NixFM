// Broadcast-grade procedural SFX library for NIX/FM (58 studio sound effects: 8 core takeover + 50 new).
// Pure FFmpeg lavfi synthesis (zero external assets, zero licensing issues).
// Every SFX is disk-cached in ${NIXFM_STATE_DIR}/sfx-cache/v1/ (rendered once, reused in <1ms),
// smoothly faded, band-shaped, and peak-limited (<= -9 dBFS) so SFX spice up every segment
// cleanly underneath -16 LUFS studio voices without ever clipping or blasting listeners.

import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export type SfxCategory = 'takeover' | 'studio' | 'comedy' | 'tech' | 'scifi' | 'accent';

export type SfxKind =
  // 8 core takeover / cyber / glitch SFX
  | 'STATIC_BURST'
  | 'GLITCH'
  | 'CYBER_CONNECT'
  | 'COMPUTER_LOCK'
  | 'TERMINAL_DENY'
  | 'SYSTEM_CHIME'
  | 'DROPOUT'
  | 'SIGNAL_RESTORE'
  // 10 FM studio & radio transitions
  | 'WHOOSH_IN'
  | 'WHOOSH_OUT'
  | 'RADIO_STINGER'
  | 'NEWS_ALERT'
  | 'BREAKING_PULSE'
  | 'STUDIO_BELL'
  | 'MIC_SWITCH'
  | 'TAPE_REWIND'
  | 'TAPE_STOP'
  | 'DIAL_TUNE'
  // 10 comedy, reactions & banter punctuation
  | 'RIMSHOT'
  | 'RECORD_SCRATCH'
  | 'SAD_TROMBONE'
  | 'AIRHORN_LIGHT'
  | 'CASH_REGISTER'
  | 'MIC_DROP'
  | 'DRAMATIC_BOOM'
  | 'SUSPENSE_STING'
  | 'POP_BLIP'
  | 'SPRING_BOING'
  // 10 tech, terminal & coding desk
  | 'KEY_CLACK'
  | 'COMPILE_OK'
  | 'BUILD_FAIL'
  | 'MODEM_CHIRP'
  | 'SERVER_HUM_UP'
  | 'PING_ECHO'
  | 'PACKET_ZIP'
  | 'HDD_SEEK'
  | 'NOTIFICATION_PING'
  | 'POWER_DOWN'
  // 10 AI, sci-fi & cyber desk
  | 'AI_WAKE'
  | 'LASER_ZAP'
  | 'SCANNER_SWEEP'
  | 'HOLOGRAM_HUM'
  | 'QUANTUM_CHIME'
  | 'ROBOT_BLEEP'
  | 'TELEPORT_WARP'
  | 'MATRIX_CASCADE'
  | 'SHIELD_UP'
  | 'ALERT_KLAXON'
  // 10 audience, time, spotlight & musical accents
  | 'APPLAUSE_BURST'
  | 'DOORBELL_STUDIO'
  | 'PHONE_RING'
  | 'CAMERA_SHUTTER'
  | 'CLOCK_TICK'
  | 'GONG_SOFT'
  | 'SPARKLE_RISE'
  | 'BASS_DROP'
  | 'SYNTH_STAB'
  | 'OUTRO_SWISH';

export type VoiceEffect = 'clean' | 'glitch' | 'pirate' | 'system';

export interface SfxSpec {
  kind: SfxKind;
  category: SfxCategory;
  durationSec: number;
  hint: string;
  noise?: {
    color: 'white' | 'pink' | 'brown';
    amplitude: number;
    af: string;
  };
  expr?: string;
  postFilter?: string;
}

const DEFAULT_LIMITER = 'alimiter=limit=0.33:attack=2:release=40';

export const SFX_CATALOG: Record<SfxKind, SfxSpec> = {
  // === 1. CORE TAKEOVER / CYBER / GLITCH (8) ===
  STATIC_BURST: {
    kind: 'STATIC_BURST',
    category: 'takeover',
    durationSec: 0.58,
    hint: 'FM carrier crackle and squelch snap',
    noise: {
      color: 'pink',
      amplitude: 0.34,
      af:
        'bandpass=f=2200:width_type=h:w=3200,' +
        "volume='if(between(t,0.22,0.34),0.02,if(lt(t,0.03),t/0.03,if(gt(t,0.52),(0.58-t)/0.06,1.0)))':eval=frame," +
        DEFAULT_LIMITER,
    },
  },
  DROPOUT: {
    kind: 'DROPOUT',
    category: 'takeover',
    durationSec: 0.50,
    hint: 'brief signal dropout cut with return pop',
    noise: {
      color: 'white',
      amplitude: 0.26,
      af:
        'bandpass=f=1800:width_type=h:w=2400,' +
        "volume='if(lt(t,0.08),0.72*(1-t/0.08),if(gt(t,0.42),0.72*((t-0.42)/0.08),0))':eval=frame," +
        DEFAULT_LIMITER,
    },
  },
  GLITCH: {
    kind: 'GLITCH',
    category: 'takeover',
    durationSec: 0.48,
    hint: 'digital bitstream stutter glitch',
    expr:
      '0.26*(sin(2*PI*(420+980*floor(mod(t*24,4)))*t)*lt(mod(t*18,1),0.65)+0.35*sin(2*PI*1860*t)*gt(sin(2*PI*31*t),0))',
    postFilter: `acrusher=level_in=1:level_out=0.85:bits=6:mode=log:aa=1,highpass=f=180,lowpass=f=6200,volume=-9dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.42:d=0.06,${DEFAULT_LIMITER}`,
  },
  CYBER_CONNECT: {
    kind: 'CYBER_CONNECT',
    category: 'takeover',
    durationSec: 1.05,
    hint: 'retro cyber handshake and carrier lock',
    expr:
      '0.24*(lt(t,0.18)*sin(2*PI*1100*t)+between(t,0.18,0.34)*sin(2*PI*1650*t)+between(t,0.34,0.68)*(0.7*sin(2*PI*(1200+550*sin(2*PI*22*t))*t)+0.3*sin(2*PI*2400*t))+between(t,0.74,0.98)*sin(2*PI*1760*t)*(1-(t-0.74)/0.26))',
    postFilter: `bandpass=f=1600:width_type=h:w=2600,aecho=0.8:0.7:28:0.15,volume=-5dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.96:d=0.09,${DEFAULT_LIMITER}`,
  },
  COMPUTER_LOCK: {
    kind: 'COMPUTER_LOCK',
    category: 'takeover',
    durationSec: 0.72,
    hint: 'rapid key taps and two-tone lock chime',
    expr:
      '0.25*(lt(t,0.36)*sin(2*PI*2200*t)*lt(mod(t*16,1),0.14)+between(t,0.40,0.52)*sin(2*PI*880*t)+between(t,0.54,0.68)*sin(2*PI*1320*t))',
    postFilter: `highpass=f=300,lowpass=f=5500,volume=-8dB,afade=t=out:st=0.64:d=0.08,${DEFAULT_LIMITER}`,
  },
  TERMINAL_DENY: {
    kind: 'TERMINAL_DENY',
    category: 'takeover',
    durationSec: 0.62,
    hint: 'two-pulse permission denied terminal buzz',
    expr:
      '0.25*((between(t,0.02,0.22)+between(t,0.28,0.54))*(0.6*sin(2*PI*220*t)+0.4*sin(2*PI*311*t)+0.2*sin(2*PI*440*t)))',
    postFilter: `highpass=f=140,lowpass=f=2400,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.54:d=0.08,${DEFAULT_LIMITER}`,
  },
  SYSTEM_CHIME: {
    kind: 'SYSTEM_CHIME',
    category: 'takeover',
    durationSec: 0.92,
    hint: 'studio 3-note PA announcement chime',
    expr:
      '0.24*(between(t,0.02,0.28)*sin(2*PI*523.25*t)*exp(-5*(t-0.02))+between(t,0.28,0.56)*sin(2*PI*659.25*t)*exp(-5*(t-0.28))+between(t,0.56,0.90)*sin(2*PI*783.99*t)*exp(-4*(t-0.56)))',
    postFilter: `aecho=0.85:0.75:35:0.18,volume=-5dB,afade=t=out:st=0.84:d=0.08,${DEFAULT_LIMITER}`,
  },
  SIGNAL_RESTORE: {
    kind: 'SIGNAL_RESTORE',
    category: 'takeover',
    durationSec: 0.80,
    hint: 'clean ascending carrier re-lock sweep',
    expr:
      '0.23*(lt(t,0.48)*sin(2*PI*(340+900*t/0.48)*t)*(0.4+0.6*t/0.48)+between(t,0.50,0.68)*sin(2*PI*1046.5*t)*exp(-9*(t-0.50)))',
    postFilter: `highpass=f=200,lowpass=f=5000,volume=-7dB,afade=t=in:st=0:d=0.03,afade=t=out:st=0.70:d=0.10,${DEFAULT_LIMITER}`,
  },

  // === 2. FM STUDIO & RADIO TRANSITIONS (10) ===
  WHOOSH_IN: {
    kind: 'WHOOSH_IN',
    category: 'studio',
    durationSec: 0.65,
    hint: 'smooth airy upward FM topic entrance whoosh',
    noise: {
      color: 'pink',
      amplitude: 0.42,
      af:
        "bandpass=f=900:width_type=h:w=1200,aphaser=in_gain=0.8:out_gain=0.9:delay=2.5:decay=0.4:speed=1.4," +
        "volume='sin(PI*t/0.65)*sin(PI*t/0.65)*0.9':eval=frame," +
        DEFAULT_LIMITER,
    },
  },
  WHOOSH_OUT: {
    kind: 'WHOOSH_OUT',
    category: 'studio',
    durationSec: 0.60,
    hint: 'warm downward FM topic transition swoosh',
    noise: {
      color: 'brown',
      amplitude: 0.48,
      af:
        "bandpass=f=700:width_type=h:w=1100,flanger=delay=2:depth=1.5:speed=1.2," +
        "volume='(1-t/0.60)*sin(PI*t/0.60)*1.1':eval=frame," +
        DEFAULT_LIMITER,
    },
  },
  RADIO_STINGER: {
    kind: 'RADIO_STINGER',
    category: 'studio',
    durationSec: 0.78,
    hint: 'crisp upbeat FM radio synth chord sting',
    expr:
      '0.22*(between(t,0.02,0.16)*sin(2*PI*440*t)*exp(-8*(t-0.02))+between(t,0.14,0.30)*sin(2*PI*554.37*t)*exp(-7*(t-0.14))+between(t,0.26,0.76)*(0.45*sin(2*PI*659.25*t)+0.35*sin(2*PI*880*t)+0.25*sin(2*PI*1108.73*t))*exp(-4.5*(t-0.26)))',
    postFilter: `highpass=f=180,lowpass=f=6500,aecho=0.85:0.75:40:0.18,volume=-5dB,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },
  NEWS_ALERT: {
    kind: 'NEWS_ALERT',
    category: 'studio',
    durationSec: 0.82,
    hint: 'classic punchy news desk teletype chime',
    expr:
      '0.24*(between(t,0.02,0.13)*sin(2*PI*880*t)+between(t,0.16,0.27)*sin(2*PI*880*t)+between(t,0.30,0.41)*sin(2*PI*1174.66*t)+between(t,0.45,0.78)*(0.6*sin(2*PI*880*t)+0.4*sin(2*PI*1318.51*t))*exp(-6*(t-0.45)))',
    postFilter: `highpass=f=240,lowpass=f=6000,aecho=0.85:0.7:30:0.16,volume=-6dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.72:d=0.10,${DEFAULT_LIMITER}`,
  },
  BREAKING_PULSE: {
    kind: 'BREAKING_PULSE',
    category: 'studio',
    durationSec: 0.72,
    hint: 'urgent deep news radar double-pulse',
    expr:
      '0.26*((between(t,0.02,0.24)*exp(-7*(t-0.02))+between(t,0.30,0.68)*exp(-5*(t-0.30)))*(0.65*sin(2*PI*146.83*t)+0.45*sin(2*PI*293.66*t)+0.25*sin(2*PI*587.33*t)))',
    postFilter: `highpass=f=90,lowpass=f=4500,aecho=0.85:0.75:45:0.20,volume=-5dB,afade=t=out:st=0.62:d=0.10,${DEFAULT_LIMITER}`,
  },
  STUDIO_BELL: {
    kind: 'STUDIO_BELL',
    category: 'studio',
    durationSec: 0.85,
    hint: 'warm brass desk bell ding for key takeaways',
    expr:
      '0.24*(0.6*sin(2*PI*1567.98*t)+0.3*sin(2*PI*3135.96*t)+0.15*sin(2*PI*4703.94*t))*exp(-5.2*t)',
    postFilter: `highpass=f=400,lowpass=f=7500,volume=-6dB,afade=t=in:st=0:d=0.005,afade=t=out:st=0.75:d=0.10,${DEFAULT_LIMITER}`,
  },
  MIC_SWITCH: {
    kind: 'MIC_SWITCH',
    category: 'studio',
    durationSec: 0.28,
    hint: 'crisp physical studio console toggle click',
    expr:
      '0.28*(between(t,0.04,0.08)*sin(2*PI*1800*t)*exp(-65*(t-0.04))+between(t,0.12,0.18)*sin(2*PI*920*t)*exp(-45*(t-0.12)))',
    postFilter: `highpass=f=260,lowpass=f=5500,volume=-6dB,afade=t=out:st=0.22:d=0.06,${DEFAULT_LIMITER}`,
  },
  TAPE_REWIND: {
    kind: 'TAPE_REWIND',
    category: 'studio',
    durationSec: 0.56,
    hint: 'playful high-speed analog tape zip-back',
    expr:
      '0.24*(sin(2*PI*(620+2100*t*t)*t)*0.7+sin(2*PI*(1100+900*sin(2*PI*28*t))*t)*0.3)',
    postFilter: `bandpass=f=2200:width_type=h:w=3000,volume=-8dB,afade=t=in:st=0:d=0.04,afade=t=out:st=0.46:d=0.10,${DEFAULT_LIMITER}`,
  },
  TAPE_STOP: {
    kind: 'TAPE_STOP',
    category: 'studio',
    durationSec: 0.64,
    hint: 'classic vinyl or tape pitch-down brake stop',
    expr:
      '0.26*(0.6*sin(2*PI*(520*exp(-4.2*t))*t)+0.4*sin(2*PI*(780*exp(-4.2*t))*t))*exp(-1.5*t)',
    postFilter: `highpass=f=85,lowpass=f=4500,volume=-6dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.54:d=0.10,${DEFAULT_LIMITER}`,
  },
  DIAL_TUNE: {
    kind: 'DIAL_TUNE',
    category: 'studio',
    durationSec: 0.62,
    hint: 'short analog FM radio dial tuning sweep',
    expr:
      '0.22*(sin(2*PI*(400+1400*sin(2*PI*2.2*t))*t)*0.55+sin(2*PI*(1900-1100*t)*t)*0.45*lt(mod(t*14,1),0.55))',
    postFilter: `bandpass=f=1500:width_type=h:w=2200,volume=-8dB,afade=t=in:st=0:d=0.04,afade=t=out:st=0.52:d=0.10,${DEFAULT_LIMITER}`,
  },

  // === 3. COMEDY, REACTIONS & BANTER PUNCTUATION (10) ===
  RIMSHOT: {
    kind: 'RIMSHOT',
    category: 'comedy',
    durationSec: 0.88,
    hint: 'classic comedy ba-dum-tss drum sting',
    expr:
      '0.28*(between(t,0.02,0.14)*sin(2*PI*(190*exp(-18*(t-0.02)))*(t-0.02))*exp(-18*(t-0.02))+between(t,0.20,0.34)*sin(2*PI*(135*exp(-14*(t-0.20)))*(t-0.20))*exp(-14*(t-0.20))+between(t,0.40,0.85)*(0.45*sin(2*PI*3400*t)+0.35*sin(2*PI*5120*t)+0.25*sin(2*PI*6780*t))*exp(-7*(t-0.40)))',
    postFilter: `highpass=f=90,lowpass=f=7800,volume=-6dB,afade=t=out:st=0.78:d=0.10,${DEFAULT_LIMITER}`,
  },
  RECORD_SCRATCH: {
    kind: 'RECORD_SCRATCH',
    category: 'comedy',
    durationSec: 0.44,
    hint: 'DJ vinyl halt scratch for plot twists and hot takes',
    expr:
      '0.27*(sin(2*PI*(240+1650*abs(sin(2*PI*7.5*t)))*t)*0.75+0.25*sin(2*PI*(950+700*cos(2*PI*19*t))*t))',
    postFilter: `bandpass=f=1800:width_type=h:w=2800,acrusher=level_in=1:level_out=0.9:bits=8:mode=log:aa=1,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.36:d=0.08,${DEFAULT_LIMITER}`,
  },
  SAD_TROMBONE: {
    kind: 'SAD_TROMBONE',
    category: 'comedy',
    durationSec: 1.12,
    hint: 'cheeky descending 3-note wah-wah-waaah for tech fails',
    expr:
      '0.24*(between(t,0.02,0.30)*(0.6*sin(2*PI*293.66*t)+0.3*sin(2*PI*587.33*t))+between(t,0.34,0.62)*(0.6*sin(2*PI*277.18*t)+0.3*sin(2*PI*554.37*t))+between(t,0.66,1.08)*(0.6*sin(2*PI*(261.63-16*(t-0.66)+4*sin(2*PI*6*t))*t)+0.3*sin(2*PI*(523.25-32*(t-0.66))*t))*exp(-1.8*(t-0.66)))',
    postFilter: `highpass=f=140,lowpass=f=2800,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=1.00:d=0.12,${DEFAULT_LIMITER}`,
  },
  AIRHORN_LIGHT: {
    kind: 'AIRHORN_LIGHT',
    category: 'comedy',
    durationSec: 0.76,
    hint: 'studio-leveled playful hype double-horn stab',
    expr:
      '0.22*((between(t,0.02,0.20)+between(t,0.25,0.68)*exp(-2.2*(t-0.25)))*(0.45*sin(2*PI*466.16*t)+0.35*sin(2*PI*587.33*t)+0.30*sin(2*PI*932.33*t)+0.20*sin(2*PI*1398.5*t)))',
    postFilter: `highpass=f=280,lowpass=f=4800,aecho=0.85:0.75:35:0.18,volume=-9dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.66:d=0.10,${DEFAULT_LIMITER}`,
  },
  CASH_REGISTER: {
    kind: 'CASH_REGISTER',
    category: 'comedy',
    durationSec: 0.78,
    hint: 'crisp mechanical cha-ching bell for big wins or stats',
    expr:
      '0.25*(between(t,0.02,0.16)*sin(2*PI*1250*t)*lt(mod(t*42,1),0.35)+between(t,0.20,0.75)*(0.55*sin(2*PI*2093*t)+0.35*sin(2*PI*4186*t)+0.20*sin(2*PI*3136*t))*exp(-6.5*(t-0.20)))',
    postFilter: `highpass=f=500,lowpass=f=7800,volume=-7dB,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },
  MIC_DROP: {
    kind: 'MIC_DROP',
    category: 'comedy',
    durationSec: 0.62,
    hint: 'warm studio mic thud for killer zingers',
    expr:
      '0.30*(between(t,0.03,0.30)*sin(2*PI*(115*exp(-11*(t-0.03)))*(t-0.03))*exp(-10*(t-0.03))+between(t,0.24,0.52)*0.45*sin(2*PI*(145*exp(-15*(t-0.24)))*(t-0.24))*exp(-14*(t-0.24)))',
    postFilter: `highpass=f=60,lowpass=f=1800,volume=-4dB,afade=t=out:st=0.52:d=0.10,${DEFAULT_LIMITER}`,
  },
  DRAMATIC_BOOM: {
    kind: 'DRAMATIC_BOOM',
    category: 'comedy',
    durationSec: 0.90,
    hint: 'tight cinema sub-bass impact hit for big reveals',
    expr:
      '0.30*(0.7*sin(2*PI*(92*exp(-2.8*t))*t)+0.35*sin(2*PI*(184*exp(-3.5*t))*t)+0.15*sin(2*PI*62*t))*exp(-3.2*t)',
    postFilter: `highpass=f=48,lowpass=f=1600,aecho=0.85:0.75:55:0.22,volume=-4dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.78:d=0.12,${DEFAULT_LIMITER}`,
  },
  SUSPENSE_STING: {
    kind: 'SUSPENSE_STING',
    category: 'comedy',
    durationSec: 0.85,
    hint: 'brief dramatic diminished chord tension stab',
    expr:
      '0.23*(0.4*sin(2*PI*220*t)+0.35*sin(2*PI*261.63*t)+0.35*sin(2*PI*311.13*t)+0.30*sin(2*PI*369.99*t))*exp(-3.5*t)',
    postFilter: `highpass=f=150,lowpass=f=4200,aecho=0.85:0.75:45:0.22,volume=-6dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.74:d=0.11,${DEFAULT_LIMITER}`,
  },
  POP_BLIP: {
    kind: 'POP_BLIP',
    category: 'comedy',
    durationSec: 0.30,
    hint: 'clean bubbly pop blip for quick asides',
    expr:
      '0.26*sin(2*PI*(320+980*t/0.22)*t)*exp(-14*t)',
    postFilter: `highpass=f=220,lowpass=f=5200,volume=-6dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.22:d=0.08,${DEFAULT_LIMITER}`,
  },
  SPRING_BOING: {
    kind: 'SPRING_BOING',
    category: 'comedy',
    durationSec: 0.65,
    hint: 'playful rubbery bounce for absurd bugs or hot takes',
    expr:
      '0.25*sin(2*PI*(240+180*t+95*sin(2*PI*14*t)*exp(-3*t))*t)*exp(-3.2*t)',
    postFilter: `highpass=f=160,lowpass=f=4200,volume=-6dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.55:d=0.10,${DEFAULT_LIMITER}`,
  },

  // === 4. TECH, TERMINAL & CODING DESK (10) ===
  KEY_CLACK: {
    kind: 'KEY_CLACK',
    category: 'tech',
    durationSec: 0.54,
    hint: 'crisp rapid mechanical keyboard typing burst',
    expr:
      '0.27*(sin(2*PI*(1650+450*floor(mod(t*21,3)))*t)*lt(mod(t*15,1),0.13)+0.5*sin(2*PI*780*t)*lt(mod(t*15+0.04,1),0.09))',
    postFilter: `highpass=f=350,lowpass=f=6500,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.46:d=0.08,${DEFAULT_LIMITER}`,
  },
  COMPILE_OK: {
    kind: 'COMPILE_OK',
    category: 'tech',
    durationSec: 0.64,
    hint: 'bright ascending major-third build succeeded chime',
    expr:
      '0.24*(between(t,0.02,0.22)*sin(2*PI*587.33*t)*exp(-7*(t-0.02))+between(t,0.18,0.60)*(0.65*sin(2*PI*880*t)+0.35*sin(2*PI*1174.66*t))*exp(-5*(t-0.18)))',
    postFilter: `highpass=f=280,lowpass=f=6800,aecho=0.85:0.7:28:0.15,volume=-6dB,afade=t=out:st=0.54:d=0.10,${DEFAULT_LIMITER}`,
  },
  BUILD_FAIL: {
    kind: 'BUILD_FAIL',
    category: 'tech',
    durationSec: 0.58,
    hint: 'low descending double-tone compiler error bonk',
    expr:
      '0.25*(between(t,0.02,0.22)*(0.7*sin(2*PI*246.94*t)+0.3*sin(2*PI*370*t))*exp(-6*(t-0.02))+between(t,0.25,0.54)*(0.7*sin(2*PI*185*t)+0.3*sin(2*PI*277.18*t))*exp(-5*(t-0.25)))',
    postFilter: `highpass=f=120,lowpass=f=2800,volume=-6dB,afade=t=out:st=0.48:d=0.10,${DEFAULT_LIMITER}`,
  },
  MODEM_CHIRP: {
    kind: 'MODEM_CHIRP',
    category: 'tech',
    durationSec: 0.58,
    hint: 'short nostalgic dial-up data carrier chirp',
    expr:
      '0.22*(between(t,0.02,0.26)*sin(2*PI*(1200+600*floor(mod(t*32,2)))*t)+between(t,0.28,0.54)*sin(2*PI*(1850+420*sin(2*PI*28*t))*t))',
    postFilter: `bandpass=f=1800:width_type=h:w=2400,volume=-8dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.50:d=0.08,${DEFAULT_LIMITER}`,
  },
  SERVER_HUM_UP: {
    kind: 'SERVER_HUM_UP',
    category: 'tech',
    durationSec: 0.80,
    hint: 'smooth server rack spin-up deploy whoosh',
    expr:
      '0.22*(0.5*sin(2*PI*(130+420*t)*t)+0.35*sin(2*PI*(260+840*t)*t)+0.15*sin(2*PI*(520+1200*t)*t))*(t/0.80)',
    postFilter: `highpass=f=110,lowpass=f=4800,volume=-7dB,afade=t=in:st=0:d=0.06,afade=t=out:st=0.68:d=0.12,${DEFAULT_LIMITER}`,
  },
  PING_ECHO: {
    kind: 'PING_ECHO',
    category: 'tech',
    durationSec: 0.82,
    hint: 'clean network sonar ICMP ping with soft echo',
    expr:
      '0.24*sin(2*PI*1318.51*t)*exp(-10*t)',
    postFilter: `highpass=f=400,lowpass=f=6000,aecho=0.85:0.75:140|280:0.45|0.22,volume=-6dB,afade=t=out:st=0.72:d=0.10,${DEFAULT_LIMITER}`,
  },
  PACKET_ZIP: {
    kind: 'PACKET_ZIP',
    category: 'tech',
    durationSec: 0.42,
    hint: 'fast rising network telemetry data zip',
    expr:
      '0.23*(sin(2*PI*(520+2400*t)*t)*lt(mod(t*44,1),0.65))',
    postFilter: `highpass=f=350,lowpass=f=6200,volume=-8dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.34:d=0.08,${DEFAULT_LIMITER}`,
  },
  HDD_SEEK: {
    kind: 'HDD_SEEK',
    category: 'tech',
    durationSec: 0.50,
    hint: 'vintage hard-drive actuator click-clack burst',
    expr:
      '0.26*(sin(2*PI*(540+620*floor(mod(t*37,4)))*t)*lt(mod(t*24,1),0.18))',
    postFilter: `bandpass=f=1200:width_type=h:w=1800,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.42:d=0.08,${DEFAULT_LIMITER}`,
  },
  NOTIFICATION_PING: {
    kind: 'NOTIFICATION_PING',
    category: 'tech',
    durationSec: 0.56,
    hint: 'modern crisp two-note desktop alert ping',
    expr:
      '0.24*(between(t,0.02,0.22)*sin(2*PI*987.77*t)*exp(-9*(t-0.02))+between(t,0.16,0.52)*sin(2*PI*1479.98*t)*exp(-7*(t-0.16)))',
    postFilter: `highpass=f=400,lowpass=f=6800,volume=-6dB,afade=t=out:st=0.46:d=0.10,${DEFAULT_LIMITER}`,
  },
  POWER_DOWN: {
    kind: 'POWER_DOWN',
    category: 'tech',
    durationSec: 0.72,
    hint: 'smooth descending synth power-off sweep',
    expr:
      '0.25*(0.65*sin(2*PI*(660*exp(-3.4*t))*t)+0.35*sin(2*PI*(330*exp(-3.4*t))*t))*exp(-1.4*t)',
    postFilter: `highpass=f=80,lowpass=f=4400,volume=-6dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.60:d=0.12,${DEFAULT_LIMITER}`,
  },

  // === 5. AI, SCI-FI & CYBER DESK (10) ===
  AI_WAKE: {
    kind: 'AI_WAKE',
    category: 'scifi',
    durationSec: 0.92,
    hint: 'shimmering harmonic neural-core wake-up swell',
    expr:
      '0.22*(0.45*sin(2*PI*(261.63+130*t)*t)+0.35*sin(2*PI*(392+196*t)*t)+0.25*sin(2*PI*(523.25+261*t)*t))*sin(PI*t/0.92)',
    postFilter: `highpass=f=180,lowpass=f=6200,aecho=0.85:0.75:45:0.22,volume=-6dB,afade=t=out:st=0.80:d=0.12,${DEFAULT_LIMITER}`,
  },
  LASER_ZAP: {
    kind: 'LASER_ZAP',
    category: 'scifi',
    durationSec: 0.42,
    hint: 'clean retro sci-fi downward frequency zap',
    expr:
      '0.24*sin(2*PI*(2100*exp(-6.5*t)+180)*t)*exp(-3.5*t)',
    postFilter: `highpass=f=220,lowpass=f=5800,volume=-8dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.34:d=0.08,${DEFAULT_LIMITER}`,
  },
  SCANNER_SWEEP: {
    kind: 'SCANNER_SWEEP',
    category: 'scifi',
    durationSec: 0.78,
    hint: 'futuristic radar or security scanner sweep',
    expr:
      '0.22*(sin(2*PI*(640+460*sin(2*PI*2.6*t))*t)*0.7+0.3*sin(2*PI*1280*t))*sin(PI*t/0.78)',
    postFilter: `bandpass=f=1200:width_type=h:w=2000,aecho=0.85:0.7:35:0.18,volume=-7dB,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },
  HOLOGRAM_HUM: {
    kind: 'HOLOGRAM_HUM',
    category: 'scifi',
    durationSec: 0.80,
    hint: 'glassy sci-fi holographic interface shimmer',
    expr:
      '0.22*(0.4*sin(2*PI*440*t)+0.35*sin(2*PI*660*t)+0.25*sin(2*PI*(880+18*sin(2*PI*9*t))*t))*sin(PI*t/0.80)',
    postFilter: `highpass=f=260,lowpass=f=5600,flanger=delay=2:depth=1.5:speed=1.5,volume=-7dB,afade=t=out:st=0.68:d=0.12,${DEFAULT_LIMITER}`,
  },
  QUANTUM_CHIME: {
    kind: 'QUANTUM_CHIME',
    category: 'scifi',
    durationSec: 0.88,
    hint: 'crystalline high-harmonic fifth arpeggio chime',
    expr:
      '0.22*(between(t,0.02,0.34)*sin(2*PI*783.99*t)*exp(-7*(t-0.02))+between(t,0.16,0.52)*sin(2*PI*1174.66*t)*exp(-6*(t-0.16))+between(t,0.32,0.84)*sin(2*PI*1567.98*t)*exp(-5*(t-0.32)))',
    postFilter: `highpass=f=450,lowpass=f=7600,aecho=0.85:0.75:45:0.20,volume=-6dB,afade=t=out:st=0.76:d=0.12,${DEFAULT_LIMITER}`,
  },
  ROBOT_BLEEP: {
    kind: 'ROBOT_BLEEP',
    category: 'scifi',
    durationSec: 0.56,
    hint: 'expressive R2-style triple chirp bleep',
    expr:
      '0.23*(between(t,0.02,0.15)*sin(2*PI*(980+620*(t-0.02)/0.13)*t)+between(t,0.18,0.31)*sin(2*PI*(1520-520*(t-0.18)/0.13)*t)+between(t,0.35,0.52)*sin(2*PI*(1120+880*(t-0.35)/0.17)*t))',
    postFilter: `highpass=f=420,lowpass=f=5800,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.48:d=0.08,${DEFAULT_LIMITER}`,
  },
  TELEPORT_WARP: {
    kind: 'TELEPORT_WARP',
    category: 'scifi',
    durationSec: 0.74,
    hint: 'rising phase-modulated sci-fi warp shimmer',
    expr:
      '0.23*(sin(2*PI*(320+980*t+140*sin(2*PI*16*t))*t))*sin(PI*t/0.74)',
    postFilter: `highpass=f=220,lowpass=f=5800,aphaser=in_gain=0.85:out_gain=0.9:delay=2:decay=0.35:speed=1.8,volume=-7dB,afade=t=out:st=0.64:d=0.10,${DEFAULT_LIMITER}`,
  },
  MATRIX_CASCADE: {
    kind: 'MATRIX_CASCADE',
    category: 'scifi',
    durationSec: 0.68,
    hint: 'rapid digital code rain arpeggio ticks',
    expr:
      '0.22*(sin(2*PI*(1760-180*floor(mod(t*14,6)))*t)*lt(mod(t*14,1),0.45))',
    postFilter: `highpass=f=350,lowpass=f=6400,aecho=0.85:0.7:35:0.20,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.58:d=0.10,${DEFAULT_LIMITER}`,
  },
  SHIELD_UP: {
    kind: 'SHIELD_UP',
    category: 'scifi',
    durationSec: 0.76,
    hint: 'warm rising security force-field activation hum',
    expr:
      '0.24*(0.55*sin(2*PI*(196+294*t)*t)+0.35*sin(2*PI*(294+441*t)*t)+0.20*sin(2*PI*(588+220*t)*t))*sin(PI*t/0.76)',
    postFilter: `highpass=f=140,lowpass=f=5200,volume=-6dB,afade=t=out:st=0.66:d=0.10,${DEFAULT_LIMITER}`,
  },
  ALERT_KLAXON: {
    kind: 'ALERT_KLAXON',
    category: 'scifi',
    durationSec: 0.72,
    hint: 'soft broadcast-safe double security alert pulse',
    expr:
      '0.23*((between(t,0.02,0.28)+between(t,0.36,0.64))*(0.6*sin(2*PI*(420+90*sin(2*PI*10*t))*t)+0.4*sin(2*PI*630*t)))',
    postFilter: `highpass=f=240,lowpass=f=3200,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.62:d=0.10,${DEFAULT_LIMITER}`,
  },

  // === 6. AUDIENCE, TIME, SPOTLIGHT & MUSICAL ACCENTS (10) ===
  APPLAUSE_BURST: {
    kind: 'APPLAUSE_BURST',
    category: 'accent',
    durationSec: 1.05,
    hint: 'short warm studio applause burst for big wins',
    noise: {
      color: 'pink',
      amplitude: 0.36,
      af:
        'bandpass=f=1900:width_type=h:w=2600,' +
        "volume='sin(PI*t/1.05)*(0.65+0.35*abs(sin(2*PI*11*t))*abs(cos(2*PI*17*t)))':eval=frame," +
        'aecho=0.85:0.75:28|55:0.22|0.14,' +
        DEFAULT_LIMITER,
    },
  },
  DOORBELL_STUDIO: {
    kind: 'DOORBELL_STUDIO',
    category: 'accent',
    durationSec: 0.86,
    hint: 'friendly two-tone studio guest arrival ding-dong',
    expr:
      '0.24*(between(t,0.02,0.38)*sin(2*PI*659.25*t)*exp(-4.8*(t-0.02))+between(t,0.34,0.82)*sin(2*PI*523.25*t)*exp(-4.2*(t-0.34)))',
    postFilter: `highpass=f=260,lowpass=f=6000,aecho=0.85:0.75:35:0.16,volume=-6dB,afade=t=out:st=0.76:d=0.10,${DEFAULT_LIMITER}`,
  },
  PHONE_RING: {
    kind: 'PHONE_RING',
    category: 'accent',
    durationSec: 0.90,
    hint: 'crisp studio hotline double-ring for listener questions',
    expr:
      '0.22*((between(t,0.02,0.34)+between(t,0.44,0.78))*(0.55*sin(2*PI*440*t)+0.45*sin(2*PI*480*t))*(0.6+0.4*sin(2*PI*20*t)))',
    postFilter: `highpass=f=300,lowpass=f=3400,volume=-7dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.78:d=0.12,${DEFAULT_LIMITER}`,
  },
  CAMERA_SHUTTER: {
    kind: 'CAMERA_SHUTTER',
    category: 'accent',
    durationSec: 0.34,
    hint: 'crisp mechanical shutter click-snap for quotable moments',
    noise: {
      color: 'white',
      amplitude: 0.32,
      af:
        'bandpass=f=2800:width_type=h:w=3200,' +
        "volume='if(between(t,0.03,0.09),0.95*exp(-35*(t-0.03)),if(between(t,0.14,0.22),0.75*exp(-28*(t-0.14)),0))':eval=frame," +
        DEFAULT_LIMITER,
    },
  },
  CLOCK_TICK: {
    kind: 'CLOCK_TICK',
    category: 'accent',
    durationSec: 0.88,
    hint: 'tight 4-beat studio countdown tick-tock',
    expr:
      '0.26*(between(t,0.02,0.08)*sin(2*PI*1600*t)*exp(-50*(t-0.02))+between(t,0.24,0.30)*sin(2*PI*1200*t)*exp(-50*(t-0.24))+between(t,0.46,0.52)*sin(2*PI*1600*t)*exp(-50*(t-0.46))+between(t,0.68,0.74)*sin(2*PI*1200*t)*exp(-50*(t-0.68)))',
    postFilter: `highpass=f=400,lowpass=f=6000,volume=-6dB,afade=t=out:st=0.80:d=0.08,${DEFAULT_LIMITER}`,
  },
  GONG_SOFT: {
    kind: 'GONG_SOFT',
    category: 'accent',
    durationSec: 1.15,
    hint: 'warm resonant mini-gong swell for big engineering wisdom',
    expr:
      '0.24*(0.45*sin(2*PI*196*t)+0.35*sin(2*PI*293.66*t)+0.25*sin(2*PI*466.16*t)+0.18*sin(2*PI*739.99*t))*exp(-2.4*t)',
    postFilter: `highpass=f=110,lowpass=f=4800,aecho=0.85:0.75:55:0.25,volume=-6dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.98:d=0.17,${DEFAULT_LIMITER}`,
  },
  SPARKLE_RISE: {
    kind: 'SPARKLE_RISE',
    category: 'accent',
    durationSec: 0.78,
    hint: 'bright ascending sparkle arpeggio for cool features or URLs',
    expr:
      '0.21*(between(t,0.02,0.22)*sin(2*PI*1046.5*t)*exp(-9*(t-0.02))+between(t,0.14,0.36)*sin(2*PI*1318.51*t)*exp(-8*(t-0.14))+between(t,0.26,0.52)*sin(2*PI*1567.98*t)*exp(-7*(t-0.26))+between(t,0.38,0.74)*sin(2*PI*2093*t)*exp(-6*(t-0.38)))',
    postFilter: `highpass=f=550,lowpass=f=7800,aecho=0.85:0.75:32:0.18,volume=-7dB,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },
  BASS_DROP: {
    kind: 'BASS_DROP',
    category: 'accent',
    durationSec: 0.68,
    hint: 'tight punchy FM radio sub-bass drop accent',
    expr:
      '0.30*(0.75*sin(2*PI*(150*exp(-3.6*t)+46)*t)+0.25*sin(2*PI*(300*exp(-4.2*t)+92)*t))*exp(-3.0*t)',
    postFilter: `highpass=f=48,lowpass=f=1400,volume=-4dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.58:d=0.10,${DEFAULT_LIMITER}`,
  },
  SYNTH_STAB: {
    kind: 'SYNTH_STAB',
    category: 'accent',
    durationSec: 0.72,
    hint: 'retro synthwave FM chord stab',
    expr:
      '0.22*(0.40*sin(2*PI*220*t)+0.35*sin(2*PI*329.63*t)+0.30*sin(2*PI*440*t)+0.25*sin(2*PI*554.37*t)+0.15*sin(2*PI*659.25*t))*exp(-4.0*t)',
    postFilter: `highpass=f=140,lowpass=f=5400,aecho=0.85:0.75:38:0.20,volume=-6dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.60:d=0.12,${DEFAULT_LIMITER}`,
  },
  OUTRO_SWISH: {
    kind: 'OUTRO_SWISH',
    category: 'accent',
    durationSec: 0.70,
    hint: 'silky FM radio bumper lead-out swoop',
    expr:
      '0.22*(0.55*sin(2*PI*(330+550*t)*t)+0.35*sin(2*PI*(495+825*t)*t))*sin(PI*t/0.70)',
    postFilter: `highpass=f=220,lowpass=f=5800,aecho=0.85:0.7:35:0.18,volume=-6dB,afade=t=out:st=0.58:d=0.12,${DEFAULT_LIMITER}`,
  },
};

export const ALL_SFX_KINDS = Object.keys(SFX_CATALOG) as SfxKind[];
export const VALID_SFX_KINDS = new Set<SfxKind>(ALL_SFX_KINDS);
export const SFX_COUNT = ALL_SFX_KINDS.length;

// Curated pools for normal shows so segments get rich, topic-matched variety (no takeover static/dropout in normal talk!)
export const SFX_BY_MODE: Record<'talk' | 'news' | 'qa' | 'larry' | 'commercial' | 'takeover', SfxKind[]> = {
  talk: [
    'WHOOSH_IN', 'WHOOSH_OUT', 'RADIO_STINGER', 'STUDIO_BELL', 'MIC_SWITCH',
    'TAPE_REWIND', 'TAPE_STOP', 'DIAL_TUNE', 'RIMSHOT', 'RECORD_SCRATCH',
    'SAD_TROMBONE', 'AIRHORN_LIGHT', 'CASH_REGISTER', 'MIC_DROP', 'DRAMATIC_BOOM',
    'SUSPENSE_STING', 'POP_BLIP', 'SPRING_BOING', 'KEY_CLACK', 'COMPILE_OK',
    'BUILD_FAIL', 'MODEM_CHIRP', 'SERVER_HUM_UP', 'PING_ECHO', 'PACKET_ZIP',
    'HDD_SEEK', 'NOTIFICATION_PING', 'POWER_DOWN', 'AI_WAKE', 'LASER_ZAP',
    'SCANNER_SWEEP', 'HOLOGRAM_HUM', 'QUANTUM_CHIME', 'ROBOT_BLEEP', 'TELEPORT_WARP',
    'MATRIX_CASCADE', 'SHIELD_UP', 'APPLAUSE_BURST', 'CAMERA_SHUTTER', 'CLOCK_TICK',
    'GONG_SOFT', 'SPARKLE_RISE', 'BASS_DROP', 'SYNTH_STAB', 'OUTRO_SWISH',
  ],
  news: [
    'NEWS_ALERT', 'BREAKING_PULSE', 'WHOOSH_IN', 'WHOOSH_OUT', 'RADIO_STINGER',
    'STUDIO_BELL', 'MIC_SWITCH', 'DIAL_TUNE', 'RECORD_SCRATCH', 'DRAMATIC_BOOM',
    'SUSPENSE_STING', 'CASH_REGISTER', 'POP_BLIP', 'KEY_CLACK', 'PING_ECHO',
    'PACKET_ZIP', 'NOTIFICATION_PING', 'SCANNER_SWEEP', 'SHIELD_UP', 'ALERT_KLAXON',
    'CAMERA_SHUTTER', 'CLOCK_TICK', 'GONG_SOFT', 'SPARKLE_RISE', 'SYNTH_STAB', 'OUTRO_SWISH',
  ],
  qa: [
    'PHONE_RING', 'DOORBELL_STUDIO', 'NOTIFICATION_PING', 'POP_BLIP', 'STUDIO_BELL',
    'MIC_SWITCH', 'RIMSHOT', 'MIC_DROP', 'SPARKLE_RISE', 'AI_WAKE',
    'ROBOT_BLEEP', 'COMPILE_OK', 'APPLAUSE_BURST', 'WHOOSH_IN', 'OUTRO_SWISH',
  ],
  larry: [
    'DOORBELL_STUDIO', 'AI_WAKE', 'ROBOT_BLEEP', 'KEY_CLACK', 'COMPILE_OK',
    'MIC_DROP', 'RIMSHOT', 'RECORD_SCRATCH', 'QUANTUM_CHIME', 'MATRIX_CASCADE',
    'HOLOGRAM_HUM', 'PING_ECHO', 'BASS_DROP', 'SYNTH_STAB', 'SPARKLE_RISE',
    'DRAMATIC_BOOM', 'SPRING_BOING', 'OUTRO_SWISH',
  ],
  commercial: [
    'RADIO_STINGER', 'WHOOSH_IN', 'AI_WAKE', 'SHIELD_UP', 'SPARKLE_RISE', 'SYNTH_STAB', 'OUTRO_SWISH',
  ],
  takeover: [
    'STATIC_BURST', 'GLITCH', 'CYBER_CONNECT', 'COMPUTER_LOCK', 'TERMINAL_DENY',
    'SYSTEM_CHIME', 'DROPOUT', 'SIGNAL_RESTORE', 'ALERT_KLAXON', 'TAPE_STOP',
    'RECORD_SCRATCH', 'DRAMATIC_BOOM', 'SUSPENSE_STING', 'LASER_ZAP', 'MATRIX_CASCADE',
    'POWER_DOWN', 'SCANNER_SWEEP', 'TELEPORT_WARP',
  ],
};

// Rolling anti-repeat cursor so consecutive shows pull fresh SFX across the entire 58-SFX catalog!
let sfxDeckCursor = Math.floor(Math.random() * 50);

export function pickPromptSfxMenu(mode: keyof typeof SFX_BY_MODE, count = 14): SfxKind[] {
  const pool = SFX_BY_MODE[mode];
  const out: SfxKind[] = [];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    out.push(pool[(sfxDeckCursor + i) % pool.length]!);
  }
  sfxDeckCursor = (sfxDeckCursor + Math.max(4, Math.floor(count / 2))) % 10000;
  return out;
}

export function formatPromptSfxPalette(mode: keyof typeof SFX_BY_MODE, count = 14): string {
  const menu = pickPromptSfxMenu(mode, count);
  return menu.map((k) => `[SFX:${k}] (${SFX_CATALOG[k].hint})`).join(', ');
}

export function pickFallbackSfx(mode: keyof typeof SFX_BY_MODE, used: Set<SfxKind>, slot: 'open' | 'mid' | 'close'): SfxKind {
  const preferred: Record<'open' | 'mid' | 'close', SfxKind[]> = {
    open:
      mode === 'news'
        ? ['NEWS_ALERT', 'BREAKING_PULSE', 'WHOOSH_IN', 'RADIO_STINGER']
        : mode === 'qa'
          ? ['PHONE_RING', 'DOORBELL_STUDIO', 'NOTIFICATION_PING']
          : mode === 'larry'
            ? ['DOORBELL_STUDIO', 'AI_WAKE', 'SYNTH_STAB']
            : ['WHOOSH_IN', 'RADIO_STINGER', 'SYNTH_STAB', 'DIAL_TUNE', 'AI_WAKE'],
    mid: SFX_BY_MODE[mode],
    close: ['OUTRO_SWISH', 'WHOOSH_OUT', 'SPARKLE_RISE', 'RADIO_STINGER', 'SYNTH_STAB'],
  };
  const candidates = preferred[slot];
  const start = (sfxDeckCursor++) % candidates.length;
  for (let i = 0; i < candidates.length; i++) {
    const k = candidates[(start + i) % candidates.length]!;
    if (!used.has(k)) {
      used.add(k);
      return k;
    }
  }
  const k = candidates[start]!;
  used.add(k);
  return k;
}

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

function getCacheDir(): string {
  const stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
  return join(stateDir, 'sfx-cache', 'v1');
}

async function renderSfxRaw(kind: SfxKind, outWav: string): Promise<number> {
  const spec = SFX_CATALOG[kind];
  if (!spec) throw new Error(`Unknown SFX kind: ${kind}`);

  if (spec.noise) {
    await runFfmpeg([
      '-f', 'lavfi', '-i', `anoisesrc=color=${spec.noise.color}:sample_rate=24000:amplitude=${spec.noise.amplitude}:duration=${spec.durationSec.toFixed(2)}`,
      '-af', spec.noise.af,
      '-ar', '24000', '-ac', '1', outWav,
    ]);
    return spec.durationSec;
  }

  await runFfmpeg([
    '-f', 'lavfi', '-i', `aevalsrc='${spec.expr}':s=24000:d=${spec.durationSec.toFixed(2)}`,
    '-af', spec.postFilter || `highpass=f=120,lowpass=f=7500,${DEFAULT_LIMITER}`,
    '-ar', '24000', '-ac', '1', outWav,
  ]);
  return spec.durationSec;
}

// Render (or copy from disk cache) a 24 kHz mono WAV SFX clip peak-limited to <= -9 dBFS.
export async function renderSfxWav(kind: SfxKind, outWav: string): Promise<number> {
  const spec = SFX_CATALOG[kind];
  if (!spec) throw new Error(`Unknown SFX kind: ${kind}`);

  try {
    const cacheDir = getCacheDir();
    await mkdir(cacheDir, { recursive: true });
    const cached = join(cacheDir, `${kind}.wav`);
    const st = await stat(cached).catch(() => null);
    if (!st || st.size < 500) {
      const tmp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp.wav`;
      await renderSfxRaw(kind, tmp);
      await rename(tmp, cached).catch(async () => {
        await copyFile(tmp, cached);
        await rm(tmp, { force: true }).catch(() => {});
      });
    }
    if (outWav !== cached) {
      await copyFile(cached, outWav);
    }
    return spec.durationSec;
  } catch {
    return await renderSfxRaw(kind, outWav);
  }
}

// Pre-warm all 58 SFX clips into disk cache once on startup (takes ~2s total, zero runtime cost after).
export async function prewarmSfxCache(): Promise<number> {
  const cacheDir = getCacheDir();
  await mkdir(cacheDir, { recursive: true });
  let rendered = 0;
  for (const kind of ALL_SFX_KINDS) {
    const cached = join(cacheDir, `${kind}.wav`);
    const st = await stat(cached).catch(() => null);
    if (!st || st.size < 500) {
      await renderSfxWav(kind, cached);
      rendered += 1;
    }
  }
  return rendered;
}

// Apply an optional broadcast voice effect to a rendered TTS turn WAV in place.
export async function applyVoiceEffect(
  inWav: string,
  effect: VoiceEffect,
  outWav: string,
): Promise<string> {
  if (effect === 'clean') return inWav;

  let af = '';
  if (effect === 'pirate') {
    af =
      'highpass=f=320,lowpass=f=2950,' +
      'acrusher=level_in=1:level_out=0.95:bits=10:mode=log:aa=1,' +
      'aphaser=in_gain=0.85:out_gain=0.92:delay=2.0:decay=0.30:speed=1.6,' +
      'acompressor=threshold=-20dB:ratio=3:attack=10:release=140,' +
      'alimiter=limit=0.78:attack=2:release=40';
  } else if (effect === 'system') {
    af =
      'highpass=f=380,lowpass=f=3500,' +
      'aecho=0.85:0.8:20:0.16,flanger=delay=1.8:depth=1.2:speed=0.7,' +
      'alimiter=limit=0.78:attack=2:release=40';
  } else if (effect === 'glitch') {
    af =
      'highpass=f=220,lowpass=f=4800,' +
      'tremolo=f=14:d=0.35,' +
      'alimiter=limit=0.80:attack=2:release=40';
  }

  await runFfmpeg(['-i', inWav, '-af', af, '-ar', '24000', '-ac', '1', outWav]);
  return outWav;
}
