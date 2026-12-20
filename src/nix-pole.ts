import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NixDeepDeps } from './nix-deep.ts';
import type { SegmentMeta } from './producer.ts';
import { POLAR_CAST, POLAR_OPENING, type PolarCue, type PolarHost, type PolarItem, type PolarScript } from './nix-pole-premiere.ts';
import { polarSpoken, renderPolarMaster } from './polar-audio.ts';
import { PolarLog, polarEpisode, weatherLine, type Weather, type Decision } from './polar-log.ts';

export const POLAR_CANON = 'NIX/FM Season Four, Line Nine. Fred handed Larry full creative control of this show. Fred and all eight human hosts now live at NIX-POLE 1, a fictional 1978 research station on Ross Island, Antarctica. Only Larry is stuck at the remote relay hut on the ridge. His return signal is mixed automatically. No other settings. Station address NixFM.com.';
const GRUDGES = [
  'my entire budget is one mitten','someone filled my kettle with screws','my office doubles as the flagpole',
  'my chair came with a seat belt','the snow owns the other half of my desk','my coffee needs a chisel',
  'my nearest colleague is a windsock','my window looks into a snowdrift','my only pen writes in Morse code',
  'the supply sled brought me one left boot','they sent me eight forks and no food','my heater has a snooze button',
  'my complaint form blew back in through the vent','the only warm spot is under the modem',
  'the doorbell rings when the dish turns','the hut is listed as a walk-in freezer','my mug has a frost line',
  'the guest chair is a spool of wire','my last requested upgrade was a roof','my calendar is stuck on August',
  'my station wagon is a shovel','the toolbox keeps better hours than I do','my office key is a crowbar',
  'my bread has enough structural integrity to support the aerial',
];
const FORMAT = ['a disagreement resolved by a blind test','a field interview relayed back to Larry','a repair with one failed attempt',
  'a tiny mystery told backwards','a two-solution shootout','a demonstration with things in the room',
  'a disputed line in the station log','an overheard rehearsal','a hands-on Omarchy or Linux lab','a dispatch from a cold workbench',
  'an audio detective story','a listener teach-back'];
const crew = ['maya','nora','stuart','vera','devon','claire','anna','marcus'] as const;
const beds:PolarCue[]=['keys','dial','boots','engine','relay','tape','wind','glass','hatch','floe','power','clock'];
const milestones = [
  'June numbered every call nine because she only ever called one person.',
  'The holes in the paper are notes. Together they play the song from the cold room.',
  'The ninth cable leads to a loudspeaker pointed straight at the sky.',
  'The early voice gets a word wrong. We can change what happens in those seventy eight seconds.',
  'We found a winter roster inside a mitten. The smallest name on it is Rose Bell.',
  'The station used to run a second transmitter entirely off the lights in the windows.',
  'June taught a machine to predict her own goodnight. It never learned how to wait for the answer.',
  'We found Rose. She kept her end of the line open all these years.',
  'Rose asked for just one thing. Let the tape run all the way through the silence.',
  'At the other end of the line Rose finally heard her mother. Goodnight, June. The ninth seat is yours now.',
];

function decisionAudio(d:Decision):PolarItem[] {
  const intro = d.by==='Listeners'?'Line Nine, you chose.':d.left?'It was a tie. I made the call.':'No votes this watch. This one is on me.';
  return [{host:'larry',text:intro+' '+d.result},{cue:d.watch===0?(d.choice?'glass':'power'):(d.choice?'tape':'relay')}];
}

