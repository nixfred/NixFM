import {describe,expect,test} from 'bun:test';
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {getActiveSeasonNumber,getSeasonMeta,extractSeasonEpisodeCode} from './season-engine.ts';
import {prepareTextForHexTts} from './hex-tts.ts';
import {polarSpoken,polarSound} from './polar-audio.ts';
import {POLAR_CAST,POLAR_OPENING,CUES} from './nix-pole-premiere.ts';
import {writePolarScript,finishPolarHandoff} from './nix-pole.ts';
import {POLAR_ARCS,POLAR_MODULES,POLAR_SECTORS,PolarLog,polarEpisode,parseWeather,weatherLine} from './polar-log.ts';
import {PolarPhotos,polarPhotoUrl,reservePhoto} from './polar-photos.ts';
import {polarPrompt,POLAR_SHOTS,shouldScrapeSourceArt} from './segment-art.ts';
import {planArchiveMp4Jobs} from '../scripts/nixfm-render-archive-mp4s.ts';
import type {NixDeepDeps} from './nix-deep.ts';

const env={NIXFM_ACTIVE_SEASON:'4'};
const offline=async()=>{throw Error('unavailable')};
async function isolated(fn:(log:PolarLog,root:string)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),'line-nine-test-'));
  const log=new PolarLog(dir);
  try{await fn(log,dir)}finally{log.close(); await rm(dir,{recursive:true,force:true})}
}

