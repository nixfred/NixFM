import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalBumperTrackKey,
  breakSeconds,
  nearbyBreaks,
  reserveMatches,
  resumeBreaks,
  computeBumperSeekStart,
  interleaveBumperTracks,
  loadOmarchyBumperTracks,
  pickNextNonRepeatingBumper,
  type SharedMusicHistoryEntry,
} from './omarchy-bumpers.ts';
import { bsideCoverId, isPermanentArtId } from './segment-art.ts';

describe('loadOmarchyBumperTracks (Sequential Countdown + B-Sides Bumper Catalog)', () => {
  test('indexes both clean Countdown tracks and clean B-Sides in strict sequential order and skips explicit tracks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-bumpers-'));
    const musicDir = join(dir, 'omarchy-music');
    const ch2Dir = join(dir, 'omarchy-ch2');
    try {
      await mkdir(musicDir, { recursive: true });
      await mkdir(join(ch2Dir, 'episodes'), { recursive: true });

      await writeFile(
        join(musicDir, 'playlist.json'),
        JSON.stringify({
          tracks: [
            { title: 'First Track', artist: 'Artist One', file: 'a.mp3' },
            { title: 'Second Track', artist: 'Artist Two', file: 'b.mp3' },
            { title: 'Explicit Track', artist: 'Artist Three', file: 'c.mp3', explicit: true },
          ],
        }),
      );
      await writeFile(join(musicDir, '01 First Track.mp3'), 'dummy');
      await writeFile(join(musicDir, '02 Second Track.mp3'), 'dummy');
      await writeFile(join(musicDir, '03 Explicit Track.mp3'), 'dummy');
      // Track #6 excluded by CH1_BUMPER_EXCLUDED_TRACK_NUMS
      await writeFile(join(musicDir, '06 Fucking Fork O Clock.mp3'), 'dummy');

      await writeFile(
        join(ch2Dir, 'bsides-manifest.json'),
        JSON.stringify({
          bsidesOrder: [1, 2, 3],
          tracks: [
            { bside: 1, title: 'Oh, David', artist: 'Latent Leak', explicit: false, episodeFile: 'episodes/bside-01.mp3', introDurationSec: 34.04 },
            { bside: 2, title: 'Explicit B-Side', artist: 'Tester', explicit: true, episodeFile: 'episodes/bside-02.mp3', introDurationSec: 25.0 },
            { bside: 3, title: 'O-MAR-CHY!', artist: 'Community', explicit: false, episodeFile: 'episodes/bside-03.mp3', introDurationSec: 25.08 },
          ],
        }),
      );
      await writeFile(join(ch2Dir, 'episodes/bside-01.mp3'), 'dummy');
      await writeFile(join(ch2Dir, 'episodes/bside-02.mp3'), 'dummy');
      await writeFile(join(ch2Dir, 'episodes/bside-03.mp3'), 'dummy');

      const tracks = await loadOmarchyBumperTracks(musicDir, ch2Dir);
      expect(tracks.map((t) => `${t.sourceCollection}:${t.title}`)).toEqual([
        'countdown:First Track',
        'countdown:Second Track',
        'bsides:Oh, David',
        'bsides:O-MAR-CHY!',
      ]);

      expect(tracks[0]!.songStartOffsetSec).toBe(0);
      expect(tracks[0]!.coverId).toBe('bumper-cover-01');
      expect(tracks[2]!.songStartOffsetSec).toBe(34.54);
      expect(tracks[2]!.coverId).toBe('bside-cover-01');
      expect(bsideCoverId(3)).toBe('bside-cover-03');
      expect(isPermanentArtId('bside-cover-03')).toBe(true);
      expect(isPermanentArtId('bumper-cover-01')).toBe(true);

      // Verify seek offset always starts AFTER spoken B-Side intro
      const seek = computeBumperSeekStart(tracks[2]!, 247.8, 12, () => 0);
      expect(seek).toBeGreaterThanOrEqual(34.54 + 25);
      expect(seek + 12).toBeLessThan(247.8);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('interleaveBumperTracks + pickNextNonRepeatingBumper eliminate artist streaks and bumper/buffer collisions across 97 plays', () => {
    // Simulate real cluster-heavy catalog (6x Daniel Brynych, 6x simoz, 3x Rex Suit, + 82 others)
    const raw: Array<{ coverId: string; title: string; artist: string; sourceCollection: 'countdown' | 'bsides' }> = [];
    for (let i = 1; i <= 6; i++) raw.push({ coverId: `db-${i}`, title: `DB ${i}`, artist: 'Daniel Brynych', sourceCollection: 'bsides' });
    for (let i = 1; i <= 6; i++) raw.push({ coverId: `sz-${i}`, title: `SZ ${i}`, artist: 'simoz', sourceCollection: 'bsides' });
    for (let i = 1; i <= 3; i++) raw.push({ coverId: `rx-${i}`, title: `RX ${i}`, artist: 'Rex Suit', sourceCollection: 'bsides' });
    for (let i = 1; i <= 31; i++) raw.push({ coverId: `cd-${i}`, title: `CD ${i}`, artist: `Countdown Artist ${i}`, sourceCollection: 'countdown' });
    for (let i = 1; i <= 51; i++) raw.push({ coverId: `bs-${i}`, title: `BS ${i}`, artist: `Bside Artist ${i}`, sourceCollection: 'bsides' });

    const interleaved = interleaveBumperTracks(raw);
    expect(interleaved).toHaveLength(97);
    // Zero consecutive same-artist tracks anywhere in the interleaved deck!
    for (let i = 1; i < interleaved.length; i++) {
      expect(interleaved[i]!.artist).not.toBe(interleaved[i - 1]!.artist);
    }

    // Simulate producer (12s bumper) + server (buffer-song) alternating against shared history
    const history: SharedMusicHistoryEntry[] = [];
    let bumperCur = 0;
    let bufferCur = 48;
    const seenInFirst63 = new Set<string>();
    for (let turn = 0; turn < 63; turn++) {
      const isBuffer = turn % 4 === 3;
      const picked = pickNextNonRepeatingBumper(interleaved, isBuffer ? bufferCur : bumperCur, history);
      if (isBuffer) bufferCur = picked.nextCursor;
      else bumperCur = picked.nextCursor;
      const key = canonicalBumperTrackKey(picked.track);
      expect(seenInFirst63.has(key)).toBe(false);
      seenInFirst63.add(key);
      if (history.length > 0) {
        expect(picked.track.artist).not.toBe(history[history.length - 1]!.artist);
      }
      history.push({ key, title: picked.track.title, artist: picked.track.artist, lane: isBuffer ? 'buffer' : 'bumper', at: '' });
    }
    expect(seenInFirst63.size).toBe(63);
  });
});
const catalogue = Array.from({length:97}, (_, i) => ({
  title: 'Recording ' + i, artist: 'Band ' + i % 9, coverId: 'cover-' + i, order:i,
  file:String(i), fullPath:String(i), songStartOffsetSec:0, sourceCollection:'countdown' as const,
}));

