// Line Nine. Only the producer advances the story. The web side records actual
// mixer starts and accepts votes, never incrementing the production cursor.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import catalogue from '../data/nix-pole.json';
import { POLAR_OPENING } from './nix-pole-premiere.ts';

export const POLAR_ARCS = catalogue.arcs.map(([title, mission], i) => ({ id: i+1, title, mission }));
export const POLAR_MODULES = catalogue.stations.map((name, i) => ({ id:i+1, name }));
export const POLAR_SECTORS = catalogue.sectors.map((name,idx) => ({ name, idx, region:'Ross Island' }));
export const POLAR_TOTAL = 4000;
export const POLAR_DB = 'nix-pole.sqlite';
export const POLAR_STATION = 'NIX-POLE 1';
export const polarCode = (n:number) => n === 0 ? 'ND-FINAL' : 'PL-'+String(n).padStart(4,'0');
export const isPolar = (id:string) => /-polar-(?:pl-\d{4}|nd-final)-/.test(id);

const challenges = [
  'one host has only a meter and thirty seconds', 'the first explanation is wrong, find the counterexample',
  'build the smallest reproducible demonstration', 'the only working copy has to stay on air',
  'use a control recording made before the weather changed', 'test the fix against a second fault',
  'compare a manual workaround with a tiny Linux tool', 'one observer cannot see the instrument panel',
  'the log is in the wrong order', 'the first repair failed last winter, find out why',
  'the repair must survive a cold restart', 'do it entirely offline', 'remove one assumption and repeat the test',
  'the first clue is hidden in a sound', 'the replacement part has different units',
  'a listener wants a cheap way to verify it at home',
  'the control room hears one channel only', 'compare the oldest tool in the hut with its modern equivalent',
  'the meter works but its label is wrong', 'the guest has to reproduce the test with no spoken instructions',
  'the night shift needs a check they can do in the dark', 'the only spare is twice as old as the original',
  'a perfect result is suspicious, test the instrument itself', 'the failure appears only on the second run',
  'the radio link can carry only three words per report', 'measure an error everyone else calls good enough',
  'a skeptical host changes a single detail in secret', 'show why the obvious shortcut is misleading',
  'a cardboard model must predict the outcome first', 'try the experiment in reverse',
  'the only instructions are in a hand drawn diagram', 'test two explanations with one measurement',
  'a host with thick mittens must operate the controls', 'the first recording starts halfway through the test',
  'one part bears a handwritten repair from June', 'the instrument has no zero mark',
  'a host bets the last biscuit on a prediction', 'an intermittent failure needs a repeatable trigger',
  'show what would prove the favorite theory wrong', 'the next shift demands a test that takes ten seconds',
];
export function polarEpisode(serial:number) {
  if (!Number.isSafeInteger(serial) || serial < 0) throw RangeError('Invalid transmission number');
  // A one-time coda, then ten one-time premieres. Each later run has 3,990
  // places. Change the permutation without breaking the chronology of clues.
  const spin = serial < 11 ? 0 : Math.floor((serial-11)/3990);
  const pos = serial - spin*3990;
  const start = pos<=100 ? 11 : Math.floor((pos-1)/100)*100+1;
  const width = start===11 ? 90 : 100;
  const step = [37,53,71,83][spin%4]!;
  const n = pos < 11 ? pos : start + ((pos-start)*step+spin*17)%width;
  const act = Math.floor(Math.max(0,n-1)/400);
  const beat = Math.floor(Math.max(0,n-1)/100);
  const arc = catalogue.arcs[act]!;
  // Each technical subject gets all 40 tests once. Interleave all four
  // strands of the current act instead of talking about one clue for hours.
  const project = (Math.max(n,1)-1+beat*29)%100;
  const clue = arc[2+(project+beat)%4]!;
  const [object, task, photo] = catalogue.projects[project]!;
  const section = catalogue.stations[(n+act+beat+spin)%6]!;
  const test = challenges[(project*7+beat*13+spin*19)%challenges.length]!;
  const premiere = POLAR_OPENING[n];
  return {
    serial, pos, n, code:polarCode(n), cycle:spin+1, arc:arc[0]!, mission:arc[1]!, clue, section, test,
    title:premiere?.title ?? (beat%2 ? clue+' / '+object : object+' / '+clue),
    hook:premiere?.scene ?? ('Use '+clue.toLowerCase()+' to '+task+'. Constraint: '+test+'.'),
    task:task!, object:object!, beat, photo:premiere?.scene ?? photo!,
    reveal:pos%100===0 && pos>0,
  };
}

