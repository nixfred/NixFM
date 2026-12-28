import { expect, test } from 'bun:test';
import {
  isStudioFormat, studioSlot, studioBrief, StudioHistory, studioConversation, linuxSubject, changeEvidence,
  StudioDraftRejected, WeeklyTalkSlot,
  needsStudioAudio, queuedAudioSec, StudioArtReserve, weeklyTalkWindow,
} from './studio-format.ts';
import { FRED_VOICE_KEY } from './fred-voice.ts';
import { isHexTtsVoice, renderStudioVoice, VoiceUnavailableError } from './hex-tts.ts';
import { CORE_HUMAN_MALE_CAST, CORE_HUMAN_FEMALE_CAST } from './cast-lore.ts';
import { isNixStationSeason2Enabled } from './nix-station.ts';
import { isOmarchyCruiseAll200Mode } from './omarchy-cruise.ts';
import { buildDeterministicPrompt, isCruiseArtThemeActive, shouldScrapeSourceArt } from './segment-art.ts';
import { CommunityPulseHarvester, desktopChange } from './community-pulse.ts';
import { OmarchyNewsHarvester } from './omarchy-news.ts';
import { UniverseHarvester, type TopicBrief } from './sources.ts';

const env = Object.fromEntries((await Bun.file(new URL('../deploy/config/studio.env.example', import.meta.url)).text())
  .split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('=')));
const topic: TopicBrief = { id:'desk', kind:'app-spotlight', title:'Omarchy / Demo', subtitle:'A desktop project',
  sourceUrl:'https://example.org/demo', sourceLabel:'Demo', facts:['A tile manager'], angle:'Why tiling?' };

test('reserve excludes current, priority and padding even when they dominate gross lead', () => {
  expect(queuedAudioSec({ queuedLeadSec: 21.5, priorityLeadSec: 9.5 })).toBe(12);
  expect(queuedAudioSec({ queuedLeadSec: 311.9, priorityLeadSec: 132.9 })).toBe(179);
  expect(queuedAudioSec({ queuedLeadSec: 256.4, priorityLeadSec: 16.4 })).toBe(240);
  for (const lead of [undefined, NaN, Infinity, 3, -100]) {
    expect(queuedAudioSec({ queuedLeadSec: lead, priorityLeadSec: 4 })).toBeUndefined();
  }
  expect(queuedAudioSec({ queuedLeadSec: 250, priorityLeadSec: 3 })).toBeUndefined();
});

test('three short talks continue refilling, two long ones can suffice, unknown readings are bounded', () => {
  expect(needsStudioAudio(179, 3, 3)).toBe(true);
  expect(needsStudioAudio(239.9, 4, 3)).toBe(true);
  expect(needsStudioAudio(240, 2, 3)).toBe(false);
  expect(needsStudioAudio(0, 8, 3)).toBe(false);
  expect(needsStudioAudio(undefined, 2, 3)).toBe(true);
  expect(needsStudioAudio(undefined, 3, 3)).toBe(false);
});

test('a slow replacement cannot spend the reserve unnoticed across short items', () => {
  const upcoming = [12, 33.2, 12, 31, 12, 36.6].map(durationSec => ({ durationSec }));
  const snapshot = { upcoming, priorityLeadSec: 5.1 };
  expect(needsStudioAudio(264.2, 5, 3, snapshot)).toBe(true);
  expect(needsStudioAudio(325, 6, 3, snapshot)).toBe(false);
  expect(needsStudioAudio(264.2, 5, 3, { ...snapshot, priorityLeadSec: 124 })).toBe(false);
  expect(needsStudioAudio(240, 4, 3, { priorityLeadSec: 5, upcoming: [{ durationSec: 60 }] })).toBe(false);
  expect(needsStudioAudio(240, 4, 3, { priorityLeadSec: 5, upcoming: [{ durationSec: 61 }] })).toBe(true);
  expect(needsStudioAudio(240, 8, 3, snapshot)).toBe(false);
  expect(needsStudioAudio(240, 4, 3, { priorityLeadSec: 5, upcoming: [{ durationSec: Infinity }] })).toBe(false);
});

test('artwork stays cached across the refill until the high watermark is passed', () => {
  const gate = new StudioArtReserve();
  expect([12, 180, 240, 241, 205, 180, 179.9, 201, 241, undefined, 202].map(s => gate.update(s)))
    .toEqual([false, false, false, true, true, true, false, false, true, false, false]);
});