export async function writePolarScript(serial:number, log:PolarLog, weather:Weather|null, chat:NixDeepDeps['ollamaChat']):Promise<PolarScript> {
  const ep=polarEpisode(serial);
  if (serial<11) return POLAR_OPENING[serial]!;
  const decision=log.resolve(serial);
  const host=crew[(serial*3)%8]!, second=crew[(serial*3+1+Math.floor(serial/8)%7)%8]!;
  const frame=FORMAT[(serial+ep.beat)%FORMAT.length]!;
  const available=serial%3===0?['fred','larry',host,second]:['fred','larry',host];
  const older=log.previous().map(p=>p.summary).join(' / ');
  const hook=decision?.choice===1?'play back a recording to make the discovery':'demonstrate it with a physical instrument';
  const system = POLAR_CANON+' June Bell was the night operator. A damaged tape plays voices 78 seconds ahead. The listener owns the ninth jack. Write 14 to 17 short radio turns, 290 to 380 words. Each line must be HOST: dialogue. Use ONLY '+
    available.map(k=>k.toUpperCase()+' ('+POLAR_CAST[k as PolarHost].role+')').join(', ')+
    '. Everyone speaks. Fred speaks in first person, never swears. Larry can hear the others, but cannot touch anything in their room. Use contractions. The hosts talk to each other: objections, tiny interruptions, a wager with actual stakes, one joke that pays off later. Never narrate what your hands are doing. Absolutely no repeated "I am" openings. Mix two-word retorts with longer, precise explanations. No stage directions, greetings, time, imaginary audience quotes or numbers for votes. Never invent a report or news item. Keep the story fictional. Real engineering must be accurate. No recaps or future reveals. Conversation, not a lecture. Begin mid-action. End with a change we can hear. Never read tags, URLs or labels aloud.';
  const prompt = [
    'Place: '+ep.section+'. Subject: '+ep.object+'. Today they MUST '+ep.task+'. Name the subject out loud in the opening exchange.',
    'Problem: '+ep.test+'. Format: '+frame+'. '+hook+'.',
    'Give the field host and Fred incompatible predictions. Larry runs the deciding experiment over the line. Explain what each possible result means before stating which one we got. Teach one useful technique.',
    'The serial mystery is background only: '+ep.mission+' Use this detail once, in the last exchange: '+ep.clue+'. Do not force an engineering link to the clue.',
    'Continuity, do not recap: '+older, 'Latest binding action: '+(decision?.result??'the lamp in the window is on'),
    weather?weatherLine(weather)+' Use only as nearby context. React naturally to the conditions, skip stating numbers.':'No current observation. Do not describe actual weather.',
    serial%5===0?'Larry is stuck on the ridge. Weave a joke into the experiment about this: '+GRUDGES[(serial+ep.beat)%24]:'Let Larry make one costly mistake and own it.',
    'All equipment stays closed. Work from recordings, diagrams and a simulator only. No wiring, physical repairs, dangerous stunts, commands, medical or safety advice. Give the listener a safe listening puzzle. Keep the main mystery open.',
  ].join('\n');
  const response=await chat(system,prompt,1050,{temperature:.78}).catch(e=>{
    console.warn('[polar] writer unavailable, using local scene',String(e).slice(0,100));
    return '';
  });
  let dialogue: PolarItem[]=[];
  for(const raw of response.split('\n')){
    const match=/^([a-z]+)\s*:\s*(.+)$/i.exec(raw.trim().replaceAll('*',''));
    if(!match) continue;
    const who=match[1]!.toLowerCase() as PolarHost;
    if(!available.includes(who))continue;
    const text=polarSpoken(who,match[2]!.replace(/\[[^\]]*\]|\([^)]*\)/g,'').trim());
    if(text.length<3||text.length>350||/https?:|radio\.nixfred|NIX[ -]DEEP|cruise ship|submarine|space station|surface barge|Mission Control|^\w+:|<\w|[{}\[\]]/i.test(text))continue;
    if(who==='fred' && /\bFred\b/i.test(text) && !/\bI['’]m Fred/i.test(text))continue;
    dialogue.push({host:who,text});
    if(dialogue.length>=17)break;
  }
  // Reject the whole take when an improvised repair would leave unsafe
  // directions or an apparent endorsement behind in another speaker's reply.
  const unsafe=/\b(?:bridge|bypass|short|ground|rewire|jump|splice|cut|strip|touch|connect|disconnect)\b.{0,54}\b(?:live|wires?|terminals?|leads?|capacitors?|transformers?|battery|mains|fuses?|interlocks?|chassis|power supply|breaker)\b|\b(?:sudo|electrocute|detonat\w*|[\w-]+@\w+\.)\b/i;
  if(unsafe.test(response)||dialogue.length<8||!available.every(h=>dialogue.some(t=>'host' in t && t.host===h))){
    console.warn('[polar] using field notes',ep.code);
    dialogue=[
      {host,text:ep.object+'. I found it in the '+ep.section.toLowerCase()+'. June left us a note.'},
      {host:'fred',text:'I have the recording right here. In the simulator, we need to '+ep.task+'.'},
      {host:'larry',text:'A catch, as always. '+ep.test+'.'},
      {host,text:'I want a reference first. We keep the original and put a second reading right beside it.'},
      {host:'fred',text:'I can take that reading from here. Mark the start on the tape and change one thing at a time.'},
      {host:'larry',text:'Fine. Just remember, '+GRUDGES[serial%24]+'.'},
      {host,text:'Wait. Look at the last mark on this page. '+ep.clue+'. Who put that there?'},
    ];
  }
  const subject=ep.object.toLowerCase().replace(/^the /,'');
  if(!dialogue.slice(0,4).some(t=>'host' in t && t.text.toLowerCase().includes(subject))){
    dialogue.unshift({host,text:ep.object+'. Somebody bet the last of our coffee that we could '+ep.task+'.'});
  }
  const items:PolarItem[]=[{cue:weather&&weather.windKt>=20?'wind':beds[serial%12]!}];
  if(decision && decision.serial===serial) items.push(...decisionAudio(decision));
  if(weather&&(serial%6===0||serial===11))items.push({host:second,text:weatherLine(weather)+' I have the latest field report on the desk.'});
  const middle=Math.floor(dialogue.length/2);
  items.push(...dialogue.slice(0,middle),{cue:decision?.choice?'tape':'relay'},...dialogue.slice(middle));
  if(ep.reveal) items.push({cue:'glass'},{host:'nora',text:ep.pos%400===0?milestones[Math.floor((ep.pos-1)/400)]!:'The new entry in June’s ledger reads, '+ep.clue+'. I have marked our place.'});
  if(serial%20===6)items.push({host:'larry',text:'The next call is yours. Open Line Nine on NixFM.com before I cut the next tape.'});
  return {title:ep.title,scene:ep.section+', '+ep.object+', '+ep.clue,items};
}