describe('Line Nine',()=>{
  test('explicit fourth season and old routes',()=>{
    for(const name of ['4','polar','NIX-POLE'])expect(getActiveSeasonNumber({NIXFM_ACTIVE_SEASON:name})).toBe(4);
    expect([getSeasonMeta(2).blueprintPath,getSeasonMeta(3).blueprintPath,getSeasonMeta(4).blueprintPath]).toEqual(['/space','/sub','/polar']);
    expect(getSeasonMeta(4).pollTargetSeason).toBe(5);
    expect(getSeasonMeta(4).pollCandidates.map(x=>x.href)).toEqual(['/train','/vault','/sky']);
  });
  test('accept only numbered polar episodes in range',()=>{
    expect(extractSeasonEpisodeCode('000084-polar-pl-4000-800')).toBe('PL-4000');
    for(const s of ['PL-0000','PL-4001','PL-40000','PL-120'])expect(extractSeasonEpisodeCode(s)).toBeNull();
    expect(()=>polarEpisode(-1)).toThrow();
  });
  test('coda grants Larry control and the opening has exactly ten chapters',()=>{
    expect(POLAR_OPENING.length).toBe(11);
    expect(POLAR_OPENING[0]!.items.some(t=>'host'in t&&t.host==='fred'&&/handing you full control.*You decide everything/.test(t.text))).toBe(true);
    expect(JSON.stringify(POLAR_OPENING.slice(1))).not.toMatch(/NIX-DEEP|submarine|cruise ship|space station/i);
    expect(POLAR_OPENING.flatMap(s=>s.items).filter(t=>'host'in t)).toHaveLength(108);
    expect(POLAR_OPENING.every((s,i)=>polarEpisode(i).title===s.title)).toBe(true);
  });
  test('all spoken lines and the station name reach local TTS as intended',()=>{
    for(const scene of POLAR_OPENING)for(const t of scene.items)if('host'in t){
      const text=prepareTextForHexTts(polarSpoken(t.host,t.text),POLAR_CAST[t.host].voice);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/\b(Nix|Nikes)\b/i);
      if(t.text.includes('full control of Nix FM'))expect(text).toContain('Nicks F M');
    }
  });
  test('4000 titles, codes and hooks, 40 beats, ten acts, six rooms, sixteen sectors',()=>{
    const items=Array.from({length:4000},(_,i)=>polarEpisode(i+1));
    for(const k of ['title','code','hook'] as const) expect(new Set(items.map(e=>e[k])).size).toBe(4000);
    expect(new Set(items.map(t=>t.beat)).size).toBe(40);
    expect(items.filter(t=>t.reveal)).toHaveLength(40);
    expect([POLAR_ARCS.length,POLAR_MODULES.length,POLAR_SECTORS.length]).toEqual([10,6,16]);
    expect(items.filter(t=>!t.task||!t.test||!t.clue||!t.arc)).toHaveLength(0);
  });
  test('no replay of origin tapes or repetition within any later cycle',()=>{
    const firsts=[];
    for(let c=0;c<4;c++){
      const a=Array.from({length:3990},(_,i)=>polarEpisode(11+c*3990+i));
      firsts.push(a[0]!.n);
      expect(a.every((e,i)=>e.n>=11&&e.n<=4000&&e.cycle===c+1&&e.clue!==a[i-1]?.clue)).toBe(true);
      expect(new Set(a.map(e=>e.code)).size).toBe(3990);
      expect(new Set(a.map(e=>e.task+e.test)).size).toBe(3990);
    }
    expect(new Set(firsts).size).toBe(4);
  });
  test('all 15 stereo field effects contain distinct nonzero PCM',()=>{
    const hashes=new Set<number>();
    for(const cue of CUES){
      const {pcm,sec}=polarSound(cue);
      expect(pcm.subarray(0,4).toString()).toBe('RIFF');
      expect(pcm.readUInt16LE(22)).toBe(2);
      expect(pcm.length).toBe(44+Math.round(sec*44100)*4);
      expect(pcm.subarray(44).some(b=>b!==0)).toBe(true);
      hashes.add(Number(Bun.hash(pcm)));
    }
    expect(hashes.size).toBe(15);
  });
  test('sixteen angles, never scrape the source page',()=>{
    expect(new Set(POLAR_SHOTS).size).toBe(16);
    const prompt=polarPrompt({segmentId:'000002-polar-pl-0001-88',title:'Cup',kind:'polar'});
    expect(prompt).toContain('enamel mug');
    expect(shouldScrapeSourceArt({sourceUrl:'https://example.org',kind:'talk'},env)).toBe(false);
  });
  test('every object directs its own photograph, independently of camera angle',()=>{
    const scenes=Array.from({length:100},(_,i)=>polarEpisode(101+i));
    expect(new Set(scenes.map(ep=>ep.photo)).size).toBe(100);
    for(const ep of scenes) {
      const text=polarPrompt({segmentId:'frame-polar-'+ep.code.toLowerCase()+'-123',title:ep.title,topicSummary:ep.photo,kind:'polar'});
      expect(text).toContain(ep.photo);
      expect(text).toContain('35mm documentary photograph');
      expect(text).not.toMatch(/illustration|vector|cartoon|waveform/i);
    }
    const bell=polarEpisode(203);
    expect(bell.code).toBe('PL-0275');
    expect(bell.photo).toContain('brass mechanical alarm bell');
    expect(bell.photo).not.toMatch(/trench/);
  });
  test('48 different local photographs, including across the rotation boundary',async()=>{
    const paths=Array.from({length:48},(_,i)=>reservePhoto(i+11));
    expect(new Set(paths).size).toBe(48);
    const fingerprints=new Set<string>();
    for(const file of paths){
      const bytes=await readFile(join(import.meta.dir,'../public',file));
      expect(bytes.byteLength).toBeGreaterThan(4096);
      expect(bytes.readUInt16BE()).toBe(0xffd8);
      fingerprints.add(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
    }
    expect(fingerprints.size).toBe(48);
    for(let serial=1;serial<=7990;serial++){
      expect(reservePhoto(serial)).not.toBe(reservePhoto(serial-1));
    }
  });
  test('a slow photo updates only its own recording, identical results keep the reserve',()=>isolated(async (_,dir)=>{
    const photos=new PolarPhotos();
    const gate=Promise.withResolvers<void>();
    const seen:string[]=[];
    const image=await readFile(join(import.meta.dir,'../public/v2/polar-photos/bell.jpg'));
    const engine={generateSegmentArt:async ({segmentId}:{segmentId:string})=>{
      seen.push(segmentId);
      await gate.promise;
      const artPath=join(dir,segmentId+'.jpg');
      await writeFile(artPath,image);
      return {artPath,artUrl:'',artPrompt:'',stampLabel:'',model:'test',renderSec:10};
    }};
    const ids=['000203-polar-pl-0275-1','000204-polar-pl-0212-2'];
    for(const [i,id] of ids.entries())await photos.prepare(dir,id,polarEpisode(i+203));
    const urls=await Promise.all(ids.map(id=>polarPhotoUrl(dir,id)));
    const pending=ids.map((id,i)=>photos.request({engine,dir,id,episode:polarEpisode(i+203)}));
    await Promise.resolve();
    expect(seen).toEqual(['frame-'+ids[0]]);
    expect(await polarPhotoUrl(dir,ids[0]!)).toBe(urls[0]!);
    gate.resolve();
    await Promise.all(pending);
    expect(seen).toEqual(ids.map(id=>'frame-'+id));
    expect(await readFile(join(dir,ids[0]+'.jpg'))).toEqual(image);
    expect(await polarPhotoUrl(dir,ids[0]!)).not.toBe(urls[0]!);
    expect(await polarPhotoUrl(dir,ids[1]!)).toBe(urls[1]!);
  }));
  test('a missing, invalid or failed render leaves the prepared photograph intact',()=>isolated(async (_,dir)=>{
    const photos=new PolarPhotos();
    const id='000021-polar-pl-0048-1', episode=polarEpisode(12);
    const artPath=join(dir,'bad.jpg');
    await writeFile(artPath,'broken');
    const expected=await readFile(join(import.meta.dir,'../public',reservePhoto(12)));
    await photos.prepare(dir,id,episode,artPath);
    for(const generateSegmentArt of [async()=>null,offline,async()=>({artPath,artUrl:'',artPrompt:'',stampLabel:'',model:'test',renderSec:0})]){
      await photos.request({engine:{generateSegmentArt},dir,id,episode});
      expect((await readFile(join(dir,id+'.jpg'))).equals(expected)).toBe(true);
    }
  }));
  test('production, air time and the one-shot coda are separate',()=>isolated(async l=>{
    l.record(0,'a','Finale','cup');
    l.record(1,'b','Arrival','snow');
    expect(l.status().airedCount).toBe(0);
    l.onAir('a',100);expect(l.status().code).toBe('ND-FINAL');
    l.onAir('b',200);l.onAir('b',300);
    expect(l.last(true)?.aired).toBe(200);
    expect(l.status().airedCount).toBe(1);
  }));
  test('a restart recovers the original mixer time and leaves prefetched scenes pending',()=>isolated(async (l,dir)=>{
    l.record(10,'live','Light','on air');
    l.record(11,'next','Lamp','loaded');
    l.onAir('live',1720000024000);
    const restored=new PolarLog(dir);
    try {
      expect(restored.airedAt('next')).toBeNull();
      expect(restored.airedAt('unknown')).toBeNull();
      restored.onAir('live',1720000025000);
      expect(restored.airedAt('live')).toBe(1720000024000);
      restored.onAir('next',1720000076000);
      expect(l.airedAt('next')).toBe(1720000076000);
    } finally {restored.close()}
  }));
  test('one replaceable ballot per network, invalid and stale votes rejected',()=>isolated(async l=>{
    expect(l.vote(0,'a',1)).toBe(true);expect(l.vote(0,'a',0)).toBe(true);
    expect(l.view('a').counts).toEqual([1,0]);expect(l.view('b').vote).toBeNull();
    expect(l.vote(0,'x',5)).toBe(false);expect(l.vote(1,'x',1)).toBe(false);
    expect(l.resolve(10)).toBeNull();expect(l.resolve(11)?.by).toBe('Listeners');
    expect(l.vote(0,'b',1)).toBe(false);expect(l.view('a').vote).toBeNull();
  }));
  test('ties and abstentions are credited to Larry',()=>isolated(async l=>{
    expect(l.resolve(11)?.by).toBe('Larry');
    l.vote(1,'one',0);l.vote(1,'two',1);expect(l.resolve(31)?.by).toBe('Larry');
    expect(l.view().history).toHaveLength(2);
  }));
  for(const side of [0,1])test('the choice changes sound, script and the next prompt even on restart, side '+side,()=>isolated(async (l,dir)=>{
    l.vote(0,'s',side);
    l.record(10,'tenth','Light','the blue pencil');
    const script=await writePolarScript(11,l,null,offline);
    expect(script.items[2]).toEqual({cue:side?'glass':'power'});
    expect(JSON.stringify(script)).toContain(side?'missing third note':'second light');
    const db=new PolarLog(dir);
    try{
      const d=db.resolve(11)!;expect(d).toEqual(l.view().history[0]!);
      let prompt='';
      await writePolarScript(12,db,null,async(_,p)=>{prompt=p;return ''});
      expect(prompt).toContain(d.result);expect(prompt).toContain('the blue pencil');
      expect(db.view().watch).toBe(1);
    }finally{db.close()}
  }));
  test('model stage cues and guests are held out, persistent payoff survives an outage',()=>isolated(async l=>{
    const response=['Fred: I set it on the desk.','Larry: Got it.','Nora: A clean tape.','Nora: Next mark.','Maya: Off cast.',
      'Nora: The next verse.','Nora: Look left.','Fred: I have it.','Nora: A second lamp.','Fred: [Door opens] I hear you.','Fred: submarine'];
    const s=await writePolarScript(11,l,null,async()=>response.join('\n'));
    expect(JSON.stringify(s)).toContain('I set it on the desk');
    expect(JSON.stringify(s)).not.toMatch(/Off cast|Door opens|submarine/);
    const reject=await writePolarScript(11,l,null,async()=>response.join('\n')+'\nLarry: Bypass the interlock.');
    expect(JSON.stringify(reject)).not.toMatch(/Bypass|I set it on the desk/);
    const payoff=await writePolarScript(400,l,null,offline);
    expect(JSON.stringify(payoff)).toContain('June numbered every call');
  }));
  test('only current, plausible McMurdo observations go to air',()=>{
    const now=1800000000000;
    const obs={icaoId:'NZCM',temp:-4.2,wspd:22,obsTime:now/1000-180};
    expect(weatherLine(parseWeather([obs],now)!)).toContain('minus 4 degrees Celsius and 22 knots');
    for(const change of [{temp:null},{temp:65},{icaoId:'KATL'},{wspd:-4},{obsTime:now/1000+1},{obsTime:now/1000-10800}])
      expect(parseWeather([{...obs,...change}],now)).toBeNull();
    expect(parseWeather({bad:true},now)).toBeNull();
  });
  test('weather TTL, gust cue, no invented report on failure',()=>isolated(async l=>{
    const now=1800000000000;
    const request=async()=>Response.json([{icaoId:'NZCM',temp:-11,wspd:21,obsTime:now/1000}]);
    const w=await l.refresh(now,request);
    expect((await writePolarScript(11,l,w,offline)).items[0]).toEqual({cue:'wind'});
    expect(await l.refresh(now+700000,offline)).toEqual(w);
    expect(await l.refresh(now+11000000,offline)).toBeNull();
    expect(JSON.stringify(await writePolarScript(12,l,null,offline))).not.toContain('McMurdo reports');
  }));
  test('a cold weather cache retries in one minute, fresh data stays for ten',()=>isolated(async l=>{
    const now=1800000000000;
    let tries=0;
    const load=async()=>{tries++;return Response.json([{icaoId:'NZCM',temp:-7,wspd:14,obsTime:now/1000}])};
    expect(await l.refresh(now,offline)).toBeNull();
    expect(await l.refresh(now+59000,load)).toBeNull();
    expect((await l.refresh(now+60000,load))?.windKt).toBe(14);
    await l.refresh(now+650000,load);
    expect(tries).toBe(1);
  }));
  test('restart recovers a split handoff without queueing the audio twice',()=>isolated(async(l,stateDir)=>{
    const queueDir=join(stateDir,'queue'), hold=join(stateDir,'polar-handoff');
    await mkdir(queueDir);await mkdir(hold);
    l.record(0,'test','test','test');
    await writeFile(join(queueDir,'test.json'),'meta');await writeFile(join(hold,'test.mp3'),'audio');
    const deps={stateDir,queueDir} as NixDeepDeps;
    await finishPolarHandoff(l,deps);await finishPolarHandoff(l,deps);
    expect(await readFile(join(queueDir,'test.mp3'),'utf8')).toBe('audio');
    expect(await Bun.file(join(hold,'test.mp3')).exists()).toBe(false);
  }));
  test('polar MP4s have their own archive and existing files are skipped',()=>isolated(async (_,dstRoot)=>{
    const dir=join(dstRoot,'episodes','2026-12-01');
    const id='000001-polar-pl-0412-999';
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,id+'.mp3'),Buffer.alloc(10000));await writeFile(join(dir,id+'.json'),'{"title":"Ice"}');
    const opts={dstRoot,bookmarkIds:new Set<string>()};
    const {jobs}=await planArchiveMp4Jobs(opts);
    expect(jobs[0]?.outMp4Path).toContain('/season4-mp4s/PL-0412-ice.mp4');
    await mkdir(join(dstRoot,'season4-mp4s'));
    await writeFile(jobs[0]!.outMp4Path,Buffer.alloc(1000000));
    expect((await planArchiveMp4Jobs(opts)).jobs).toHaveLength(0);
  }));
});
