import { join } from 'node:path';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { sanitizeFredSpokenLine } from './fred-voice.ts';
import { synthesizeHexTtsBatch } from './hex-tts.ts';
import { cleanDisplay } from './pronunciation.ts';
import { getHostBoothEqFilter } from './studio-mix.ts';
import { POLAR_CAST, type PolarCue, type PolarScript } from './nix-pole-premiere.ts';
import type { HostInfo, SegmentMeta, TranscriptLine } from './producer.ts';
import type { NixDeepDeps } from './nix-deep.ts';

type MixDeps = Pick<NixDeepDeps, 'tmpDir' | 'runCmd' | 'probeDuration' | 'synthesizeTurn'>;
const TAU = Math.PI * 2;
const lengths: Record<PolarCue, number> = {
  ping: 1.65, floe: 2.1, hatch: 1.25, wind: 2.7, relay: .63, tape: 1.1, line: 1.55,
  dial: 1.35, keys: 1.3, engine: 2.3, glass: 2.7, power: 1.5, boots: 1.86, clock: 1.56, theme: 5.8,
};

// Field recordings for a station that never existed. The sign-on interval D, A, F
// is also June's piano phrase, with the pedal hitting just before the last note.
export function polarSound(cue: PolarCue) {
  const rate = 44100, sec = lengths[cue], n = Math.round(rate * sec);
  const pcm = Buffer.alloc(44 + n * 4);
  pcm.write('RIFF'); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22);
  pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * 4, 28); pcm.writeUInt16LE(4, 32);
  pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 4, 40);
  let rng = 1978, slow = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const hiss = rng / 2147483648 - 1;
    slow += .018 * (hiss - slow);
    band += .18 * (hiss - band);
    const sin = (hz: number, x = t) => Math.sin(TAU * hz * x);
    const strike = (hz: number, at: number, decay: number) => {
      const x = t - at;
      return x < 0 ? 0 : Math.min(1, x * 280) * Math.exp(-x * decay) *
        (sin(hz, x) + .29 * sin(hz * 2.003, x) + .13 * sin(hz * 3.01, x));
    };
    const pulse = (hz: number, x: number) => strike(hz, t - x, 25) + band * Math.exp(-x * 30);
    let v = 0;
    switch (cue) {
      case 'ping': v = .48 * strike(862, .03, 2.8) + .14 * strike(861, .43, 3.1); break;
      case 'floe': v = (.3 * sin(112 - 16*t + 3*sin(3)) + slow * 2) * Math.sin(Math.PI*t/sec) + pulse(65,t % .46)*.32; break;
      case 'hatch': v = .45 * strike(108,.08,9) + .18 * sin(486 + 13*sin(2)) * Math.sin(Math.PI*t/sec) + .68*strike(74,.87,10); break;
      case 'wind': v = (slow * 3 + .19*sin(390+8*sin(.36)) + band*.23) * (.72+.26*sin(.62)); break;
      case 'relay': v = .45*pulse(1270,t % .25) + .65*band*(.5+.5*sin(1.7)); break;
      case 'tape': v = .36*pulse(287,t % .86)+ .2*sin(1320-486*t)*Math.sin(Math.PI*t/sec) + band*.22; break;
      case 'line': v = .26*(sin(440)+sin(480)) * Math.max(0,Math.min(1,15*sin(1.32))); break;
      case 'dial': v = .44*band + .15*sin(700+185*t) + .1*sin(1050-91*t); break;
      case 'keys': v = .41*pulse(515,t % .134) + .25*pulse(282,t % .32); break;
      case 'engine': v = .22*(sin(41+3*t)+sin(83+6*t))+.14*sin(165)*sin(6)+slow; break;
      case 'power': v = .35*strike(80,.04,8) + .28*sin(57+15*t)*Math.min(1,t*3) + slow*.95; break;
      case 'boots': v = (.33*sin(75)+1.53*band)*Math.exp(-6*(t%.54)); break;
      case 'clock': v = .4*pulse(860,t%.52)+.17*strike(1680,.55,5); break;
      case 'theme':
      case 'glass':
        v = .38 * (strike(293.66,.07,1.6) + strike(440,.54,1.7) + strike(349.23,1.17,1.33))
          + .22 * strike(93,1.1,20);
        if (cue === 'theme') {
          v += .17 * (strike(73.42,.02,.32)+strike(110,1.1,.48)+strike(146.83,2.2,.51))
            + .25 * (strike(587.33,2.54,1.2)+strike(659.25,3.06,1.19)+strike(440,3.68,1.15))
            + slow * .49;
        }
    }
    const gain = Math.min(1,t*140,(sec-t)*8) * 9350;
    const pan = .14 * sin(.42);
    pcm.writeInt16LE(Math.round(Math.tanh(v)*(1+pan)*gain), 44 + i*4);
    pcm.writeInt16LE(Math.round(Math.tanh(v)*(1-pan)*gain), 46 + i*4);
  }
  return { pcm, sec };
}