test('weekly pause opens only on an actual long talk and releases on loss of safety', () => {
  const state = { nowPlaying: { id: 'listener' }, pendingQuestions: 0, priorityLeadSec: 39, queuedLeadSec: 219 };
  const segment = { id: 'current', type: 'talk', durationSec: 40 };
  const airing = { segment, startedAtMs: 1000 };
  expect(weeklyTalkWindow(state, airing, 6000, '')).toBe(true);
  expect(weeklyTalkWindow(state, airing, 6001, '')).toBe(false);
  expect(weeklyTalkWindow(state, airing, 6100, 'current')).toBe(true);
  expect(weeklyTalkWindow(state, airing, 6000, 'previous')).toBe(false);
  expect(weeklyTalkWindow(state, { ...airing, segment: { ...segment, type: 'bumper' } }, 6000, '')).toBe(false);
  expect(weeklyTalkWindow({ ...state, priorityLeadSec: 50, queuedLeadSec: 250 }, airing, 6000, '')).toBe(false);
  expect(weeklyTalkWindow({ ...state, pendingQuestions: 1 }, airing, 6000, 'current')).toBe(false);
  expect(weeklyTalkWindow({ ...state, queuedLeadSec: 218.9 }, airing, 6000, 'current')).toBe(false);
  expect(weeklyTalkWindow({ ...state, priorityLeadSec: 4 }, airing, 41000, 'current')).toBe(false);
});

test('two rejected drafts leave room for one queued talk on the third attempt', async () => {
  const slot = new WeeklyTalkSlot();
  for (const reason of ['recycled dialogue', 'repeated opening']) {
    const rejected = new StudioDraftRejected(reason);
    await expect(slot.render('one', async () => { throw rejected; })).rejects.toBe(rejected);
    expect(slot.queued('one')).toBe(false);
    expect(slot.available('one')).toBe(true);
  }
  let writes = 0;
  const build = async () => ++writes;
  expect(await slot.render('one', build)).toBe(1);
  expect(slot.queued('one')).toBe(true);
  expect(slot.available('one')).toBe(false);
  await expect(slot.render('one', build)).rejects.toThrow('already claimed');
  expect(writes).toBe(1);
});

test('three rejections exhaust only this weekly slot and never authorize a delay', async () => {
  const slot = new WeeklyTalkSlot();
  for (let i = 0; i < 3; i++) {
    await expect(slot.render('one', async () => { throw new StudioDraftRejected('duplicate'); }))
      .rejects.toThrow('duplicate');
  }
  expect(slot.available('one')).toBe(false);
  expect(slot.queued('one')).toBe(false);
  await expect(slot.render('one', async () => 1)).rejects.toThrow('already claimed');
  expect(await slot.render(undefined, async () => 'regular')).toBe('regular');
  expect(slot.queued('one')).toBe(false);
  expect(slot.available('two')).toBe(true);
  expect(await slot.render('two', async () => 'new')).toBe('new');
  expect(slot.queued('two')).toBe(true);
});

test('in-flight or ambiguous failures cannot start a second early render', async () => {
  const slot = new WeeklyTalkSlot();
  await expect(slot.render('one', async () => {
    expect(slot.available('one')).toBe(false);
    expect(slot.queued('one')).toBe(false);
    throw new Error('write status unknown');
  })).rejects.toThrow('write status unknown');
  expect(slot.available('one')).toBe(false);
  expect(slot.queued('one')).toBe(false);
});

test('the production studio config turns off every travel format', () => {
  expect(isStudioFormat(env)).toBe(true);
  expect(env.FRED_CREW_EVERY_N_SEGMENTS).toBe('1');
  expect(isStudioFormat({...env, NIXFM_ACTIVE_SEASON:'4'})).toBe(false);
  expect(isStudioFormat({})).toBe(false);
  expect(isNixStationSeason2Enabled(env)).toBe(false);
  expect(isOmarchyCruiseAll200Mode(env)).toBe(false);
  expect(isCruiseArtThemeActive(env)).toBe(false);
});

test('all normal slots start on Linux, Omarchy community news or a distinct desktop project', () => {
  const cycle = Array.from({length:700}, (_, i) => studioSlot(i));
  expect(cycle.filter(k => k === 'linux')).toHaveLength(300);
  expect(cycle.filter(k => k === 'project')).toHaveLength(200);
  expect(cycle.filter(k => k === 'community')).toHaveLength(200);
  expect(cycle.some((k,i) => k === cycle[i+1])).toBe(false);
});

test('a feed outage falls through to a project before unrelated subjects', async () => {
  const h = new UniverseHarvester();
  const sources = { nextLinuxTopic: async () => { throw Error('feed down'); } };
  Object.assign(h, { ensureCooldownsLoaded:async()=>{}, ensureDecksLoaded:async()=>{}, loadOmarchyCatalog:async()=>[],
    newsHarvester:sources, communityPulse:{nextDesktopChange:async()=>null},
    omarchyNewsHarvester:{nextOmarchyNewsTopic:async()=>null}, nextOmarchyCatalogSegment:async (single: boolean)=>single ? topic : null,
    markUsed:(t: TopicBrief)=>t });
  expect(await h.nextStudioTopic(1)).toEqual(topic);
});

