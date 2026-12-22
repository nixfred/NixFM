import { describe, expect, test } from 'bun:test';
import {
  computeTurnTransitionSec,
  programMeter,
  renderProgramMaster,
  getHostBoothEqFilter,
  planBroadcastMixTimeline,
  type MixTurnCandidate,
} from './studio-mix.ts';

describe('Studio voice mixing (per-host EQ + natural micro-overlaps)', () => {
  test('applies tailored level-neutral booth EQ curves by host voice family', () => {
    const pan = 'pan=stereo|c0=0.55*c0|c1=0.45*c0';
    expect(getHostBoothEqFilter('anna', pan)).toContain('equalizer=f=5200:t=q:w=1.8:g=-1.8');
    expect(getHostBoothEqFilter('stuart_bell', pan)).toContain('highpass=f=85');
    expect(getHostBoothEqFilter('am_eric', pan)).toContain('equalizer=f=3100:t=q:w=1.5:g=1.1');
    expect(getHostBoothEqFilter('atl_tasha', pan)).toContain('lowpass=f=10500');
    expect(getHostBoothEqFilter('cruise_tokyo_m', pan)).toContain('equalizer=f=5200:t=q:w=1.6:g=-2.6');
    expect(getHostBoothEqFilter('cruise_tokyo_m', pan)).toContain(pan);
    expect(getHostBoothEqFilter('fred_elevenlabs', pan)).toBe(pan);
  });

  test('triggers crisp micro-overlaps on cross-speaker interruptions and jump-ins without stepping on callers or SFX', () => {
    const prev: MixTurnCandidate = {
      kind: 'turn',
      speaker: 'host1',
      text: 'I swear that Proxmox switch was completely stable until...',
      durationSec: 4.2,
    };
    const interrupt: MixTurnCandidate = {
      kind: 'turn',
      speaker: 'host2',
      text: 'Hold on! You literally pulled the fiber patch cable!',
      durationSec: 3.1,
    };
    const jumpIn: MixTurnCandidate = {
      kind: 'turn',
      speaker: 'host1',
      text: 'Wait, check the port logs before you accuse me.',
      durationSec: 2.8,
    };
    const caller: MixTurnCandidate = {
      kind: 'rawAudio',
      speaker: 'caller',
      text: 'Hey guys calling from Austin.',
      durationSec: 5.0,
    };
    const sfx: MixTurnCandidate = { kind: 'sfx', durationSec: 0.9 };

    expect(computeTurnTransitionSec(prev, interrupt)).toBe(-0.13);
    expect(computeTurnTransitionSec(interrupt, jumpIn)).toBe(-0.095);
    // Never overlap caller audio, SFX, or same speaker
    expect(computeTurnTransitionSec(caller, jumpIn)).toBe(0.22);
    expect(computeTurnTransitionSec(prev, sfx)).toBe(0.11);
    expect(computeTurnTransitionSec(prev, { ...jumpIn, speaker: 'host1' })).toBeGreaterThan(0);
    // Never overlap ultra-short (<1.4s) turns
    expect(computeTurnTransitionSec({ ...prev, durationSec: 0.9 }, interrupt)).toBeGreaterThan(0);
  });

  test('planBroadcastMixTimeline produces accurate monotonic start/end timestamps with overlaps', () => {
    const items: MixTurnCandidate[] = [
      { kind: 'turn', speaker: 'host1', text: 'First point about Wayland compositors.', durationSec: 3.0 },
      { kind: 'turn', speaker: 'host2', text: 'Wait, hold on, let me jump in right there!', durationSec: 2.5 },
      { kind: 'sfx', durationSec: 0.8 },
      { kind: 'turn', speaker: 'host1', text: 'Fair enough, let us check the benchmark numbers.', durationSec: 3.2 },
    ];
    const { placements, totalDurationSec } = planBroadcastMixTimeline(items);
    expect(placements.length).toBe(4);
    expect(placements[0]!.startSec).toBe(0);
    expect(placements[0]!.endSec).toBe(3);
    // Turn 2 starts 95ms before turn 1 ends (natural jump-in overlap!)
    expect(placements[1]!.startSec).toBe(2.905);
    expect(placements[1]!.endSec).toBe(5.405);
    // SFX follows with clean 110ms buffer
    expect(placements[2]!.startSec).toBe(5.515);
    expect(totalDurationSec).toBe(placements[3]!.endSec);
  });
});

test('decoded programme loudness is rechecked with a bounded correction from source',async () => {
  const summary = (l:number,p:number) => ({code:0,stderr:'I: '+l+' LUFS\nPeak: '+p+' dBFS'});
  const readings = [summary(-17.4,-1.9),summary(-16.1,-1.8)];
  const renders:string[] = [];
  await renderProgramMaster('sample.mp3', async()=>readings.shift()!,async post=>{ renders.push(post); },true);
  expect(renders[0]).toBe('');
  expect(renders[1]).toContain('volume=1.40dB,alimiter=');
  expect(readings).toHaveLength(0);
  expect(() => programMeter('I: -70.0 LUFS\nPeak: -inf dBFS')).toThrow();
  await expect(renderProgramMaster('bad.mp3',async()=>summary(-16,0.2),async()=>{},true)).rejects.toThrow();
});