// "Witness", in D minor. The clock is the metronome. A distant piano
// answers June's call and the dish turns on the half beat. Fit the actual
// durations of the voice performances, never stretch a take to match a cue.
export function witnessScore(seconds:number, passage:boolean) {
  if(!Number.isFinite(seconds)||seconds<2||seconds>78)throw Error('Bad score interval');
  const rate=44100, frames=Math.round(rate*seconds);
  const pcm=Buffer.alloc(frames*4);
  const ch = [[38,45,50,53,57],[34,41,46,50,53],[41,48,53,57,60],[36,43,48,52,55],
    [31,38,46,50,57],[34,41,50,53,60],[33,40,50,52,57],[33,40,49,52,55]];
  function note(at:number,midi:number,amp:number,decay:number,p: number,soft=false) {
    const hz=440*Math.pow(2,(midi-69)/12), offset=Math.round(at*rate);
    for(let n=0;n<Math.min(frames-offset,rate*6/decay);n++){
      const t=n/rate,x=t*TAU*hz;
      const u=amp*Math.exp(-decay*t)*Math.min(1,t*(soft?2.5:140));
      const y=u*(Math.sin(x)+.23*Math.sin(2.001*x)+.09*Math.sin(3.008*x)+.12*Math.sin(1.005*x));
      left[n+offset]!+=y*(1-p);
      right[n+offset]!+=y*(1+p);
    }
  }
  const left=new Float32Array(frames),right=new Float32Array(frames);
  const melody=[62,69,65,64,60,62,57,55,58,65,69,72,69,65,64,61];
  for(let beat=0;beat<seconds;beat++){
    const bar=Math.floor(beat/4),c=ch[bar%ch.length]!, end=seconds-beat;
    if(!passage)note(beat,beat%2?93:88,.12,62,beat%2?.3:-.3);
    if(end<1.2)continue;
    if(beat%4===0) {
      note(beat,c[0]!,.18,.58,0);
      note(beat+.02,c[2]!,.08,.52,-.4,true);
      note(beat+.14,c[3]!,.085,.48,.4,true);
    }
    const line=melody[beat%16]!;
    if(beat%4!==3 || bar%2) {
      note(beat+.045,line,.115,1.42,-.18);
      note(beat+.415,line,.05,1.8,.55);
    }
    if(beat>=8 && end>4){
      note(beat+.50,c[3+(beat%2)]!+12,.065,3.5,.32);
      if(beat>=16) {
        note(beat+.25,c[1]!+12,.055,4.4,-.39);
        note(beat+.75,c[2]!+12,.056,4.4,-.24);
        note(beat,c[0]!-7,.19,9,0);
      }
    }
    if(beat>=24&&end>6)note(beat+.04,c[4]!+12,.07,.86,.18,true);
  }
  for(let i=0;i<frames;i++) {
    const level=Math.min(1,i/240,(frames-i)/(rate*.86))*39100;
    pcm.writeInt16LE(Math.round(Math.tanh(left[i]!*level/32767)*32767),4*i);
    pcm.writeInt16LE(Math.round(Math.tanh(right[i]!*level/32767)*32767),4*i+2);
  }
  return pcm;
}

export function polarSpoken(host: keyof typeof POLAR_CAST, line: string): string {
  const clean = cleanDisplay(line).replace(/[–—]/g, ', ');
  return host === 'fred' ? sanitizeFredSpokenLine(clean) : clean;
}