test('short breaks play every eligible recording before wrapping even across restarts', () => {
  let state = {cursor:0, order:[] as string[], seq:0};
  const played = [];
  for (let seq = 1; seq <= 291; seq++) {
    const {tracks,cursor} = resumeBreaks(catalogue, state, []);
    expect(cursor).toBe((seq - 1) % 97);
    played.push(tracks[cursor]!.coverId);
    state = {seq, cursor:(cursor + 1) % tracks.length, order:tracks.map(canonicalBumperTrackKey)};
  }
  for (let i = 0; i <= 194; i++) expect(new Set(played.slice(i,i+97)).size).toBe(97);
});

test('short break recovery ignores full songs and advances past an interrupted index write', () => {
  const event = (i:number, seq:number) => ({seq,id:seq+'-bumper-123',title:'Recording '+i+' — Band '+i%9});
  const previous = [event(0,10),event(1,11), {...event(2,12),id:'buffer-song-123'}];
  const {tracks,cursor} = resumeBreaks(catalogue, {cursor:2}, previous);
  const order = tracks.map(canonicalBumperTrackKey);
  expect(order.slice(0,2)).toEqual(['cover-0','cover-1']);
  const saved = {cursor,seq:11,order};
  expect(resumeBreaks(catalogue,saved,previous).cursor).toBe(2);
  expect(resumeBreaks(catalogue,saved,[...previous,event(tracks[2]!.order,13)]).cursor).toBe(3);
  const changed = resumeBreaks(catalogue.slice(1),saved,previous);
  expect(changed.tracks).toHaveLength(96);
  expect(changed.tracks[changed.cursor]!.coverId).not.toBe('cover-1');
  for (const seconds of [0,8,10,12,24,NaN]) {
    expect(breakSeconds(seconds)).toBeGreaterThanOrEqual(8);
    expect(breakSeconds(seconds)).toBeLessThanOrEqual(12);
  }
});

test('a reserve pick cannot collide with nearby breaks even when all other songs are in history', () => {
  const order = catalogue.map(canonicalBumperTrackKey);
  const recent = catalogue.map(t => ({key:t.coverId,artist:t.artist}));
  for (let cursor=0; cursor<order.length; cursor++) {
    const protectedKeys = nearbyBreaks({order,cursor});
    expect(protectedKeys.size).toBe(32);
    expect(protectedKeys.has(order[cursor]!)).toBe(true);
    expect(protectedKeys.has(order[(cursor+96)%97]!)).toBe(true);
    for (const history of [[],recent]) {
      const result = pickNextNonRepeatingBumper(catalogue,cursor,history,{protectedKeys,noRepeatWindow:96});
      expect(protectedKeys.has(result.track.coverId)).toBe(false);
    }
  }
});

test('a stale prefetched reserve holds the same break across its talk handoff', () => {
  const track = catalogue[0]!;
  const title = track.title + ' — ' + track.artist;
  expect(reserveMatches(track,{segment:{id:'buffer-song-10',title}})).toBe(true);
  expect(reserveMatches(track,{segment:{id:'1-talk-11',title:'Linux'},precedingReserve:title})).toBe(true);
  expect(reserveMatches(track,{segment:{id:'2-talk-12',title:'Omarchy'}})).toBe(false);
  expect(reserveMatches({...track,artist:'Other'}, {precedingReserve:title})).toBe(false);
});