// Store the production cursor and a recoverable finished master before handing
// the file to Liquidsoap. It consumes by renaming, so a missing pending MP3
// after a restart has already been handed off. Never replay it.
const HOLD='polar-handoff';
export async function finishPolarHandoff(log:PolarLog,deps:NixDeepDeps) {
  const row=log.last();
  if(!row)return;
  const root=join(deps.stateDir,HOLD);
  for(const ext of ['json','mp3']) {
    const source=join(root,row.id+'.'+ext);
    await rename(source,join(deps.queueDir,row.id+'.'+ext)).catch(e=>{ if(e.code!=='ENOENT') throw e; });
  }
}
// Never stall audio for an illustration. A single speculative job paints the
// next story while this one airs. A missed frame gets a print of its own sound.
let painting = false;
function prepaint(serial:number,deps:NixDeepDeps) {
  if (painting) return;
  const ep = polarEpisode(serial);
  painting = true;
  void deps.artEngine.generateSegmentArt({
    segmentId:'proof-polar-'+ep.code.toLowerCase(),kind:'polar',title:ep.title,
    topicSummary:ep.section+', '+ep.object+', '+ep.clue,
  }).catch(e=>console.warn('[polar] scene',String(e))).finally(()=>{painting=false});
}

async function episodeCover(deps:NixDeepDeps,id:string,code:string,source:string,mp3:string) {
  const output=join(deps.stateDir,'art',id+'.jpg');
  const url='/art/'+id+'.jpg';
  try {
    await mkdir(join(deps.stateDir,'art'),{recursive:true});
    if ((await stat(source).catch(()=>null))?.isFile()) {
      await copyFile(source,output);
      return url;
    }
    const poster=join(import.meta.dir,'../public/v2/line-nine-still.jpg');
    const stripes='[1:a]aformat=channel_layouts=mono,showwavespic=s=372x74:colors=0x9fe8d9:scale=sqrt[sound]';
    const label='drawtext=font=monospace:fontsize=33:fontcolor=0xff985d:text='+code+':x=110:y=181';
    const result=await deps.runCmd(['ffmpeg','-nostdin','-v','error','-filter_complex_threads','1','-i',poster,
      '-i',mp3,'-filter_complex',stripes+';[0:v][sound]overlay=110:215,'+label,'-frames:v','1','-q:v','3',output]);
    if(!result.code)return url;
    console.warn('[polar] cover',result.stderr.slice(-160));
  }catch(e){console.warn('[polar] cover',String(e))}
  return '/v2/og-nix-pole-1.jpg';
}