export interface Weather { at:number; tempC:number; windKt:number; }
export const weatherURL = 'https://aviationweather.gov/api/data/metar?ids=NZCM&format=json&hours=3';
// The station can reach NOAA over IPv4 even when a dual-stack request
// stalls. A fixed URL, bounded response and no shell keep this off the mixer.
async function readMcMurdo():Promise<Response> {
  const proc=Bun.spawn(['curl','--disable','--ipv4','--proto','=https','-fsS',
    '--max-time','3','--max-filesize','65536','--user-agent','NixFM/4.1 radio weather (nixfm.com)',weatherURL],
    {stdin:'ignore',stdout:'pipe',stderr:'ignore'});
  const [data,code]=await Promise.all([new Response(proc.stdout).text(),proc.exited]);
  if(code!==0)throw Error('NOAA request exited '+code);
  return new Response(data);
}
export function parseWeather(data:unknown, now:number): Weather|null {
  if (!Array.isArray(data)) return null;
  const row = data.filter(r=>r?.icaoId==='NZCM' && [r.obsTime,r.temp,r.wspd].every(Number.isFinite)
    && r.temp>=-95 && r.temp<=25 && r.wspd>=0 && r.wspd<=180
    && r.obsTime*1000<=now && now-r.obsTime*1000<3*3600000)
    .sort((a,b)=>b.obsTime-a.obsTime)[0];
  return row ? {at:row.obsTime*1000, tempC:Math.round(row.temp),windKt:Math.round(row.wspd)} : null;
}
export function weatherLine(w:Weather) {
  const temp=(w.tempC<0?'minus ':'')+Math.abs(w.tempC);
  return 'McMurdo reports '+temp+' degrees Celsius and '+w.windKt+' knots of wind.';
}

// A watch has one choice, and one recorded answer. Each ballot has a distinct
// outcome, an audible cue, and a lasting mark in the field log.
export const CHOICES = [
  ['Where do we send the first watt?', 'Light the ridge','The ridge lamp is on. A second light is answering it.','Play the piano','The piano is powered. Someone played the missing third note.'],
  ['Which voice gets the desk?', 'Call the hut','The relay hut is patched through. Larry can hear a second set of footsteps.','Listen under the floor','The floor mic is live. The buried line is ticking.'],
  ['Which record should we open?', 'June’s log','The log is open. June drew a square around every ninth day.','The freight book','The freight book lists an extra upright piano.'],
  ['Who gets the spare headset?', 'The tape room','Vera has the spare set. She can hear two tape speeds at once.','The lab','Devon has the spare set. He can hear the power rail in the left ear.'],
  ['Choose our next experiment', 'Send a pulse','Our test pulse has returned as a chord.','Wait in silence','We kept quiet. A hand bell broke the silence.'],
  ['What do we put in the window?', 'The red cup','The red cup is in the window. There is a red circle in the frost.','The map','The map is backlit. A hidden route runs straight through the galley.'],
  ['Where do we look for June?', 'The mess table','A child’s drawing is taped under the table.','The old piano','A ferry ticket has slipped between two piano keys.'],
  ['Choose a receiver', 'Roof loop','The roof loop is active. The signal moves when the wind turns.','Snow cable','The snow cable is active. A second tune is coming from the shore.'],
  ['Restore one machine', 'The printer','The printer is running. Every ninth character is in red.','The recorder','The recorder is running. The erased track is still there.'],
  ['What should leave the station?', 'A melody','We sent three notes. The answer arrived in a different key.','A question','We asked who was there. The answer was a date.'],
  ['Which feed do we follow?', 'Static','The hiss is on the monitor. It pulses in groups of three.','Clock','The clock feed is on the monitor. We lost a tick at the hour.'],
  ['Save one space on the reel', 'A goodnight','The goodnight is on the reel. A chair moved on the far end.','The room tone','The room tone is safe. Someone was humming off mic.'],
] as const;

