// Broadcast-grade procedural SFX library for NIX/FM (100 studio & cyberpunk sound effects).
// Pure FFmpeg lavfi synthesis (zero external assets, zero licensing issues).
// Every SFX is disk-cached in ${NIXFM_STATE_DIR}/sfx-cache/v1/ (rendered once, reused in <1ms),
// smoothly faded, band-shaped, and peak-limited (<= -9 dBFS) so SFX spice up every segment
// cleanly underneath -16 LUFS studio voices without ever clipping or blasting listeners.

import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export type SfxCategory = 'takeover' | 'studio' | 'comedy' | 'tech' | 'scifi' | 'accent' | 'cyber' | 'retro' | 'foley';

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
  | 'OUTRO_SWISH'
  // 16 NEW cyberpunk & neural mesh SFX
  | 'CYBER_BREACH'
  | 'NEON_SWEEP'
  | 'NEURAL_SYNC'
  | 'MAINFRAME_BOOT'
  | 'FIREWALL_BLOCK'
  | 'ENCRYPTION_SCRAMBLE'
  | 'DECRYPT_UNLOCK'
  | 'UPLINK_BEAM'
  | 'DOWNLINK_BURST'
  | 'BIOMETRIC_OK'
  | 'BIOMETRIC_FAIL'
  | 'CYBER_SIREN'
  | 'DATA_STREAM'
  | 'ZERO_DAY_DROP'
  | 'KERNEL_PANIC'
  | 'OVERCLOCK_SURGE'
  // 12 NEW retro cyberdeck, synthwave & arcade SFX
  | 'SYNTH_ARP_UP'
  | 'SYNTH_ARP_DOWN'
  | 'CYBER_BASS_GROWL'
  | 'ARCADE_POWERUP'
  | 'ARCADE_COIN'
  | 'ARCADE_FAIL'
  | 'DIALUP_SCREECH'
  | 'CRT_DEGAUSS'
  | 'FLOPPY_GRIND'
  | 'DOT_MATRIX'
  | 'CHOPPER_PULSE'
  | 'VINYL_CRACKLE_POP'
  // 8 NEW sci-fi weapons, space & mechanical foley SFX
  | 'PLASMA_BOLT'
  | 'PHASER_SWEEP'
  | 'HYPERDRIVE_JUMP'
  | 'AIRLOCK_HISS'
  | 'SONAR_DEEP'
  | 'MECH_SERVO'
  | 'SWITCH_BANK'
  | 'ELECTRIC_ARC'
  // 6 NEW broadcast percussion, cyber-crystal & drama variety SFX
  | 'FM_ZAP_STINGER'
  | 'SUB_IMPACT_REVERB'
  | 'WOODBLOCK_POP'
  | 'COWBELL_HIT'
  | 'GLASS_CHIME'
  | 'WARP_DROP'
  // 12 NEW warm acoustic, musical, newsroom & organic foley studio SFX (distinct non-synth textures!)
  | 'RHODES_CHORD_WARM'
  | 'MARIMBA_DOUBLE_TAP'
  | 'ACOUSTIC_PLUCK_BRIGHT'
  | 'BRASS_RADIO_STAB'
  | 'NEWSROOM_TELETYPE'
  | 'TYPEWRITER_CARRIAGE'
  | 'WOOD_DESK_KNOCK'
  | 'WARM_BELL_CHIME'
  | 'CAMERA_CLICK_DOUBLE'
  | 'VINYL_STOP_CRISP'
  | 'JAZZ_BRUSH_SWISH'
  | 'SUB_THUMP_CLEAN'
  // 5 NEW Flagship broadcast SFX (booth transitions, live telemetry, host beef ring bell, Friday fanfare, story-arc twist)
  | 'BOOTH_DOOR_SWOOSH'
  | 'TELEMETRY_STATS_CASCADE'
  | 'FIGHT_BELL_CLANG'
  | 'FRIDAY_BRASS_FANFARE'
  | 'PLOT_TWIST_RISER'
  // 12 NEW Privacy & Data-Broker Takedown SFX (for remove-your-data & security specials!)
  | 'DATA_SHREDDER_WHIR'
  | 'BROKER_DOSSIER_PURGE'
  | 'SHIELD_LOCK_ENGAGE'
  | 'TRACKER_ZAP_KILL'
  | 'LEGAL_STAMP_THUD'
  | 'INBOX_SENT_SWOOSH'
  | 'STEALTH_CLOAK_HUM'
  | 'DATABASE_NUKE_DROP'
  | 'SCANNER_LOCK_DETECT'
  | 'PHONE_LINE_CONNECT'
  | 'PRIVACY_BELL_CLEAR'
  | 'OPEN_SOURCE_FANFARE';

export type SfxAcousticFamily =
  | 'keys_music'
  | 'percussion'
  | 'foley_mech'
  | 'chime_bell'
  | 'vinyl_tape'
  | 'whoosh_brush'
  | 'bass_impact'
  | 'cyber_synth';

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