test('Atlanta briefs stand alone, reflect listener votes and change treatment', () => {
  const {system,user} = studioBrief(topic, ['Anna','Marcus'], 0, 'Linux', 'A comment on tiling');
  expect(system).toContain('Atlanta');
  expect(user).toContain(topic.facts[0]!);
  expect(user).toContain('Listener vote: Linux');
  expect(user).toContain('comment on tiling');
  expect(system+user).not.toMatch(/cruise|aboard|coffee|78 seconds|line nine|nix-pole|previous episode/i);
  const feature = {...topic, facts:['long account '.repeat(40)]};
  expect(studioBrief(feature, ['A','B'], 0).user).not.toBe(studioBrief(feature, ['A','B'], 10).user);
  expect(system).toContain('at most 125 words');
});

test('a depleted community feed yields instead of recycling a repo or building a story from a social post', async () => {
  const pulse = new CommunityPulseHarvester();
  const item = { id: 'repo:demo', description:'A simple tool for working on a Linux desktop.' };
  Object.assign(pulse, { loaded:true, lastFetchAt:Date.now(), aired:{[item.id]:Date.now()}, cache:[item] });
  expect(await pulse.nextPulseTopic(true)).toBeNull();
  const news = new OmarchyNewsHarvester();
  let social = 0;
  Object.assign(news, { ensureAiredLoaded:async()=>{}, saveAired:async()=>{}, airedState:{cursor:0},
    nextPopularXTopic:async()=>{ social++; return topic; }, nextUpstreamTopic:async()=>null, communityPulse:pulse });
  expect(await news.nextOmarchyNewsTopic(true)).toBeNull();
  expect(social).toBe(0);
});

test('old release candidates cannot masquerade as current news after the latest release airs', async () => {
  const news = new OmarchyNewsHarvester();
  const date = new Date().toISOString().slice(0,10);
  const items = [{id:'rel:stable',kind:'release',date}, {id:'rel:rc',kind:'release',date},
    {id:'pr:old',kind:'pr',date:'2001-01-01'}];
  Object.assign(news, {ensureAiredLoaded:async()=>{}, saveAired:async()=>{},
    airedState:{cursor:0,aired:{'up:rel:stable': Date.now()}}, loadUpstreamOmarchy:async()=>items,
    communityPulse:{nextPulseTopic:async()=>null}});
  expect(await news.nextOmarchyNewsTopic(true)).toBeNull();
});

test('history compares actual dialogue even with a new topic and different punctuation', () => {
  const h = new StudioHistory();
  const line = "The second display disappears every time I unplug the dock.";
  const serialized = h.record('docking', [line, 'Which connector is wired to the other graphics card?']);
  expect(serialized).not.toContain('display');
  expect(h.inspect('docking', ['New writing'])).toBe('recent topic');
  expect(h.inspect('usb',['THE second display disappears every time I start the app.'])).toBe('repeated opening');
  expect(h.inspect('display',['Try this.', 'What if ' + line])).toBe('recycled dialogue');
  expect(h.inspect('gpu',['One approach.', 'Which connector is wired to the other graphics card!'])).toBe('recycled dialogue');
  expect(h.inspect('loop',[line,line])).toBe('duplicate turn');
  for (let i = 0; i < 48; i++) h.record(String(i), ['Another ' + i]);
  expect(h.turn).toBe(49);
  expect(h.inspect('docking',[line])).toBe('recent topic');
});

test('a real Linux bootloader story survives, retired lines cannot air', () => {
  const h = new StudioHistory();
  expect(h.inspect('linux', ['Which boot loader is Linux using on this machine?'])).toBeNull();
  for (const phrase of ['coffee ration','gain knob','offset of 78 seconds','seventy-eight second offset','78 offset','Line Nine','Live from the Omarchy Cruise!','SS Omarchy','Station NIX-1']) {
    expect(h.inspect('different', [phrase])).toBe('retired storyline or stock line');
  }
});

test('a studio voice failure never substitutes a different speaker', async () => {
  for (const voice of [...CORE_HUMAN_FEMALE_CAST, ...CORE_HUMAN_MALE_CAST].map(c=>c.voice).concat([FRED_VOICE_KEY,'am_eric'])) {
    expect(isHexTtsVoice(voice)).toBe(true);
    await expect(renderStudioVoice(voice, async () => { throw Error('HTTP 503'); })).rejects.toBeInstanceOf(VoiceUnavailableError);
  }
  await expect(renderStudioVoice(FRED_VOICE_KEY, async () => 0)).rejects.toBeInstanceOf(VoiceUnavailableError);
  expect(await renderStudioVoice('anna', async () => 4.5)).toBe(4.5);
});