export interface Decision {
  watch:number; serial:number; choice:0|1; result:string; left:number; right:number; by:'Larry'|'Listeners';
}
type Row = {serial:number; id:string; title:string; summary:string; aired:number|null};
export function promptFor(watch:number) {
  const [question,a, ,b] = CHOICES[watch%CHOICES.length]!;
  return {watch, question, options:[a,b], resolvesAt:11+watch*20};
}
export class PolarLog {
  private db:Database;
  constructor(stateDir:string) {
    this.db = new Database(join(stateDir,POLAR_DB),{create:true});
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS episode(serial INTEGER PRIMARY KEY,id TEXT UNIQUE,title TEXT,summary TEXT,aired INTEGER);
      CREATE TABLE IF NOT EXISTS choice(watch INTEGER PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ballot(watch INTEGER, voter TEXT, side INTEGER CHECK(side IN (0,1)),PRIMARY KEY(watch,voter));
      CREATE TABLE IF NOT EXISTS weather(single INTEGER PRIMARY KEY, updated INTEGER, record TEXT);`);
  }
  close(){this.db.close()}
  last(air=false):Row | null {
    return this.db.query('SELECT * FROM episode '+(air?'WHERE aired IS NOT NULL ':'')+'ORDER BY serial DESC LIMIT 1').get() as Row|null;
  }
  previous() {
    return this.db.query('SELECT title, summary FROM episode ORDER BY serial DESC LIMIT 3').all() as Pick<Row,'title'|'summary'>[];
  }
  record(serial:number,id:string,title:string,summary:string) {
    this.db.run('INSERT INTO episode VALUES(?,?,?,?,NULL)',[serial,id,title,summary]);
  }
  serialFor(id:string):number|null {
    const row=this.db.query('SELECT serial FROM episode WHERE id=?').get(id) as Pick<Row,'serial'>|null;
    return row?.serial ?? null;
  }
  airedAt(id:string):number|null {
    const row=this.db.query('SELECT aired FROM episode WHERE id=?').get(id) as Pick<Row,'aired'>|null;
    return row?.aired ?? null;
  }
  onAir(id:string,ms:number) {
    this.db.run('UPDATE episode SET aired=? WHERE id=? AND aired IS NULL',[ms,id]);
  }
  private latest():Decision|null {
    const r=this.db.query('SELECT record FROM choice ORDER BY watch DESC LIMIT 1').get() as {record:string}|null;
    return r?JSON.parse(r.record):null;
  }
  private tally(watch:number) {
    const result=[0,0];
    for (const r of this.db.query('SELECT side,count(*) AS n FROM ballot WHERE watch=? GROUP BY side').all(watch) as {side:number;n:number}[]) result[r.side]=r.n;
    return result;
  }
  vote(watch:number,voter:string,side:number) {
    if(!Number.isSafeInteger(watch)||!voter||(side!==0&&side!==1)) return false;
    return this.db.transaction(()=>{
      if(watch!==(this.latest()?.watch??-1)+1) return false;
      this.db.run('INSERT INTO ballot VALUES(?,?,?) ON CONFLICT(watch,voter) DO UPDATE SET side=excluded.side',[watch,voter,side]);
      return true;
    }).immediate();
  }
  // Freeze the winning path before writing dialogue. A retry reuses it.
  resolve(serial:number):Decision|null {
    return this.db.transaction(()=>{
      const prev=this.latest();
      const watch=(prev?.watch??-1)+1;
      if(serial!==promptFor(watch).resolvesAt)return prev;
      const [left=0,right=0]=this.tally(watch);
      const choice = left===right ? ((watch+Math.floor(watch/12))%2) as 0|1 : left>right?0:1;
      const d:Decision={serial,watch,choice,left,right,by:left===right?'Larry':'Listeners',
        result:CHOICES[watch%CHOICES.length]![choice===0?2:4]};
      this.db.run('INSERT INTO choice VALUES(?,?)',[watch,JSON.stringify(d)]);
      return d;
    }).immediate();
  }
  view(voter='') {
    return this.db.transaction(()=>{
      const last=this.latest(), watch=(last?.watch??-1)+1;
      const mine=this.db.query('SELECT side FROM ballot WHERE watch=? AND voter=?').get(watch,voter) as {side:number}|null;
      const history=this.db.query('SELECT record FROM choice ORDER BY watch DESC LIMIT 5').all() as {record:string}[];
      const next=(this.last()?.serial??-1)+1;
      return {...promptFor(watch),counts:this.tally(watch),vote:mine?.side??null,
        remaining:Math.max(0,promptFor(watch).resolvesAt-next),history:history.map(x=>JSON.parse(x.record) as Decision)};
    })();
  }
  weather(now=Date.now()):Weather|null {
    const row=this.db.query('SELECT record FROM weather WHERE single=1').get() as {record:string}|null;
    const w:Weather|null=row?.record?JSON.parse(row.record):null;
    return w && w.at<=now && now-w.at<10800000?w:null;
  }
  async refresh(now=Date.now(),request:()=>Promise<Response>=readMcMurdo) {
    const row=this.db.query('SELECT updated FROM weather WHERE single=1').get() as {updated:number}|null;
    let obs=this.weather(now);
    if(row && row.updated<=now && now-row.updated<(obs?600000:60000)) return obs;
    try{
      const resp=await request();
      if(resp.ok) {
        const latest=parseWeather(await resp.json(),now);
        if(latest&&(!obs||latest.at>obs.at)) obs=latest;
      }
    }catch{ console.warn('[polar] McMurdo report unavailable, continuing with fresh cached data only'); }
    this.db.run('INSERT OR REPLACE INTO weather VALUES(1,?,?)',[now,JSON.stringify(obs)]);
    return obs;
  }
  status(now=Date.now()){
    const air=this.last(true), serial=air?.serial??0;
    const ep=polarEpisode(serial);
    const slot=Math.floor(now/5400000)%16;
    return {active:true,stationName:POLAR_STATION,season:4,patrolCycle:ep.cycle,
      airedCount:ep.pos-(ep.cycle>1?10:0),totalScripts:ep.cycle>1?3990:4000,
      lastEpisodeId:air?.id??null,code:air?ep.code:null,title:air?.title??null,arc:ep.arc,chapter:ep.beat+1,
      totalProduced:this.last()?.serial??0,clock:{sector:POLAR_SECTORS[slot]!,watch:slot+1},weather:this.weather(now)};
  }
}