const DEFAULT_LIMITER = 'alimiter=limit=0.33:attack=2:release=40:level=0';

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

  // === 7. CYBERPUNK & NEURAL MESH (16 NEW) ===
  CYBER_BREACH: {
    kind: 'CYBER_BREACH',
    category: 'cyber',
    durationSec: 0.86,
    hint: 'deep cyber sub-bass drop with jagged FM digital tear',
    expr:
      '0.26*(0.55*sin(2*PI*(110*exp(-2.8*t)+42)*t)*exp(-2.2*t)+0.45*sin(2*PI*(680+920*sin(2*PI*42*t))*t)*lt(mod(t*22,1),0.55)*exp(-2.6*t))',
    postFilter: `acrusher=level_in=1:level_out=0.88:bits=7:mode=log:aa=1,highpass=f=50,lowpass=f=6000,aecho=0.85:0.75:40:0.20,volume=-6dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.74:d=0.12,${DEFAULT_LIMITER}`,
  },
  NEON_SWEEP: {
    kind: 'NEON_SWEEP',
    category: 'cyber',
    durationSec: 0.88,
    hint: 'lush detuned neon synthwave filter sweep',
    expr:
      '0.22*(0.40*sin(2*PI*(220+260*t)*t)+0.35*sin(2*PI*(223+264*t)*t)+0.25*sin(2*PI*(440+520*t)*t))*sin(PI*t/0.88)',
    postFilter: `highpass=f=150,lowpass=f=6200,flanger=delay=3:depth=2.4:speed=1.6,aecho=0.85:0.75:45:0.22,volume=-6dB,afade=t=out:st=0.76:d=0.12,${DEFAULT_LIMITER}`,
  },
  NEURAL_SYNC: {
    kind: 'NEURAL_SYNC',
    category: 'cyber',
    durationSec: 0.90,
    hint: 'crystalline dual-harmonic neural lock chord',
    expr:
      '0.22*(0.35*sin(2*PI*392*t)+0.30*sin(2*PI*587.33*t)+0.25*sin(2*PI*783.99*t)+0.20*sin(2*PI*(1174.66+12*sin(2*PI*7*t))*t))*sin(PI*t/0.90)',
    postFilter: `highpass=f=240,lowpass=f=7200,aecho=0.85:0.75:50:0.24,volume=-6dB,afade=t=out:st=0.78:d=0.12,${DEFAULT_LIMITER}`,
  },
  MAINFRAME_BOOT: {
    kind: 'MAINFRAME_BOOT',
    category: 'cyber',
    durationSec: 0.98,
    hint: 'heavy retro-future mainframe charge into synth power chord',
    expr:
      '0.24*(lt(t,0.48)*sin(2*PI*(95+440*t*t)*t)*(t/0.48)+between(t,0.46,0.94)*(0.45*sin(2*PI*146.83*t)+0.35*sin(2*PI*220*t)+0.25*sin(2*PI*293.66*t)+0.20*sin(2*PI*440*t))*exp(-3.5*(t-0.46)))',
    postFilter: `highpass=f=75,lowpass=f=5600,aecho=0.85:0.75:45:0.20,volume=-5dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.86:d=0.12,${DEFAULT_LIMITER}`,
  },
  FIREWALL_BLOCK: {
    kind: 'FIREWALL_BLOCK',
    category: 'cyber',
    durationSec: 0.64,
    hint: 'heavy metallic resonant cyber-firewall shield slam',
    expr:
      '0.27*(0.55*sin(2*PI*(160*exp(-5*t)+65)*t)+0.35*sin(2*PI*512*t)*exp(-10*t)+0.25*sin(2*PI*845*t)*exp(-13*t))*exp(-3.4*t)',
    postFilter: `highpass=f=60,lowpass=f=4500,aecho=0.85:0.75:32:0.22,volume=-5dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.54:d=0.10,${DEFAULT_LIMITER}`,
  },
  ENCRYPTION_SCRAMBLE: {
    kind: 'ENCRYPTION_SCRAMBLE',
    category: 'cyber',
    durationSec: 0.66,
    hint: 'fast cryptographic cipher frequency flutter',
    expr:
      '0.23*(sin(2*PI*(820+410*floor(mod(t*43,7)))*t)*lt(mod(t*36,1),0.58)+0.35*sin(2*PI*(1640-220*floor(mod(t*29,5)))*t))',
    postFilter: `highpass=f=320,lowpass=f=6400,volume=-8dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.56:d=0.10,${DEFAULT_LIMITER}`,
  },
  DECRYPT_UNLOCK: {
    kind: 'DECRYPT_UNLOCK',
    category: 'cyber',
    durationSec: 0.84,
    hint: 'rapid cyber vault cascade resolving to bright unlocked fifth',
    expr:
      '0.23*(lt(t,0.38)*sin(2*PI*(660+180*floor(mod(t*24,5)))*t)*lt(mod(t*24,1),0.5)+between(t,0.40,0.80)*(0.55*sin(2*PI*880*t)+0.45*sin(2*PI*1318.51*t))*exp(-5.5*(t-0.40)))',
    postFilter: `highpass=f=300,lowpass=f=7000,aecho=0.85:0.75:35:0.18,volume=-6dB,afade=t=out:st=0.74:d=0.10,${DEFAULT_LIMITER}`,
  },
  UPLINK_BEAM: {
    kind: 'UPLINK_BEAM',
    category: 'cyber',
    durationSec: 0.82,
    hint: 'sweeping orbital satellite uplink harmonic beam',
    expr:
      '0.22*(0.55*sin(2*PI*(420+1180*t*t)*t)+0.45*sin(2*PI*(840+620*t+80*sin(2*PI*14*t))*t))*sin(PI*t/0.82)',
    postFilter: `highpass=f=240,lowpass=f=6800,aphaser=in_gain=0.85:out_gain=0.9:delay=2.5:decay=0.35:speed=1.5,volume=-7dB,afade=t=out:st=0.70:d=0.12,${DEFAULT_LIMITER}`,
  },
  DOWNLINK_BURST: {
    kind: 'DOWNLINK_BURST',
    category: 'cyber',
    durationSec: 0.56,
    hint: 'rapid high-speed orbital telemetry packet burst',
    expr:
      '0.23*(sin(2*PI*(2400-1400*t+320*sin(2*PI*55*t))*t)*lt(mod(t*32,1),0.62))',
    postFilter: `bandpass=f=1900:width_type=h:w=2600,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.46:d=0.10,${DEFAULT_LIMITER}`,
  },
  BIOMETRIC_OK: {
    kind: 'BIOMETRIC_OK',
    category: 'cyber',
    durationSec: 0.70,
    hint: 'smooth sci-fi biometric retina scan approval chime',
    expr:
      '0.23*(between(t,0.02,0.28)*sin(2*PI*(620+240*t)*t)*sin(PI*(t-0.02)/0.26)+between(t,0.32,0.66)*(0.6*sin(2*PI*1046.5*t)+0.4*sin(2*PI*1567.98*t))*exp(-6.5*(t-0.32)))',
    postFilter: `highpass=f=320,lowpass=f=7200,aecho=0.85:0.75:30:0.16,volume=-6dB,afade=t=out:st=0.60:d=0.10,${DEFAULT_LIMITER}`,
  },
  BIOMETRIC_FAIL: {
    kind: 'BIOMETRIC_FAIL',
    category: 'cyber',
    durationSec: 0.62,
    hint: 'metallic cyber-vault access-rejected buzz',
    expr:
      '0.24*((between(t,0.02,0.16)+between(t,0.20,0.34)+between(t,0.38,0.56))*(0.55*sin(2*PI*195*t)+0.45*sin(2*PI*277*t)+0.25*sin(2*PI*415*t)))',
    postFilter: `acrusher=level_in=1:level_out=0.88:bits=8:mode=log:aa=1,highpass=f=130,lowpass=f=2600,volume=-8dB,afade=t=out:st=0.52:d=0.10,${DEFAULT_LIMITER}`,
  },
  CYBER_SIREN: {
    kind: 'CYBER_SIREN',
    category: 'cyber',
    durationSec: 0.94,
    hint: 'atmospheric neon cyberpunk distant synth wail',
    expr:
      '0.22*(0.6*sin(2*PI*(520+240*sin(2*PI*1.3*t))*t)+0.4*sin(2*PI*(780+360*sin(2*PI*1.3*t))*t))*sin(PI*t/0.94)',
    postFilter: `bandpass=f=1100:width_type=h:w=1800,aecho=0.85:0.75:65:0.28,volume=-7dB,afade=t=out:st=0.80:d=0.14,${DEFAULT_LIMITER}`,
  },
  DATA_STREAM: {
    kind: 'DATA_STREAM',
    category: 'cyber',
    durationSec: 0.68,
    hint: 'sparkling rapid granular cyber-bus data flow',
    expr:
      '0.22*(sin(2*PI*(900+340*floor(mod(t*31,6)))*t)*lt(mod(t*31,1),0.38)+0.5*sin(2*PI*(1500+260*floor(mod(t*23,5)))*t)*lt(mod(t*23,1),0.32))',
    postFilter: `highpass=f=450,lowpass=f=7400,aecho=0.85:0.75:26:0.18,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.58:d=0.10,${DEFAULT_LIMITER}`,
  },
  ZERO_DAY_DROP: {
    kind: 'ZERO_DAY_DROP',
    category: 'cyber',
    durationSec: 0.92,
    hint: 'dramatic dark-synth zero-day bass hit with glitch sparkle',
    expr:
      '0.27*(0.65*sin(2*PI*(120*exp(-3.0*t)+44)*t)*exp(-2.4*t)+0.35*sin(2*PI*(1320+440*floor(mod(t*28,4)))*t)*between(t,0.18,0.68)*lt(mod(t*28,1),0.45)*exp(-4*(t-0.18)))',
    postFilter: `highpass=f=48,lowpass=f=6000,aecho=0.85:0.75:50:0.22,volume=-5dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.80:d=0.12,${DEFAULT_LIMITER}`,
  },
  KERNEL_PANIC: {
    kind: 'KERNEL_PANIC',
    category: 'cyber',
    durationSec: 0.68,
    hint: 'chaotic stepped frequency crash and system stutter',
    expr:
      '0.24*(sin(2*PI*(1600-1250*floor(t*14)/14)*t)*lt(mod(t*26,1),0.72)+0.35*sin(2*PI*310*t)*gt(sin(2*PI*47*t),0))',
    postFilter: `acrusher=level_in=1:level_out=0.85:bits=6:mode=log:aa=1,highpass=f=160,lowpass=f=5400,volume=-9dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.58:d=0.10,${DEFAULT_LIMITER}`,
  },
  OVERCLOCK_SURGE: {
    kind: 'OVERCLOCK_SURGE',
    category: 'cyber',
    durationSec: 0.78,
    hint: 'rising high-voltage turbo whine into crisp electric pop',
    expr:
      '0.23*(lt(t,0.58)*(0.6*sin(2*PI*(240+1550*t*t)*t)+0.4*sin(2*PI*(480+2200*t*t)*t))*(0.3+0.7*t/0.58)+between(t,0.58,0.74)*sin(2*PI*1980*t)*exp(-18*(t-0.58)))',
    postFilter: `highpass=f=180,lowpass=f=6800,volume=-7dB,afade=t=in:st=0:d=0.03,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },

  // === 8. RETRO CYBERDECK, SYNTHWAVE & ARCADE (12 NEW) ===
  SYNTH_ARP_UP: {
    kind: 'SYNTH_ARP_UP',
    category: 'retro',
    durationSec: 0.74,
    hint: '80s cyberpunk rising 4-note synthwave arpeggio',
    expr:
      '0.23*(between(t,0.02,0.18)*sin(2*PI*329.63*t)*exp(-7*(t-0.02))+between(t,0.17,0.33)*sin(2*PI*440*t)*exp(-7*(t-0.17))+between(t,0.32,0.48)*sin(2*PI*554.37*t)*exp(-7*(t-0.32))+between(t,0.47,0.72)*sin(2*PI*659.25*t)*exp(-5*(t-0.47)))',
    postFilter: `highpass=f=180,lowpass=f=5800,aecho=0.85:0.75:38:0.22,volume=-6dB,afade=t=out:st=0.64:d=0.10,${DEFAULT_LIMITER}`,
  },
  SYNTH_ARP_DOWN: {
    kind: 'SYNTH_ARP_DOWN',
    category: 'retro',
    durationSec: 0.74,
    hint: 'dark synthwave descending 4-note arpeggio',
    expr:
      '0.23*(between(t,0.02,0.18)*sin(2*PI*659.25*t)*exp(-7*(t-0.02))+between(t,0.17,0.33)*sin(2*PI*523.25*t)*exp(-7*(t-0.17))+between(t,0.32,0.48)*sin(2*PI*392*t)*exp(-7*(t-0.32))+between(t,0.47,0.72)*sin(2*PI*261.63*t)*exp(-5*(t-0.47)))',
    postFilter: `highpass=f=140,lowpass=f=5200,aecho=0.85:0.75:42:0.22,volume=-6dB,afade=t=out:st=0.64:d=0.10,${DEFAULT_LIMITER}`,
  },
  CYBER_BASS_GROWL: {
    kind: 'CYBER_BASS_GROWL',
    category: 'retro',
    durationSec: 0.80,
    hint: 'dirty detuned Reese-style cyberpunk bass growl',
    expr:
      '0.26*(0.50*sin(2*PI*73.42*t)+0.45*sin(2*PI*75.1*t)+0.35*sin(2*PI*146.83*t)+0.25*sin(2*PI*220.25*t))*sin(PI*t/0.80)',
    postFilter: `acrusher=level_in=1:level_out=0.9:bits=8:mode=log:aa=1,highpass=f=55,lowpass=f=1800,volume=-5dB,afade=t=out:st=0.68:d=0.12,${DEFAULT_LIMITER}`,
  },
  ARCADE_POWERUP: {
    kind: 'ARCADE_POWERUP',
    category: 'retro',
    durationSec: 0.68,
    hint: 'crisp retro 8-bit escalating power-up sweep',
    expr:
      '0.22*(sin(2*PI*(440+140*floor(t*15))*t)*lt(mod(t*15,1),0.78))',
    postFilter: `acrusher=level_in=1:level_out=0.88:bits=7:mode=log:aa=1,highpass=f=260,lowpass=f=6000,volume=-8dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.58:d=0.10,${DEFAULT_LIMITER}`,
  },
  ARCADE_COIN: {
    kind: 'ARCADE_COIN',
    category: 'retro',
    durationSec: 0.52,
    hint: 'classic bright dual-tone retro coin chime',
    expr:
      '0.23*(between(t,0.02,0.11)*sin(2*PI*987.77*t)+between(t,0.11,0.48)*sin(2*PI*1318.51*t)*exp(-6.5*(t-0.11)))',
    postFilter: `highpass=f=420,lowpass=f=6800,volume=-7dB,afade=t=out:st=0.42:d=0.10,${DEFAULT_LIMITER}`,
  },
  ARCADE_FAIL: {
    kind: 'ARCADE_FAIL',
    category: 'retro',
    durationSec: 0.78,
    hint: 'playful 8-bit descending game-over blips',
    expr:
      '0.23*(between(t,0.02,0.18)*sin(2*PI*392*t)+between(t,0.20,0.36)*sin(2*PI*349.23*t)+between(t,0.38,0.54)*sin(2*PI*311.13*t)+between(t,0.56,0.74)*sin(2*PI*(261.63-40*(t-0.56))*t))',
    postFilter: `acrusher=level_in=1:level_out=0.88:bits=7:mode=log:aa=1,highpass=f=160,lowpass=f=3600,volume=-8dB,afade=t=out:st=0.68:d=0.10,${DEFAULT_LIMITER}`,
  },
  DIALUP_SCREECH: {
    kind: 'DIALUP_SCREECH',
    category: 'retro',
    durationSec: 0.82,
    hint: 'short nostalgic 56k carrier handshake squawk',
    expr:
      '0.21*(between(t,0.02,0.22)*sin(2*PI*2100*t)*(0.5+0.5*sin(2*PI*15*t))+between(t,0.24,0.52)*sin(2*PI*(1400+750*sin(2*PI*38*t))*t)+between(t,0.54,0.78)*sin(2*PI*(1800+500*floor(mod(t*45,3)))*t))',
    postFilter: `bandpass=f=1800:width_type=h:w=2200,volume=-9dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.72:d=0.10,${DEFAULT_LIMITER}`,
  },
  CRT_DEGAUSS: {
    kind: 'CRT_DEGAUSS',
    category: 'retro',
    durationSec: 0.88,
    hint: 'authentic vintage CRT monitor degauss thump and hum fade',
    expr:
      '0.28*(between(t,0.02,0.10)*sin(2*PI*180*t)*exp(-22*(t-0.02))+(0.6*sin(2*PI*60*t)+0.35*sin(2*PI*120*t)+0.25*sin(2*PI*180*t)+0.15*sin(2*PI*300*t))*exp(-4.2*t))',
    postFilter: `highpass=f=50,lowpass=f=2200,volume=-5dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.74:d=0.14,${DEFAULT_LIMITER}`,
  },
  FLOPPY_GRIND: {
    kind: 'FLOPPY_GRIND',
    category: 'retro',
    durationSec: 0.60,
    hint: 'retro 3.5-inch floppy stepper motor buzz-click',
    expr:
      '0.24*(sin(2*PI*(140+65*floor(mod(t*18,3)))*t)*lt(mod(t*28,1),0.45)+0.35*sin(2*PI*820*t)*lt(mod(t*28,1),0.14))',
    postFilter: `bandpass=f=750:width_type=h:w=1500,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.52:d=0.08,${DEFAULT_LIMITER}`,
  },
  DOT_MATRIX: {
    kind: 'DOT_MATRIX',
    category: 'retro',
    durationSec: 0.62,
    hint: 'rapid retro dot-matrix line printer zip burst',
    expr:
      '0.22*(between(t,0.02,0.26)+between(t,0.34,0.58))*sin(2*PI*(1450+350*sin(2*PI*110*t))*t)*lt(mod(t*64,1),0.55)',
    postFilter: `bandpass=f=2100:width_type=h:w=2600,volume=-9dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.54:d=0.08,${DEFAULT_LIMITER}`,
  },
  CHOPPER_PULSE: {
    kind: 'CHOPPER_PULSE',
    category: 'retro',
    durationSec: 0.74,
    hint: 'rhythmic gated cyberpunk tremolo synth pulse',
    expr:
      '0.24*(0.55*sin(2*PI*220*t)+0.35*sin(2*PI*329.63*t)+0.25*sin(2*PI*440*t))*(0.5+0.5*gt(sin(2*PI*12*t),0))*sin(PI*t/0.74)',
    postFilter: `highpass=f=140,lowpass=f=4800,aecho=0.85:0.75:40:0.20,volume=-6dB,afade=t=out:st=0.62:d=0.12,${DEFAULT_LIMITER}`,
  },
  VINYL_CRACKLE_POP: {
    kind: 'VINYL_CRACKLE_POP',
    category: 'retro',
    durationSec: 0.56,
    hint: 'warm lo-fi vinyl needle drop pop and crackle',
    noise: {
      color: 'pink',
      amplitude: 0.30,
      af:
        'bandpass=f=2600:width_type=h:w=3400,' +
        "volume='if(between(t,0.05,0.08),1.2,if(between(t,0.26,0.28),0.95,0.22*sin(PI*t/0.56)))':eval=frame," +
        DEFAULT_LIMITER,
    },
  },

  // === 9. SCI-FI WEAPONS, SPACE & MECHANICAL FOLEY (8 NEW) ===
  PLASMA_BOLT: {
    kind: 'PLASMA_BOLT',
    category: 'foley',
    durationSec: 0.58,
    hint: 'heavy sci-fi plasma cannon discharge with low-end punch',
    expr:
      '0.27*(0.55*sin(2*PI*(1450*exp(-7.5*t)+120)*t)+0.45*sin(2*PI*(240*exp(-4.5*t)+55)*t))*exp(-3.8*t)',
    postFilter: `highpass=f=55,lowpass=f=5200,aecho=0.85:0.7:28:0.18,volume=-6dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.48:d=0.10,${DEFAULT_LIMITER}`,
  },
  PHASER_SWEEP: {
    kind: 'PHASER_SWEEP',
    category: 'foley',
    durationSec: 0.72,
    hint: 'classic sweeping sci-fi phase beam',
    expr:
      '0.22*(0.6*sin(2*PI*(780+540*sin(2*PI*6*t))*t)+0.4*sin(2*PI*(1560-480*t)*t))*sin(PI*t/0.72)',
    postFilter: `highpass=f=280,lowpass=f=6000,aphaser=in_gain=0.85:out_gain=0.9:delay=2.2:decay=0.35:speed=1.7,volume=-7dB,afade=t=out:st=0.60:d=0.12,${DEFAULT_LIMITER}`,
  },
  HYPERDRIVE_JUMP: {
    kind: 'HYPERDRIVE_JUMP',
    category: 'foley',
    durationSec: 0.94,
    hint: 'massive rising warp-engine tear into clean snap',
    expr:
      '0.24*(lt(t,0.72)*(0.5*sin(2*PI*(140+1400*t*t)*t)+0.35*sin(2*PI*(280+2100*t*t)*t)+0.25*sin(2*PI*(420+900*t)*t))*(t/0.72)+between(t,0.72,0.90)*sin(2*PI*110*t)*exp(-14*(t-0.72)))',
    postFilter: `highpass=f=65,lowpass=f=6400,flanger=delay=2.5:depth=2.0:speed=1.8,volume=-6dB,afade=t=in:st=0:d=0.04,afade=t=out:st=0.82:d=0.12,${DEFAULT_LIMITER}`,
  },
  AIRLOCK_HISS: {
    kind: 'AIRLOCK_HISS',
    category: 'foley',
    durationSec: 0.76,
    hint: 'pressurized sci-fi airlock pneumatic hiss',
    noise: {
      color: 'white',
      amplitude: 0.34,
      af:
        'bandpass=f=3200:width_type=h:w=3600,' +
        "volume='if(lt(t,0.06),t/0.06,exp(-3.6*(t-0.06)))':eval=frame," +
        'afade=t=out:st=0.62:d=0.14,' +
        DEFAULT_LIMITER,
    },
  },
  SONAR_DEEP: {
    kind: 'SONAR_DEEP',
    category: 'foley',
    durationSec: 1.05,
    hint: 'deep resonant cyber-abyss sonar ping',
    expr:
      '0.24*(0.75*sin(2*PI*659.25*t)+0.25*sin(2*PI*1318.51*t))*exp(-6.5*t)',
    postFilter: `highpass=f=300,lowpass=f=4500,aecho=0.85:0.75:180|360:0.42|0.20,volume=-6dB,afade=t=out:st=0.90:d=0.15,${DEFAULT_LIMITER}`,
  },
  MECH_SERVO: {
    kind: 'MECH_SERVO',
    category: 'foley',
    durationSec: 0.64,
    hint: 'industrial robotic hydraulic actuator whir and lock',
    expr:
      '0.24*(lt(t,0.44)*sin(2*PI*(180+420*sin(PI*t/0.44))*t)*(0.6+0.4*sin(2*PI*34*t))+between(t,0.46,0.58)*sin(2*PI*920*t)*exp(-24*(t-0.46)))',
    postFilter: `bandpass=f=900:width_type=h:w=1600,volume=-7dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.56:d=0.08,${DEFAULT_LIMITER}`,
  },
  SWITCH_BANK: {
    kind: 'SWITCH_BANK',
    category: 'foley',
    durationSec: 0.56,
    hint: 'rapid triple heavy breaker-panel toggle clacks',
    expr:
      '0.28*(between(t,0.03,0.08)*sin(2*PI*1350*t)*exp(-55*(t-0.03))+between(t,0.18,0.23)*sin(2*PI*1520*t)*exp(-55*(t-0.18))+between(t,0.34,0.42)*sin(2*PI*880*t)*exp(-38*(t-0.34)))',
    postFilter: `highpass=f=240,lowpass=f=5600,volume=-6dB,afade=t=out:st=0.46:d=0.10,${DEFAULT_LIMITER}`,
  },
  ELECTRIC_ARC: {
    kind: 'ELECTRIC_ARC',
    category: 'foley',
    durationSec: 0.52,
    hint: 'crackling high-voltage Tesla coil zap burst',
    expr:
      '0.24*(sin(2*PI*(120+2600*abs(sin(2*PI*63*t)))*t)*lt(mod(t*41,1),0.55)+0.35*sin(2*PI*3400*t)*gt(sin(2*PI*89*t),0.4))',
    postFilter: `bandpass=f=2400:width_type=h:w=3400,acrusher=level_in=1:level_out=0.85:bits=6:mode=log:aa=1,volume=-9dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.44:d=0.08,${DEFAULT_LIMITER}`,
  },

  // === 10. BROADCAST PERCUSSION, CYBER-CRYSTAL & DRAMA VARIETY (6 NEW) ===
  FM_ZAP_STINGER: {
    kind: 'FM_ZAP_STINGER',
    category: 'accent',
    durationSec: 0.72,
    hint: 'high-energy FM radio laser-sweep ID stinger',
    expr:
      '0.24*(lt(t,0.28)*sin(2*PI*(1800*exp(-5*t)+340)*t)+between(t,0.26,0.68)*(0.45*sin(2*PI*523.25*t)+0.35*sin(2*PI*659.25*t)+0.30*sin(2*PI*783.99*t))*exp(-4.8*(t-0.26)))',
    postFilter: `highpass=f=220,lowpass=f=6600,aecho=0.85:0.75:36:0.18,volume=-6dB,afade=t=out:st=0.62:d=0.10,${DEFAULT_LIMITER}`,
  },
  SUB_IMPACT_REVERB: {
    kind: 'SUB_IMPACT_REVERB',
    category: 'accent',
    durationSec: 1.05,
    hint: 'massive cinematic dark-cyber reverb boom',
    expr:
      '0.30*(0.75*sin(2*PI*(78*exp(-2.4*t)+38)*t)+0.30*sin(2*PI*(156*exp(-3.2*t)+76)*t))*exp(-2.5*t)',
    postFilter: `highpass=f=42,lowpass=f=1200,aecho=0.85:0.75:70|140:0.28|0.14,volume=-4dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.88:d=0.17,${DEFAULT_LIMITER}`,
  },
  WOODBLOCK_POP: {
    kind: 'WOODBLOCK_POP',
    category: 'accent',
    durationSec: 0.42,
    hint: 'crisp warm double studio percussion pop',
    expr:
      '0.26*(between(t,0.02,0.16)*sin(2*PI*740*t)*exp(-28*(t-0.02))+between(t,0.18,0.36)*sin(2*PI*988*t)*exp(-24*(t-0.18)))',
    postFilter: `highpass=f=340,lowpass=f=4800,volume=-6dB,afade=t=out:st=0.34:d=0.08,${DEFAULT_LIMITER}`,
  },
  COWBELL_HIT: {
    kind: 'COWBELL_HIT',
    category: 'accent',
    durationSec: 0.46,
    hint: 'punchy 808 synthwave cowbell double-tap',
    expr:
      '0.24*((between(t,0.02,0.18)*exp(-14*(t-0.02))+between(t,0.20,0.42)*exp(-12*(t-0.20)))*(0.6*sin(2*PI*540*t)+0.4*sin(2*PI*800*t)))',
    postFilter: `bandpass=f=700:width_type=h:w=900,volume=-6dB,afade=t=out:st=0.38:d=0.08,${DEFAULT_LIMITER}`,
  },
  GLASS_CHIME: {
    kind: 'GLASS_CHIME',
    category: 'accent',
    durationSec: 0.92,
    hint: 'ethereal shimmering cyber-crystal bell cluster',
    expr:
      '0.21*(0.40*sin(2*PI*1318.51*t)*exp(-4.5*t)+0.35*sin(2*PI*1975.53*t)*exp(-4.8*t)+0.30*sin(2*PI*2637.02*t)*exp(-5.2*t)+0.20*sin(2*PI*3135.96*t)*exp(-6.0*t))',
    postFilter: `highpass=f=600,lowpass=f=8000,aecho=0.85:0.75:45:0.22,volume=-7dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.78:d=0.14,${DEFAULT_LIMITER}`,
  },
  WARP_DROP: {
    kind: 'WARP_DROP',
    category: 'accent',
    durationSec: 0.84,
    hint: 'deep reverse-suction warp drop into punchy bass hit',
    expr:
      '0.26*(lt(t,0.42)*sin(2*PI*(180+620*t)*t)*(t/0.42)*(t/0.42)+between(t,0.42,0.80)*sin(2*PI*(135*exp(-4.5*(t-0.42))+48)*t)*exp(-4.2*(t-0.42)))',
    postFilter: `highpass=f=48,lowpass=f=4800,aecho=0.85:0.75:38:0.18,volume=-5dB,afade=t=in:st=0:d=0.02,afade=t=out:st=0.72:d=0.12,${DEFAULT_LIMITER}`,
  },
  // === 12 WARM ACOUSTIC, MUSICAL, NEWSROOM & ORGANIC FOLEY STUDIO SFX ===
  RHODES_CHORD_WARM: {
    kind: 'RHODES_CHORD_WARM',
    category: 'studio',
    durationSec: 1.05,
    hint: 'lush warm Rhodes electric piano major-9th broadcast chord',
    expr:
      '0.22*(0.36*sin(2*PI*261.63*t)*exp(-2.8*t)+0.32*sin(2*PI*329.63*t)*exp(-3.0*t)+0.28*sin(2*PI*392.00*t)*exp(-3.2*t)+0.24*sin(2*PI*493.88*t)*exp(-3.5*t)+0.18*sin(2*PI*587.33*t)*exp(-4.2*t))*(0.88+0.12*sin(2*PI*4.8*t))',
    postFilter: `highpass=f=120,lowpass=f=3600,aecho=0.85:0.78:48:0.22,volume=-6dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.82:d=0.23,${DEFAULT_LIMITER}`,
  },
  MARIMBA_DOUBLE_TAP: {
    kind: 'MARIMBA_DOUBLE_TAP',
    category: 'accent',
    durationSec: 0.56,
    hint: 'warm woody rosewood marimba two-note podcast accent',
    expr:
      '0.28*(between(t,0.02,0.26)*(0.75*sin(2*PI*392.00*t)+0.25*sin(2*PI*1568.0*t)*exp(-28*(t-0.02)))*exp(-13*(t-0.02))+between(t,0.20,0.54)*(0.75*sin(2*PI*523.25*t)+0.25*sin(2*PI*2093.0*t)*exp(-28*(t-0.20)))*exp(-11*(t-0.20)))',
    postFilter: `highpass=f=180,lowpass=f=4200,aecho=0.88:0.72:26:0.15,volume=-5dB,afade=t=out:st=0.46:d=0.10,${DEFAULT_LIMITER}`,
  },
  ACOUSTIC_PLUCK_BRIGHT: {
    kind: 'ACOUSTIC_PLUCK_BRIGHT',
    category: 'accent',
    durationSec: 0.72,
    hint: 'crisp acoustic guitar two-string harmonic pluck',
    expr:
      '0.25*(between(t,0.01,0.40)*(0.55*sin(2*PI*329.63*t)+0.30*sin(2*PI*659.25*t)*exp(-6*(t-0.01))+0.18*sin(2*PI*988.88*t)*exp(-10*(t-0.01)))*exp(-5.5*(t-0.01))+between(t,0.14,0.70)*(0.55*sin(2*PI*440.00*t)+0.30*sin(2*PI*880.00*t)*exp(-6*(t-0.14))+0.15*sin(2*PI*1320.0*t)*exp(-11*(t-0.14)))*exp(-4.8*(t-0.14)))',
    postFilter: `highpass=f=160,lowpass=f=5600,aecho=0.86:0.75:32:0.18,volume=-6dB,afade=t=out:st=0.58:d=0.14,${DEFAULT_LIMITER}`,
  },
  BRASS_RADIO_STAB: {
    kind: 'BRASS_RADIO_STAB',
    category: 'studio',
    durationSec: 0.62,
    hint: 'punchy late-night FM brass horn chord stab',
    expr:
      '0.24*min(1,t/0.025)*exp(-4.8*t)*(0.42*sin(2*PI*233.08*t)+0.28*sin(2*PI*466.16*t)+0.22*sin(2*PI*293.66*t)+0.22*sin(2*PI*349.23*t)+0.16*sin(2*PI*698.46*t)+0.12*sin(2*PI*932.33*t))',
    postFilter: `highpass=f=130,lowpass=f=3800,acompressor=threshold=-16dB:ratio=3:attack=5:release=80,aecho=0.85:0.75:35:0.18,volume=-6dB,afade=t=out:st=0.46:d=0.16,${DEFAULT_LIMITER}`,
  },
  NEWSROOM_TELETYPE: {
    kind: 'NEWSROOM_TELETYPE',
    category: 'foley',
    durationSec: 0.78,
    hint: 'authentic classic newsroom wire teletype rattle',
    noise: {
      color: 'white',
      amplitude: 0.36,
      af:
        'bandpass=f=2400:width_type=h:w=2200,' +
        "volume='if(lt(mod(t*19,1),0.28),1.0,0.03)*if(lt(t,0.03),t/0.03,if(gt(t,0.68),(0.78-t)/0.10,1.0))':eval=frame," +
        `volume=-7dB,${DEFAULT_LIMITER}`,
    },
  },
  TYPEWRITER_CARRIAGE: {
    kind: 'TYPEWRITER_CARRIAGE',
    category: 'foley',
    durationSec: 0.74,
    hint: 'rapid mechanical typewriter taps into bright carriage bell ding',
    expr:
      '0.25*((between(t,0.03,0.05)+between(t,0.11,0.13)+between(t,0.19,0.21)+between(t,0.26,0.28))*sin(2*PI*1650*t)*exp(-40*mod(t,0.08))+between(t,0.34,0.72)*(0.65*sin(2*PI*2217.46*t)+0.35*sin(2*PI*4434.92*t)*exp(-10*(t-0.34)))*exp(-7.5*(t-0.34)))',
    postFilter: `highpass=f=420,lowpass=f=7600,volume=-6dB,afade=t=out:st=0.62:d=0.12,${DEFAULT_LIMITER}`,
  },
  WOOD_DESK_KNOCK: {
    kind: 'WOOD_DESK_KNOCK',
    category: 'foley',
    durationSec: 0.46,
    hint: 'two resonant hollow wooden studio desk knocks',
    expr:
      '0.32*(between(t,0.02,0.16)*(0.65*sin(2*PI*165*t)+0.35*sin(2*PI*345*t))*exp(-32*(t-0.02))+between(t,0.18,0.40)*(0.65*sin(2*PI*178*t)+0.35*sin(2*PI*360*t))*exp(-28*(t-0.18)))',
    postFilter: `bandpass=f=280:width_type=h:w=420,volume=-4dB,afade=t=out:st=0.36:d=0.10,${DEFAULT_LIMITER}`,
  },
  WARM_BELL_CHIME: {
    kind: 'WARM_BELL_CHIME',
    category: 'studio',
    durationSec: 0.96,
    hint: 'clean harmonic tubular broadcast bell chime',
    expr:
      '0.24*(0.50*sin(2*PI*659.25*t)*exp(-3.4*t)+0.30*sin(2*PI*1318.51*t)*exp(-4.4*t)+0.22*sin(2*PI*1975.53*t)*exp(-5.8*t)+0.15*sin(2*PI*987.77*t)*exp(-4.0*t))',
    postFilter: `highpass=f=320,lowpass=f=6400,aecho=0.86:0.78:42:0.20,volume=-6dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.78:d=0.18,${DEFAULT_LIMITER}`,
  },
  CAMERA_CLICK_DOUBLE: {
    kind: 'CAMERA_CLICK_DOUBLE',
    category: 'foley',
    durationSec: 0.34,
    hint: 'crisp mechanical DSLR double shutter click-clack',
    noise: {
      color: 'white',
      amplitude: 0.42,
      af:
        'bandpass=f=3100:width_type=h:w=3600,' +
        "volume='if(between(t,0.02,0.055),1.0,if(between(t,0.13,0.175),0.85,0.0))':eval=frame," +
        `volume=-6dB,${DEFAULT_LIMITER}`,
    },
  },
  VINYL_STOP_CRISP: {
    kind: 'VINYL_STOP_CRISP',
    category: 'comedy',
    durationSec: 0.64,
    hint: 'classic turntable motor power-down pitch drop',
    expr:
      '0.26*(0.55*sin(2*PI*(340*exp(-4.4*t)+38)*t)+0.30*sin(2*PI*(680*exp(-4.4*t)+76)*t)+0.15*sin(2*PI*(1020*exp(-4.4*t)+114)*t))*exp(-2.8*t)',
    postFilter: `highpass=f=55,lowpass=f=3200,volume=-5dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.52:d=0.12,${DEFAULT_LIMITER}`,
  },
  JAZZ_BRUSH_SWISH: {
    kind: 'JAZZ_BRUSH_SWISH',
    category: 'studio',
    durationSec: 0.58,
    hint: 'soft smooth jazz snare brush sweep transition',
    noise: {
      color: 'pink',
      amplitude: 0.30,
      af:
        'highpass=f=2200,lowpass=f=7200,' +
        "volume='sin(PI*t/0.58)*sin(PI*t/0.58)':eval=frame," +
        `volume=-8dB,${DEFAULT_LIMITER}`,
    },
  },
  SUB_THUMP_CLEAN: {
    kind: 'SUB_THUMP_CLEAN',
    category: 'accent',
    durationSec: 0.48,
    hint: 'clean deep studio sub-bass thump punctuation',
    expr:
      '0.32*sin(2*PI*(110*exp(-9.5*t)+46)*t)*exp(-6.5*t)',
    postFilter: `highpass=f=38,lowpass=f=260,volume=-4dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.38:d=0.10,${DEFAULT_LIMITER}`,
  },
  // 5 NEW Flagship Broadcast SFX
  BOOTH_DOOR_SWOOSH: {
    kind: 'BOOTH_DOOR_SWOOSH',
    category: 'foley',
    durationSec: 0.62,
    hint: 'studio glass booth door slide + crisp on-air mic latch click',
    noise: {
      color: 'pink',
      amplitude: 0.34,
      af:
        'highpass=f=420,lowpass=f=4800,' +
        "volume='if(lt(t,0.44),sin(PI*t/0.44)*0.85,if(between(t,0.46,0.52),1.0,0.0))':eval=frame," +
        `volume=-6dB,${DEFAULT_LIMITER}`,
    },
  },
  TELEMETRY_STATS_CASCADE: {
    kind: 'TELEMETRY_STATS_CASCADE',
    category: 'tech',
    durationSec: 0.92,
    hint: 'ascending 5-note holographic telemetry data lock-in chime cascade',
    expr:
      '0.22*(' +
      'between(t,0.00,0.36)*sin(2*PI*587.33*t)*exp(-9*(t-0.00))+' +
      'between(t,0.11,0.48)*sin(2*PI*698.46*t)*exp(-9*(t-0.11))+' +
      'between(t,0.22,0.62)*sin(2*PI*880.00*t)*exp(-8*(t-0.22))+' +
      'between(t,0.33,0.78)*sin(2*PI*1046.5*t)*exp(-7*(t-0.33))+' +
      'between(t,0.44,0.92)*(0.7*sin(2*PI*1174.66*t)+0.3*sin(2*PI*2349.32*t))*exp(-5*(t-0.44)))',
    postFilter: `highpass=f=280,lowpass=f=6800,aecho=0.8:0.75:42:0.24,volume=-5dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.78:d=0.14,${DEFAULT_LIMITER}`,
  },
  FIGHT_BELL_CLANG: {
    kind: 'FIGHT_BELL_CLANG',
    category: 'comedy',
    durationSec: 1.05,
    hint: 'classic boxing-ring double bell clang (ding-ding!) for studio beefs',
    expr:
      '0.25*(' +
      'between(t,0.00,0.45)*(0.50*sin(2*PI*1040*t)+0.30*sin(2*PI*2095*t)+0.20*sin(2*PI*3160*t))*exp(-6.2*t)+' +
      'between(t,0.24,1.05)*(0.50*sin(2*PI*1040*(t-0.24))+0.30*sin(2*PI*2095*(t-0.24))+0.20*sin(2*PI*3160*(t-0.24)))*exp(-4.4*(t-0.24)))',
    postFilter: `highpass=f=450,lowpass=f=7600,volume=-5dB,afade=t=in:st=0:d=0.005,afade=t=out:st=0.88:d=0.17,${DEFAULT_LIMITER}`,
  },
  FRIDAY_BRASS_FANFARE: {
    kind: 'FRIDAY_BRASS_FANFARE',
    category: 'studio',
    durationSec: 1.35,
    hint: 'punchy warm FM radio celebratory brass major-9th kickoff fanfare',
    expr:
      '0.20*(' +
      'between(t,0.00,0.24)*(0.5*sin(2*PI*293.66*t)+0.3*sin(2*PI*587.33*t)+0.2*sin(2*PI*880*t))*exp(-5*t)+' +
      'between(t,0.22,0.46)*(0.5*sin(2*PI*349.23*t)+0.3*sin(2*PI*698.46*t)+0.2*sin(2*PI*1046.5*t))*exp(-5*(t-0.22))+' +
      'between(t,0.42,1.35)*(0.26*sin(2*PI*220*t)+0.24*sin(2*PI*293.66*t)+0.22*sin(2*PI*440*t)+0.16*sin(2*PI*554.37*t)+0.12*sin(2*PI*659.25*t))*exp(-2.1*(t-0.42)))',
    postFilter: `highpass=f=110,lowpass=f=5600,aecho=0.82:0.78:55:0.22,volume=-4dB,afade=t=in:st=0:d=0.015,afade=t=out:st=1.12:d=0.23,${DEFAULT_LIMITER}`,
  },
  PLOT_TWIST_RISER: {
    kind: 'PLOT_TWIST_RISER',
    category: 'accent',
    durationSec: 1.20,
    hint: 'cinematic dark-synth tension swell into crisp story-arc reveal chime',
    expr:
      '0.24*(' +
      'between(t,0.00,0.78)*(0.65*sin(2*PI*(65+240*t*t)*t)+0.35*sin(2*PI*(130+480*t*t)*t))*(t/0.78)+' +
      'between(t,0.76,1.20)*(0.55*sin(2*PI*92*t)+0.25*sin(2*PI*587.33*t)+0.20*sin(2*PI*880*t))*exp(-5.5*(t-0.76)))',
    postFilter: `highpass=f=45,lowpass=f=6200,volume=-4dB,afade=t=in:st=0:d=0.04,afade=t=out:st=1.02:d=0.18,${DEFAULT_LIMITER}`,
  },
  // 12 NEW Privacy & Data-Broker Takedown SFX (remove-your-data flagship suite)
  DATA_SHREDDER_WHIR: {
    kind: 'DATA_SHREDDER_WHIR',
    category: 'foley',
    durationSec: 0.92,
    hint: 'high-speed paper/digital shredder tearing up a data broker dossier',
    noise: {
      color: 'white',
      amplitude: 0.34,
      af:
        'highpass=f=950,lowpass=f=5400,tremolo=f=34:d=0.68,' +
        "volume='sin(PI*t/0.92)':eval=frame," +
        `volume=-6dB,${DEFAULT_LIMITER}`,
    },
  },
  BROKER_DOSSIER_PURGE: {
    kind: 'BROKER_DOSSIER_PURGE',
    category: 'cyber',
    durationSec: 0.86,
    hint: 'descending digital dossier wipe into crisp vacuum-seal deletion',
    expr:
      '0.24*(' +
      'between(t,0.00,0.58)*(0.6*sin(2*PI*(980*exp(-4.2*t)+120)*t)+0.4*sin(2*PI*(1960*exp(-4.2*t)+240)*t))*exp(-2.6*t)+' +
      'between(t,0.54,0.86)*(0.7*sin(2*PI*88*t)+0.3*sin(2*PI*1320*t))*exp(-10*(t-0.54)))',
    postFilter: `highpass=f=60,lowpass=f=6800,volume=-5dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.72:d=0.14,${DEFAULT_LIMITER}`,
  },
  SHIELD_LOCK_ENGAGE: {
    kind: 'SHIELD_LOCK_ENGAGE',
    category: 'tech',
    durationSec: 0.78,
    hint: 'heavy obsidian vault deadbolt clunk + crystalline privacy lock chime',
    expr:
      '0.26*(' +
      'between(t,0.00,0.22)*(0.7*sin(2*PI*95*t)+0.3*sin(2*PI*290*t))*exp(-18*t)+' +
      'between(t,0.18,0.78)*(0.45*sin(2*PI*659.25*(t-0.18))+0.35*sin(2*PI*987.77*(t-0.18))+0.20*sin(2*PI*1318.5*(t-0.18)))*exp(-5.5*(t-0.18)))',
    postFilter: `highpass=f=55,lowpass=f=7000,volume=-4dB,afade=t=in:st=0:d=0.005,afade=t=out:st=0.64:d=0.14,${DEFAULT_LIMITER}`,
  },
  TRACKER_ZAP_KILL: {
    kind: 'TRACKER_ZAP_KILL',
    category: 'cyber',
    durationSec: 0.56,
    hint: 'snappy electric tracker-beacon kill switch zap',
    expr:
      '0.26*(' +
      'between(t,0.00,0.28)*sin(2*PI*(1600*exp(-9*t)+220)*t)*exp(-6*t)+' +
      'between(t,0.26,0.56)*sin(2*PI*110*(t-0.26))*exp(-14*(t-0.26)))',
    postFilter: `highpass=f=85,lowpass=f=6200,volume=-5dB,afade=t=in:st=0:d=0.005,afade=t=out:st=0.45:d=0.11,${DEFAULT_LIMITER}`,
  },
  LEGAL_STAMP_THUD: {
    kind: 'LEGAL_STAMP_THUD',
    category: 'foley',
    durationSec: 0.52,
    hint: 'authoritative statutory CCPA/GDPR legal opt-out stamp slam',
    expr:
      '0.34*(' +
      'between(t,0.00,0.18)*(0.65*sin(2*PI*(145*exp(-18*t)+52)*t)+0.35*sin(2*PI*380*t))*exp(-16*t)+' +
      'between(t,0.14,0.52)*0.45*sin(2*PI*68*(t-0.14))*exp(-10*(t-0.14)))',
    postFilter: `highpass=f=40,lowpass=f=1800,volume=-4dB,afade=t=in:st=0:d=0.004,afade=t=out:st=0.40:d=0.12,${DEFAULT_LIMITER}`,
  },
  INBOX_SENT_SWOOSH: {
    kind: 'INBOX_SENT_SWOOSH',
    category: 'studio',
    durationSec: 0.64,
    hint: 'crisp automated opt-out email blast swoosh + confirmation pip',
    expr:
      '0.22*(' +
      'between(t,0.00,0.42)*sin(2*PI*(240+1150*t)*t)*sin(PI*t/0.42)+' +
      'between(t,0.38,0.64)*(0.6*sin(2*PI*1046.5*(t-0.38))+0.4*sin(2*PI*1567.98*(t-0.38)))*exp(-12*(t-0.38)))',
    postFilter: `highpass=f=220,lowpass=f=6800,volume=-6dB,afade=t=in:st=0:d=0.015,afade=t=out:st=0.52:d=0.12,${DEFAULT_LIMITER}`,
  },
  STEALTH_CLOAK_HUM: {
    kind: 'STEALTH_CLOAK_HUM',
    category: 'scifi',
    durationSec: 0.96,
    hint: 'smooth cyber-ghost cloak vanishing shimmer',
    expr:
      '0.22*(0.45*sin(2*PI*(310-120*t)*t)+0.35*sin(2*PI*(465-180*t)*t)+0.20*sin(2*PI*(930-360*t)*t))*sin(PI*t/0.96)',
    postFilter: `highpass=f=110,lowpass=f=5400,aecho=0.8:0.7:48:0.28,volume=-5dB,afade=t=in:st=0:d=0.04,afade=t=out:st=0.76:d=0.20,${DEFAULT_LIMITER}`,
  },
  DATABASE_NUKE_DROP: {
    kind: 'DATABASE_NUKE_DROP',
    category: 'accent',
    durationSec: 0.92,
    hint: 'deep satisfying sub-bass broker database drop impact',
    expr:
      '0.32*(0.70*sin(2*PI*(135*exp(-5.2*t)+36)*t)+0.30*sin(2*PI*(270*exp(-6.5*t)+72)*t))*exp(-3.4*t)',
    postFilter: `highpass=f=34,lowpass=f=480,volume=-4dB,afade=t=in:st=0:d=0.008,afade=t=out:st=0.74:d=0.18,${DEFAULT_LIMITER}`,
  },
  SCANNER_LOCK_DETECT: {
    kind: 'SCANNER_LOCK_DETECT',
    category: 'tech',
    durationSec: 0.78,
    hint: 'radar target acquisition triple-ping locking onto exposed broker listings',
    expr:
      '0.24*(' +
      'between(t,0.00,0.16)*sin(2*PI*880*t)*exp(-18*t)+' +
      'between(t,0.18,0.34)*sin(2*PI*1174.66*(t-0.18))*exp(-18*(t-0.18))+' +
      'between(t,0.36,0.78)*(0.65*sin(2*PI*1318.5*(t-0.36))+0.35*sin(2*PI*1760*(t-0.36)))*exp(-7*(t-0.36)))',
    postFilter: `highpass=f=400,lowpass=f=7200,volume=-5dB,afade=t=in:st=0:d=0.005,afade=t=out:st=0.64:d=0.14,${DEFAULT_LIMITER}`,
  },
  PHONE_LINE_CONNECT: {
    kind: 'PHONE_LINE_CONNECT',
    category: 'studio',
    durationSec: 0.84,
    hint: 'classic FM studio Line-1 phone hybrid connect double-chime',
    expr:
      '0.22*(' +
      'between(t,0.00,0.22)*(0.5*sin(2*PI*440*t)+0.5*sin(2*PI*480*t))*exp(-5*t)+' +
      'between(t,0.28,0.84)*(0.55*sin(2*PI*587.33*(t-0.28))+0.45*sin(2*PI*880*(t-0.28)))*exp(-6*(t-0.28)))',
    postFilter: `highpass=f=300,lowpass=f=3600,volume=-5dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.70:d=0.14,${DEFAULT_LIMITER}`,
  },
  PRIVACY_BELL_CLEAR: {
    kind: 'PRIVACY_BELL_CLEAR',
    category: 'studio',
    durationSec: 1.05,
    hint: 'warm victorious 3-note emerald chime for verified 404 record removed',
    expr:
      '0.22*(' +
      'between(t,0.00,0.40)*sin(2*PI*523.25*t)*exp(-7*t)+' +
      'between(t,0.16,0.62)*sin(2*PI*659.25*(t-0.16))*exp(-6*(t-0.16))+' +
      'between(t,0.32,1.05)*(0.60*sin(2*PI*783.99*(t-0.32))+0.40*sin(2*PI*1046.5*(t-0.32)))*exp(-4.2*(t-0.32)))',
    postFilter: `highpass=f=240,lowpass=f=6800,aecho=0.82:0.78:45:0.24,volume=-5dB,afade=t=in:st=0:d=0.01,afade=t=out:st=0.88:d=0.17,${DEFAULT_LIMITER}`,
  },
  OPEN_SOURCE_FANFARE: {
    kind: 'OPEN_SOURCE_FANFARE',
    category: 'studio',
    durationSec: 1.38,
    hint: 'uplifting global open-source freedom synth-brass hero chord swell',
    expr:
      '0.20*(' +
      'between(t,0.00,0.26)*(0.5*sin(2*PI*261.63*t)+0.3*sin(2*PI*523.25*t)+0.2*sin(2*PI*783.99*t))*exp(-4.5*t)+' +
      'between(t,0.24,0.52)*(0.5*sin(2*PI*329.63*t)+0.3*sin(2*PI*659.25*t)+0.2*sin(2*PI*987.77*t))*exp(-4.5*(t-0.24))+' +
      'between(t,0.48,1.38)*(0.25*sin(2*PI*196*t)+0.24*sin(2*PI*261.63*t)+0.22*sin(2*PI*392*t)+0.17*sin(2*PI*493.88*t)+0.12*sin(2*PI*587.33*t))*exp(-2.0*(t-0.48)))',
    postFilter: `highpass=f=100,lowpass=f=5800,aecho=0.84:0.80:52:0.24,volume=-4dB,afade=t=in:st=0:d=0.015,afade=t=out:st=1.14:d=0.24,${DEFAULT_LIMITER}`,
  },
};

export const ALL_SFX_KINDS = Object.keys(SFX_CATALOG) as SfxKind[];
export const VALID_SFX_KINDS = new Set<SfxKind>(ALL_SFX_KINDS);
export const SFX_COUNT = ALL_SFX_KINDS.length;

// Group every SFX into 8 distinct acoustic families so regular talks NEVER stack two similar-sounding cues!
const SFX_FAMILY_OVERRIDES: Partial<Record<SfxKind, SfxAcousticFamily>> = {
  RHODES_CHORD_WARM: 'keys_music',
  ACOUSTIC_PLUCK_BRIGHT: 'keys_music',
  BRASS_RADIO_STAB: 'keys_music',
  FRIDAY_BRASS_FANFARE: 'keys_music',
  OPEN_SOURCE_FANFARE: 'keys_music',
  SYNTH_STAB: 'keys_music',
  SYNTH_ARP_UP: 'keys_music',
  SYNTH_ARP_DOWN: 'keys_music',
  SAD_TROMBONE: 'keys_music',
  SPARKLE_RISE: 'keys_music',
  MARIMBA_DOUBLE_TAP: 'percussion',
  RIMSHOT: 'percussion',
  WOODBLOCK_POP: 'percussion',
  COWBELL_HIT: 'percussion',
  WOOD_DESK_KNOCK: 'percussion',
  FIGHT_BELL_CLANG: 'percussion',
  LEGAL_STAMP_THUD: 'percussion',
  GONG_SOFT: 'percussion',
  APPLAUSE_BURST: 'percussion',
  NEWSROOM_TELETYPE: 'foley_mech',
  DATA_SHREDDER_WHIR: 'foley_mech',
  SHIELD_LOCK_ENGAGE: 'foley_mech',
  TYPEWRITER_CARRIAGE: 'foley_mech',
  CAMERA_CLICK_DOUBLE: 'foley_mech',
  CAMERA_SHUTTER: 'foley_mech',
  KEY_CLACK: 'foley_mech',
  MIC_SWITCH: 'foley_mech',
  CASH_REGISTER: 'foley_mech',
  CLOCK_TICK: 'foley_mech',
  SWITCH_BANK: 'foley_mech',
  HDD_SEEK: 'foley_mech',
  FLOPPY_GRIND: 'foley_mech',
  DOT_MATRIX: 'foley_mech',
  MECH_SERVO: 'foley_mech',
  WARM_BELL_CHIME: 'chime_bell',
  STUDIO_BELL: 'chime_bell',
  DOORBELL_STUDIO: 'chime_bell',
  PHONE_RING: 'chime_bell',
  GLASS_CHIME: 'chime_bell',
  QUANTUM_CHIME: 'chime_bell',
  TELEMETRY_STATS_CASCADE: 'chime_bell',
  SCANNER_LOCK_DETECT: 'chime_bell',
  PHONE_LINE_CONNECT: 'chime_bell',
  PRIVACY_BELL_CLEAR: 'chime_bell',
  SYSTEM_CHIME: 'chime_bell',
  NOTIFICATION_PING: 'chime_bell',
  PING_ECHO: 'chime_bell',
  ARCADE_COIN: 'chime_bell',
  VINYL_STOP_CRISP: 'vinyl_tape',
  RECORD_SCRATCH: 'vinyl_tape',
  TAPE_REWIND: 'vinyl_tape',
  TAPE_STOP: 'vinyl_tape',
  VINYL_CRACKLE_POP: 'vinyl_tape',
  DIAL_TUNE: 'vinyl_tape',
  STATIC_BURST: 'vinyl_tape',
  DROPOUT: 'vinyl_tape',
  JAZZ_BRUSH_SWISH: 'whoosh_brush',
  BOOTH_DOOR_SWOOSH: 'whoosh_brush',
  INBOX_SENT_SWOOSH: 'whoosh_brush',
  STEALTH_CLOAK_HUM: 'whoosh_brush',
  WHOOSH_IN: 'whoosh_brush',
  WHOOSH_OUT: 'whoosh_brush',
  OUTRO_SWISH: 'whoosh_brush',
  AIRLOCK_HISS: 'whoosh_brush',
  NEON_SWEEP: 'whoosh_brush',
  SCANNER_SWEEP: 'whoosh_brush',
  SUB_THUMP_CLEAN: 'bass_impact',
  PLOT_TWIST_RISER: 'bass_impact',
  DATABASE_NUKE_DROP: 'bass_impact',
  BROKER_DOSSIER_PURGE: 'bass_impact',
  TRACKER_ZAP_KILL: 'bass_impact',
  BASS_DROP: 'bass_impact',
  DRAMATIC_BOOM: 'bass_impact',
  MIC_DROP: 'bass_impact',
  SUB_IMPACT_REVERB: 'bass_impact',
  CYBER_BASS_GROWL: 'bass_impact',
  ZERO_DAY_DROP: 'bass_impact',
  WARP_DROP: 'bass_impact',
  SONAR_DEEP: 'bass_impact',
};

export function getSfxAcousticFamily(kind: SfxKind): SfxAcousticFamily {
  return SFX_FAMILY_OVERRIDES[kind] || 'cyber_synth';
}

// Rebalanced pools: regular talk/news/qa lead with warm organic studio/music/foley/percussion/vinyl/chime cues;
// heavy cyber synths stay punchy in Takeovers & Larry drop-ins!
export const SFX_BY_MODE: Record<'talk' | 'news' | 'qa' | 'larry' | 'commercial' | 'takeover', SfxKind[]> = {
  talk: [
    // Warm musical, acoustic, foley, percussion, vinyl & classic FM broadcast cues FIRST
    'RHODES_CHORD_WARM', 'MARIMBA_DOUBLE_TAP', 'ACOUSTIC_PLUCK_BRIGHT', 'BRASS_RADIO_STAB',
    'FRIDAY_BRASS_FANFARE', 'BOOTH_DOOR_SWOOSH', 'TELEMETRY_STATS_CASCADE', 'FIGHT_BELL_CLANG', 'PLOT_TWIST_RISER',
    'TYPEWRITER_CARRIAGE', 'WOOD_DESK_KNOCK', 'WARM_BELL_CHIME', 'CAMERA_CLICK_DOUBLE',
    'VINYL_STOP_CRISP', 'JAZZ_BRUSH_SWISH', 'SUB_THUMP_CLEAN', 'NEWSROOM_TELETYPE',
    'STUDIO_BELL', 'MIC_SWITCH', 'RIMSHOT', 'RECORD_SCRATCH', 'TAPE_STOP', 'DIAL_TUNE',
    'CASH_REGISTER', 'MIC_DROP', 'CAMERA_SHUTTER', 'CLOCK_TICK', 'GONG_SOFT',
    'APPLAUSE_BURST', 'WOODBLOCK_POP', 'COWBELL_HIT', 'GLASS_CHIME', 'VINYL_CRACKLE_POP',
    'KEY_CLACK', 'SWITCH_BANK', 'WHOOSH_IN', 'OUTRO_SWISH', 'RADIO_STINGER',
    'SPARKLE_RISE', 'BASS_DROP', 'SAD_TROMBONE', 'POP_BLIP',
  ],
  news: [
    'NEWSROOM_TELETYPE', 'WARM_BELL_CHIME', 'TYPEWRITER_CARRIAGE', 'BRASS_RADIO_STAB',
    'SUB_THUMP_CLEAN', 'CAMERA_CLICK_DOUBLE', 'JAZZ_BRUSH_SWISH', 'MARIMBA_DOUBLE_TAP',
    'RHODES_CHORD_WARM', 'NEWS_ALERT', 'BREAKING_PULSE', 'STUDIO_BELL', 'MIC_SWITCH',
    'DIAL_TUNE', 'CLOCK_TICK', 'CAMERA_SHUTTER', 'GLASS_CHIME', 'SONAR_DEEP',
    'RADIO_STINGER', 'WHOOSH_IN', 'OUTRO_SWISH', 'DRAMATIC_BOOM', 'KEY_CLACK',
  ],
  qa: [
    'PHONE_RING', 'DOORBELL_STUDIO', 'WARM_BELL_CHIME', 'RHODES_CHORD_WARM',
    'MARIMBA_DOUBLE_TAP', 'ACOUSTIC_PLUCK_BRIGHT', 'WOOD_DESK_KNOCK', 'RIMSHOT',
    'VINYL_STOP_CRISP', 'JAZZ_BRUSH_SWISH', 'SUB_THUMP_CLEAN', 'APPLAUSE_BURST',
    'STUDIO_BELL', 'MIC_SWITCH', 'MIC_DROP', 'GLASS_CHIME', 'WOODBLOCK_POP',
    'TYPEWRITER_CARRIAGE', 'OUTRO_SWISH', 'NOTIFICATION_PING',
  ],
  larry: [
    'RHODES_CHORD_WARM', 'VINYL_STOP_CRISP', 'WOOD_DESK_KNOCK', 'SUB_THUMP_CLEAN',
    'TYPEWRITER_CARRIAGE', 'BRASS_RADIO_STAB', 'MARIMBA_DOUBLE_TAP', 'DOORBELL_STUDIO',
    'AI_WAKE', 'KEY_CLACK', 'MIC_DROP', 'RIMSHOT', 'RECORD_SCRATCH', 'BASS_DROP',
    'CYBER_BASS_GROWL', 'QUANTUM_CHIME', 'MATRIX_CASCADE', 'GLASS_CHIME', 'WARP_DROP',
    'OVERCLOCK_SURGE', 'HYPERDRIVE_JUMP', 'JAZZ_BRUSH_SWISH', 'OUTRO_SWISH',
  ],
  commercial: [
    'RHODES_CHORD_WARM', 'BRASS_RADIO_STAB', 'ACOUSTIC_PLUCK_BRIGHT', 'WARM_BELL_CHIME',
    'JAZZ_BRUSH_SWISH', 'SUB_THUMP_CLEAN', 'RADIO_STINGER', 'SPARKLE_RISE', 'OUTRO_SWISH',
    'GLASS_CHIME', 'MARIMBA_DOUBLE_TAP',
  ],
  takeover: [
    // Grounded broadcast, studio, vinyl, mechanical, percussion & glitch cues (ZERO cheesy Star Wars lasers!)
    'STATIC_BURST', 'DROPOUT', 'GLITCH', 'RECORD_SCRATCH', 'VINYL_STOP_CRISP',
    'TAPE_STOP', 'TAPE_REWIND', 'MIC_SWITCH', 'KEY_CLACK', 'TYPEWRITER_CARRIAGE',
    'NEWSROOM_TELETYPE', 'WOOD_DESK_KNOCK', 'RIMSHOT', 'BRASS_RADIO_STAB',
    'SUB_THUMP_CLEAN', 'DRAMATIC_BOOM', 'TERMINAL_DENY', 'COMPUTER_LOCK',
    'ALERT_KLAXON', 'MODEM_CHIRP', 'DIALUP_SCREECH', 'SWITCH_BANK',
    'SIGNAL_RESTORE', 'STUDIO_BELL', 'WARM_BELL_CHIME', 'JAZZ_BRUSH_SWISH',
    'RHODES_CHORD_WARM', 'MARIMBA_DOUBLE_TAP', 'CAMERA_CLICK_DOUBLE', 'BASS_DROP',
  ],
};

// Shuffled non-repeating Fisher-Yates decks per mode so EVERY SFX plays before ANY repeats!
const modeDecks = new Map<string, SfxKind[]>();

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function drawFromDeck(
  deckKey: string,
  pool: SfxKind[],
  used?: Set<SfxKind>,
  usedFamilies?: Set<SfxAcousticFamily>,
): SfxKind {
  let deck = modeDecks.get(deckKey);
  if (!deck || deck.length === 0) {
    deck = shuffleArray(pool);
    modeDecks.set(deckKey, deck);
  }
  if (used) {
    // First prefer an unused SFX from an unused acoustic family so consecutive cues NEVER sound similar!
    let idx = -1;
    if (usedFamilies && usedFamilies.size > 0) {
      idx = deck.findIndex((k) => !used.has(k) && !usedFamilies.has(getSfxAcousticFamily(k)));
    }
    if (idx < 0) {
      idx = deck.findIndex((k) => !used.has(k));
    }
    if (idx >= 0) {
      const [picked] = deck.splice(idx, 1);
      used.add(picked!);
      usedFamilies?.add(getSfxAcousticFamily(picked!));
      return picked!;
    }
    // Refill deck if all remaining items are already in this segment
    deck = shuffleArray(pool);
    modeDecks.set(deckKey, deck);
    let idx2 = -1;
    if (usedFamilies && usedFamilies.size > 0) {
      idx2 = deck.findIndex((k) => !used.has(k) && !usedFamilies.has(getSfxAcousticFamily(k)));
    }
    if (idx2 < 0) idx2 = deck.findIndex((k) => !used.has(k));
    const [picked] = deck.splice(idx2 >= 0 ? idx2 : 0, 1);
    used.add(picked!);
    usedFamilies?.add(getSfxAcousticFamily(picked!));
    return picked!;
  }
  return deck.pop()!;
}

export function pickPromptSfxMenu(mode: keyof typeof SFX_BY_MODE, count = 12): SfxKind[] {
  const pool = SFX_BY_MODE[mode];
  const out: SfxKind[] = [];
  const used = new Set<SfxKind>();
  const usedFamilies = new Set<SfxAcousticFamily>();
  const target = Math.min(count, pool.length);
  for (let i = 0; i < target; i++) {
    // Reset family set once we've cycled through all families represented in the pool
    if (usedFamilies.size >= 7) usedFamilies.clear();
    out.push(drawFromDeck(`prompt:${mode}`, pool, used, usedFamilies));
  }
  return out;
}

export function formatPromptSfxPalette(mode: keyof typeof SFX_BY_MODE, count = 12): string {
  const menu = pickPromptSfxMenu(mode, count);
  return menu.map((k) => `[SFX:${k}] (${SFX_CATALOG[k].hint})`).join(', ');
}

export function pickFallbackSfx(
  mode: keyof typeof SFX_BY_MODE,
  used: Set<SfxKind>,
  slot: 'open' | 'mid' | 'close',
  usedFamilies?: Set<SfxAcousticFamily>,
): SfxKind {
  const openPools: Record<keyof typeof SFX_BY_MODE, SfxKind[]> = {
    news: [
      'NEWSROOM_TELETYPE', 'WARM_BELL_CHIME', 'BRASS_RADIO_STAB', 'NEWS_ALERT',
      'BREAKING_PULSE', 'SUB_THUMP_CLEAN', 'TYPEWRITER_CARRIAGE', 'RADIO_STINGER',
    ],
    qa: [
      'PHONE_RING', 'DOORBELL_STUDIO', 'WARM_BELL_CHIME', 'RHODES_CHORD_WARM',
      'MARIMBA_DOUBLE_TAP', 'STUDIO_BELL', 'ACOUSTIC_PLUCK_BRIGHT',
    ],
    larry: [
      'RHODES_CHORD_WARM', 'WOOD_DESK_KNOCK', 'SUB_THUMP_CLEAN', 'DOORBELL_STUDIO',
      'VINYL_STOP_CRISP', 'TYPEWRITER_CARRIAGE', 'BRASS_RADIO_STAB', 'CYBER_BASS_GROWL',
    ],
    commercial: [
      'RHODES_CHORD_WARM', 'BRASS_RADIO_STAB', 'ACOUSTIC_PLUCK_BRIGHT', 'WARM_BELL_CHIME', 'RADIO_STINGER',
    ],
    talk: [
      'RHODES_CHORD_WARM', 'MARIMBA_DOUBLE_TAP', 'ACOUSTIC_PLUCK_BRIGHT', 'BRASS_RADIO_STAB',
    'FRIDAY_BRASS_FANFARE', 'BOOTH_DOOR_SWOOSH', 'TELEMETRY_STATS_CASCADE', 'FIGHT_BELL_CLANG', 'PLOT_TWIST_RISER',
      'WARM_BELL_CHIME', 'TYPEWRITER_CARRIAGE', 'JAZZ_BRUSH_SWISH', 'SUB_THUMP_CLEAN',
      'WOOD_DESK_KNOCK', 'VINYL_STOP_CRISP', 'STUDIO_BELL', 'RADIO_STINGER',
    ],
    takeover: [
      'CYBER_BREACH', 'STATIC_BURST', 'ZERO_DAY_DROP', 'ALERT_KLAXON', 'KERNEL_PANIC',
    ],
  };

  const closePool: SfxKind[] = [
    'JAZZ_BRUSH_SWISH', 'ACOUSTIC_PLUCK_BRIGHT', 'RHODES_CHORD_WARM', 'MARIMBA_DOUBLE_TAP',
    'WARM_BELL_CHIME', 'OUTRO_SWISH', 'GLASS_CHIME', 'SUB_THUMP_CLEAN',
    'WOOD_DESK_KNOCK', 'WHOOSH_OUT', 'SPARKLE_RISE',
  ];

  if (slot === 'open') return drawFromDeck(`open:${mode}`, openPools[mode], used, usedFamilies);
  if (slot === 'close') return drawFromDeck(`close:${mode}`, closePool, used, usedFamilies);
  return drawFromDeck(`mid:${mode}`, SFX_BY_MODE[mode], used, usedFamilies);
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

// Target mean RMS & hard peak ceiling for ALL 112 studio SFX (cached in sfx-cache/v2/).
// Voices leave tts.py leveled to Devon at ~-18.5 dBFS RMS (~-19.0 LUFS) and peak -1.5 dBFS.
// Calibrating every SFX to -28.0 dBFS mean (max +6 dB boost for delicate whispers, full cut for
// hot synths/airhorns) and a brickwall -15.5 dBFS peak ceiling guarantees SFX sit cleanly ~8-9 dB
// UNDERNEATH every host — crisp and punchy, NEVER blasting louder than the booth!
export const SFX_TARGET_MEAN_DB = -28.0;
export const SFX_MAX_PEAK_LINEAR = 0.168; // -15.5 dBFS brickwall peak ceiling

export function computeSfxCalibrationGainDb(measuredMeanDb: number): number {
  if (!Number.isFinite(measuredMeanDb) || measuredMeanDb <= -70) return 0;
  // Pull loud SFX straight down to -28 dB; gently lift very quiet SFX by at most +6 dB
  const delta = SFX_TARGET_MEAN_DB - measuredMeanDb;
  return Math.max(-24, Math.min(6, Number(delta.toFixed(2))));
}

async function measureWavMeanDb(wavPath: string): Promise<number | null> {
  const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-i', wavPath, '-af', 'volumedetect', '-f', 'null', '-'], {
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const stderr = await new Response(proc.stderr).text();
  await proc.exited;
  const m = /mean_volume:\s*([-\d.]+)\s*dB/i.exec(stderr);
  return m ? Number(m[1]) : null;
}

function getCacheDir(): string {
  const stateDir = process.env.NIXFM_STATE_DIR || '/var/lib/nixfm';
  return join(stateDir, 'sfx-cache', 'v3');
}

async function renderSfxRaw(kind: SfxKind, outWav: string): Promise<number> {
  const spec = SFX_CATALOG[kind];
  if (!spec) throw new Error(`Unknown SFX kind: ${kind}`);

  const rawTmp = `${outWav}.raw.${process.pid}.${Math.random().toString(36).slice(2, 6)}.wav`;
  try {
    if (spec.noise) {
      await runFfmpeg([
        '-f', 'lavfi', '-i', `anoisesrc=color=${spec.noise.color}:sample_rate=24000:amplitude=${spec.noise.amplitude}:duration=${spec.durationSec.toFixed(2)}`,
        '-af', spec.noise.af,
        '-ar', '24000', '-ac', '1', rawTmp,
      ]);
    } else {
      await runFfmpeg([
        '-f', 'lavfi', '-i', `aevalsrc='${spec.expr}':s=24000:d=${spec.durationSec.toFixed(2)}`,
        '-af', spec.postFilter || `highpass=f=120,lowpass=f=7500,${DEFAULT_LIMITER}`,
        '-ar', '24000', '-ac', '1', rawTmp,
      ]);
    }

    const measuredMean = await measureWavMeanDb(rawTmp);
    const gainDb = measuredMean !== null ? computeSfxCalibrationGainDb(measuredMean) : -6;
    // level=0 is CRITICAL: FFmpeg alimiter defaults to level=true (auto-makeup back to 0 dBFS!)
    const calFilter = `volume=${gainDb.toFixed(2)}dB,alimiter=limit=${SFX_MAX_PEAK_LINEAR}:attack=1:release=35:level=0`;
    await runFfmpeg(['-i', rawTmp, '-af', calFilter, '-ar', '24000', '-ac', '1', outWav]);
    return spec.durationSec;
  } finally {
    await rm(rawTmp, { force: true }).catch(() => {});
  }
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
      'alimiter=limit=0.78:attack=2:release=40:level=0';
  } else if (effect === 'system') {
    af =
      'highpass=f=380,lowpass=f=3500,' +
      'aecho=0.85:0.8:20:0.16,flanger=delay=1.8:depth=1.2:speed=0.7,' +
      'alimiter=limit=0.78:attack=2:release=40:level=0';
  } else if (effect === 'glitch') {
    af =
      'highpass=f=220,lowpass=f=4800,' +
      'tremolo=f=14:d=0.35,' +
      'alimiter=limit=0.80:attack=2:release=40:level=0';
  }

  await runFfmpeg(['-i', inWav, '-af', af, '-ar', '24000', '-ac', '1', outWav]);
  return outWav;
}