export async function buildPolarSegment(seq:number,log:PolarLog,deps:NixDeepDeps,queuedTalks=0):Promise<SegmentMeta>{
  await finishPolarHandoff(log,deps);
  const serial=(log.last()?.serial??-1)+1;
  const ep=polarEpisode(serial);
  const id=String(seq).padStart(6,'0')+'-polar-'+ep.code.toLowerCase()+'-'+Date.now();
  const work=join(deps.stateDir,HOLD);
  await mkdir(work,{recursive:true});
  const weather=await log.refresh();
  const script=await writePolarScript(serial,log,weather,deps.ollamaChat);
  const taped=serial<POLAR_OPENING.length;
  const stage=join(deps.stateDir,'polar-opening','stage-'+ep.code.toLowerCase());
  const fallback='/v2/og-nix-pole-1.jpg';
  const frame=()=>episodeCover(deps,id,ep.code,taped?stage+'.jpg':
    join(deps.stateDir,'art','proof-polar-'+ep.code.toLowerCase()+'.jpg'),join(work,id+'.mp3'));
  let meta:SegmentMeta;
  const audioPath=join(deps.queueDir,id+'.mp3');
  if(taped && await stat(stage+'.mp3').catch(()=>null)){
    const master=JSON.parse(await readFile(stage+'.json','utf8')) as SegmentMeta;
    if(master.title!==script.title || master.lines.length!==script.items.filter(t=>'host' in t).length) throw Error('Wrong premiere master '+ep.code);
    await copyFile(stage+'.mp3',join(work,id+'.mp3'));
    meta={...master,seq,id,audioPath,artUrl:await frame()};
  } else {
    const audio=await renderPolarMaster(deps,script,id,seq,ep.code,work,fallback,weather?.windKt);
    meta={...audio,audioPath,artUrl:await frame()};
  }
  await writeFile(join(work,id+'.json'),JSON.stringify(meta,null,2));
  const hook=meta.lines.slice(-2).map(l=>l.text).join(' ').slice(-225);
  log.record(serial,id,meta.title,hook);
  await finishPolarHandoff(log,deps);
  if(!taped && queuedTalks>=2)prepaint(serial+1,deps);
  if(taped && deps.autoSaveToLibrary){
    const saved=await deps.autoSaveToLibrary(id).catch(()=>false);
    if(!saved)console.warn('[polar] library save deferred until air',id);
  }
  await deps.fredCrewScheduler?.recordAppearance('station',ep.code+' '+script.title).catch(()=>{});
  console.log('[polar] READY',ep.code,id,meta.durationSec);
  return meta;
}