// Each master is made privately. The sidecar is complete before the mixer can see an MP3.
export async function renderPolarMaster(deps: MixDeps, script: PolarScript, id: string, seq: number,
  code: string, outDir: string, artUrl: string, windKnots = 0): Promise<SegmentMeta> {
  await mkdir(deps.tmpDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  const work = await mkdtemp(join(deps.tmpDir,'line-nine-'));
  try {
    const turns = script.items.flatMap((it,i) => 'host' in it ? [{
      text: polarSpoken(it.host,it.text), voice: POLAR_CAST[it.host].voice, outWav: join(work, i+'.wav'),
    }] : []);
    const durations = await synthesizeHexTtsBatch(turns,{probeDuration: deps.probeDuration});
    const lines: TranscriptLine[] = [], cast = new Map<string,HostInfo>();
    const inputs:string[] = [], tracks:string[] = [];
    let cursor = .08, idx = 0;
    for (const [i,it] of script.items.entries()) {
      let filter = 'anull', file = join(work,i+'.wav');
      let start = cursor;
      if ('cue' in it) {
        const { pcm, sec } = polarSound(it.cue);
        await writeFile(file,pcm);
        cursor += sec - Math.min(.32,sec*.15);
      } else {
        const host = POLAR_CAST[it.host], raw = turns[idx]!;
        const dur = durations.get(idx++) ?? await deps.synthesizeTurn(raw.text,host.voice,file);
        if (!(dur > .1 && dur < 80)) throw Error('Missing or invalid turn '+i);
        const relay = it.host === 'larry';
        if (relay) start += .34;
        const pan = 'pan=stereo|c0=0.5*c0|c1=0.5*c0';
        const eq = it.tape ? 'highpass=f=370,lowpass=f=2350,vibrato=f=5:d=0.19,'+pan
          : relay ? 'highpass=f=190,lowpass=f=4900,aecho=0.83:0.8:47:0.13,'+pan
          : getHostBoothEqFilter(host.voice, pan);
        filter = eq+',loudnorm=I=-17:TP=-2:LRA=7,aresample=44100';
        cursor = start + dur + .21;
        lines.push({speaker:host.slot,name:host.name,text:raw.text,startSec:+start.toFixed(3),endSec:+(start+dur).toFixed(3)});
        cast.set(host.name,host);
      }
      inputs.push('-i', file);
      tracks.push('['+i+':a]'+filter+',adelay='+Math.round(start*1000)+':all=1[a'+i+']');
    }
    const bed = tracks.length, volume = .014 + Math.min(60,Math.max(0,windKnots))*.00046;
    inputs.push('-f','lavfi','-i','anoisesrc=color=pink:r=44100:seed=1978:d='+(cursor+.6).toFixed(3));
    const bus = [...tracks.map((_,i)=>'[a'+i+']'),'[bed]'].join('');
    tracks.push('['+bed+':a]lowpass=f=1050,highpass=f=90,volume='+volume+',aformat=channel_layouts=stereo[bed]');
    tracks.push(bus+'amix=inputs='+(bed+1)+':normalize=0,loudnorm=I=-16:TP=-1.8:LRA=9,aresample=44100[master]');
    const mp3 = join(work,id+'.mp3');
    const result = await deps.runCmd(['ffmpeg','-nostdin','-v','error','-filter_complex_threads','1',...inputs,
      '-filter_complex', tracks.join(';'),'-map','[master]','-ar','44100','-ac','2','-c:a','libmp3lame','-b:a','192k',mp3]);
    if (result.code) throw Error('Line Nine master failed '+result.stderr.slice(-340));
    const durationSec = await deps.probeDuration(mp3);
    if (durationSec < cursor-.2 || !Number.isFinite(durationSec)) throw Error('Incomplete master '+id);
    const audioPath = join(outDir,id+'.mp3');
    const meta: SegmentMeta = {id,seq,type:'talk',audioPath,createdAt:new Date().toISOString(),
      title:script.title,subtitle:(code==='ND-FINAL'?'Season 3 finale':'NIX-POLE 1')+' · '+code+' · Line Nine',
      sourceLabel:'Line Nine · '+code,sourceUrl:'https://nixfm.com/polar',artUrl,
      hosts:[...cast.values()],lines,durationSec:+durationSec.toFixed(2)};
    await writeFile(join(work,id+'.json'), JSON.stringify(meta,null,2));
    await rename(join(work,id+'.json'),join(outDir,id+'.json'));
    await rename(mp3,audioPath);
    return meta;
  } finally {
    await rm(work,{recursive:true,force:true});
  }
}