test('studio uses distinct photographic prompts for consecutive stories', () => {
  const request = { segmentId:'110-talk', title:topic.title, sourceUrl:topic.sourceUrl };
  const prompt = buildDeterministicPrompt(request, env);
  expect(shouldScrapeSourceArt(request,env)).toBe(false);
  expect(prompt).toContain('35mm editorial photograph');
  expect(prompt).not.toBe(buildDeterministicPrompt({...request,segmentId:'112-talk'},env));
});

test('the studio yields to music with no fresh Linux material, including after votes', async () => {
  const h = new UniverseHarvester();
  const none = async () => null;
  let external = 0;
  const general = async () => { external++; return topic; };
  Object.assign(h, { ensureCooldownsLoaded:none, ensureDecksLoaded:none, loadOmarchyCatalog:none,
    nextOmarchyCatalogSegment:async()=>topic, newsHarvester:{nextLinuxTopic:none, nextRealNewsTopic:general},
    communityPulse:{nextDesktopChange:none}, omarchyNewsHarvester:{nextOmarchyNewsTopic:none},
    nextTopic:general, nextPortalRegistrySite:general, nextV8BSideTopic:general });
  for (const vote of [undefined,'omarchy','ai','nix'] as const)
    expect(await h.nextStudioTopic(0, () => false, vote)).toBeNull();
  expect(external).toBe(0);
});

test('an older merged change needs substance and cannot be sold as release news', () => {
  const row = { number:2, title:'Permit another option', merged_at:'2025-01-01T00:00:00Z',
    body:'The application used to request the output size before the display was ready. This change waits for the monitor settings before it asks for the position.' };
  const item = desktopChange('hyprwm/Hyprland',row)!;
  expect(item.sourceUrl).toBe('https://github.com/hyprwm/Hyprland/pull/2');
  expect(item.facts[0]).toContain('2025-01-01');
  expect(desktopChange('hyprwm/Hyprland',{...row,merged_at:null})).toBeNull();
  expect(desktopChange('hyprwm/Hyprland',{...row,body:'One line.'})).toBeNull();
  for (const title of ['Bump a library', 'build(deps): bump cachix/cachix-action from 17 to 18', 'build(deps-dev): Bump tooling']) {
    expect(desktopChange('ghostty-org/ghostty', { ...row, title })).toBeNull();
  }
  expect(desktopChange('ghostty-org/ghostty', { ...row, title: 'build(deps): fix missing Linux headers' })).not.toBeNull();
  expect(desktopChange('ollama/ollama',row)).toBeNull();
});

test('the journal migrates queued and aired scripts independent of title and host', async () => {
  const h = new StudioHistory();
  const line = 'Which panel uses the connector on the front edge?';
  await h.load('/var/empty/studio-history.json', [{id:'old',seq:4,type:'talk',sourceUrl:topic.sourceUrl,title:'Old',
    lines:[{name:'Test',text:line}]}]);
  expect(h.fresh({...topic,id:'other',sourceUrl:topic.sourceUrl+'/?tracking=1'})).toBe(false);
  expect(h.duplicateScript([line.toUpperCase()])).toBe(true);
  expect(h.inspect('new',['Two.',line])).toBe('recycled dialogue');
  expect(h.inspect('new',['A first try at a change.'])).toBeNull();
});

test('studio stories require an audible Linux connection and substantive Fred audio', () => {
  const fred = { voice:FRED_VOICE_KEY, text:'I would check the window rule first.' };
  const host = {voice:'anna', text:'What would Fred do on Omarchy?'};
  expect(studioConversation([host,fred],FRED_VOICE_KEY)).toContain('Fred');
  expect(studioConversation([fred,fred],FRED_VOICE_KEY)).toContain('Linux');
  expect(studioConversation([fred,host,{...fred,text:'Linux exposes the display settings.'}],FRED_VOICE_KEY)).toBeNull();
  expect(linuxSubject('A new cloud service for code review')).toBe(false);
  expect(linuxSubject('A Waybar module for audio control')).toBe(true);
});

test('the case study gate rejects invented setup steps, timing and numeric claims', () => {
  const change = {...topic, id:'linux-change:org/repo/123', facts:['Idle power dropped from 4.65 W to 4.39 W.']};
  expect(changeEvidence(change,'It dropped from 4.65 to 4.39 watts.')).toBeNull();
  expect(changeEvidence(change,'That saves nearly half a watt.')).toBe('derived measurement');
  expect(changeEvidence(change,'An improvement of 0.46 watts.')).toBe('unsupported number');
  expect(changeEvidence(change,'Omarchy users need to run the migration script.')).toBe('unsupported setup instructions');
  expect(changeEvidence(change,'The latest release fixes this.')).toBe('unverified release timing');
});
