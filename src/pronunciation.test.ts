import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanDisplay,
  listStudioPronunciationOverrides,
  prepareForTts,
  pronounceFredDjScript,
  pronounceNixForSpeech,
  resetStudioOverrideCache,
  saveStudioPronunciationOverride,
  stripStageDirections,
} from './pronunciation.ts';

describe('Broadcast "live" homograph elimination across all voices including Larry (am_eric)', () => {
  test('never sends raw "live" or broken "lyve"/"livz" to Larry (am_eric) or other PocketTTS voices', () => {
    const cases: Array<[string, string]> = [
      ["We're live from Atlanta right now", "We're on the air from Atlanta right now."],
      ['We are live on air tonight', 'We are on the air tonight.'],
      ['plus a live community pulse', 'plus an active community pulse.'],
      ['before they turn into live radio', 'before they turn into on-air radio.'],
      ['they will answer live!', 'they will answer on the air!'],
      ['You can ask Larry live', 'You can ask Larry on the air.'],
      ['call in live right now', 'call in on the air right now.'],
      ['tuned in live from Austin', 'tuned in on the air from Austin.'],
      ["I'm correcting it live!", "I'm correcting it in real time!"],
      ["what's happening live.", "what's happening in real time."],
      ['NixNet runs live every day', 'Nicks Net runs in real time every day.'],
      ['Fred is live', 'Fred is on the air.'],
      ['going live now', 'going on the air now.'],
      ['live data feed and live audio streams', 'real-time data feed and real-time audio streams.'],
      ['a live FM podcast', 'an on-air FM podcast.'],
      ['both live and working', 'both active and working.'],
    ];

    for (const voice of ['am_eric', 'alba', 'jean', 'stuart_bell']) {
      for (const [input, expected] of cases) {
        const out = prepareForTts(input, voice);
        expect(out).toBe(expected);
        expect(out).not.toMatch(/\b(?:live|lyve|livz)\b/i);
      }
    }
  });

  test('preserves genuine /lɪv/ verb uses like "live long and prosper" and "people who live inside"', () => {
    const verbs = [
      'to live long and prosper',
      'useful for people who live inside that environment',
      'they live in Atlanta',
      'we live in a wild world',
      'you can live without it',
    ];
    for (const voice of ['am_eric', 'jean']) {
      for (const line of verbs) {
        const out = prepareForTts(line, voice);
        expect(out).toMatch(/\blive\b/i);
        expect(out).not.toMatch(/\blyve\b/i);
      }
    }
  });

  test('pronounces repos and monorepos as "reepoes" (never "reepoz" / "repause")', () => {
    for (const voice of ['am_eric', 'anna', 'jean']) {
      expect(prepareForTts('Fred maintains 200 public repos and two monorepos on GitHub', voice)).toBe(
        'Fred maintains 200 public reepoes and two mono reepoes on GitHub.',
      );
    }
  });

  test('spells out API and APIs regardless of casing (never "Apeee")', () => {
    for (const voice of ['fantine', 'vera', 'am_eric']) {
      expect(prepareForTts('OpenAI-compatible api and REST APIs', voice)).toBe(
        'OpenAI-compatible A P I and Rest A P eyes.',
      );
    }
  });

  test('strips acting stage directions like (giggles), (excitedly), *chuckles* and turns leading laughs into natural Haha/Heh', () => {
    const giggleLine = '(giggles) Dev bait? That’s like calling a fish sandwich "fishy" - but way more honest.';
    expect(cleanDisplay(giggleLine)).toBe('Haha, Dev bait? That’s like calling a fish sandwich "fishy" - but way more honest.');
    expect(prepareForTts(giggleLine, 'am_eric')).not.toMatch(/giggle/i);
    expect(prepareForTts(giggleLine, 'am_eric')).toMatch(/^Haha, Dev bait\?/);

    const excitedLine = "(excitedly) It's shameless mutual benefit! You paste your GitHub link, hit submit - and boom. We do the rest.";
    expect(cleanDisplay(excitedLine)).toBe("It's shameless mutual benefit! You paste your GitHub link, hit submit - and boom. We do the rest.");
    expect(prepareForTts(excitedLine, 'am_eric')).not.toMatch(/excitedly/i);

    // Excited cue on a flat sentence promotes opening sentence to exclamation for lively PocketTTS delivery
    expect(stripStageDirections('(excitedly) We just shipped the new radio engine. Check it out.')).toBe(
      'We just shipped the new radio engine! Check it out.',
    );

    // Asterisk and bracket stage directions + arbitrary -ly adverb directions are stripped
    expect(cleanDisplay('*chuckles* (sarcastically) Sure, [leans in] that will totally compile on the first try.')).toBe(
      'Heh, Sure, that will totally compile on the first try.',
    );

    // Legitimate non-stage parentheticals stay intact
    expect(cleanDisplay('Check out NixFM (nixfred.cloud) for Omarchy Radio (Part 1 of 12).')).toBe(
      'Check out NixFM (nixfred.cloud) for Omarchy Radio (Part 1 of 12).',
    );
  });

  test('pronounces host name Devon as "Devin" (quick dev-in, never "Dee-von") while display stays Devon', () => {
    expect(cleanDisplay("Devon and Devon's Proxmox rack")).toBe("Devon and Devon's Proxmox rack");
    for (const voice of ['am_eric', 'vera', 'paul']) {
      expect(prepareForTts("Devon and Devon's Proxmox rack", voice)).toBe("Devin and Devin's Proxmox rack.");
    }
  });

  test('pronounces RAM as the word "ram" (like battering ram, never letter-by-letter R-A-M) along with VRAM and zram', () => {
    expect(cleanDisplay('48 GB of RAM, 80 GB VRAM, and 16 GB zram')).toBe('48 GB of RAM, 80 GB VRAM, and 16 GB zram');
    for (const voice of ['am_eric', 'devon', 'vera', 'stuart_bell']) {
      const out = prepareForTts('48 GB of RAM, 80 GB VRAM, and 16 GB zram on GRUB RAID', voice);
      expect(out).toBe('48 gigabytes of ram, 80 gigabytes V ram, and 16 gigabytes Z ram on grub raid.');
      expect(out).not.toMatch(/\bRAM\b/);
    }
  });

  test('pronounces sweat/sweating/sweaty with short /ɛ/ ("swetting", never "sweeting") while display stays sweating', () => {
    expect(cleanDisplay('No sweat, Stuart is sweating over Omarchy v4.6.0-rc3')).toBe(
      'No sweat, Stuart is sweating over Omarchy v4.6.0-rc3',
    );
    const spoken = prepareForTts('No sweat, Stuart is sweating bullets and getting sweaty on Omarchy v4.6.0-rc3', 'am_eric');
    expect(spoken).toContain('No swet');
    expect(spoken).toContain('swetting');
    expect(spoken).toContain('swetty');
    expect(spoken).toContain('4 point 6 R C 3');
    expect(spoken).not.toMatch(/\bsweat/i);
  });

  test('pronounces "nah" / "nahh" as open "naah" (rhyming with "blah", never all-caps N-A-A) while display stays "nah" and names stay untouched', () => {
    expect(cleanDisplay('Nah, skip that. Wait, NAH! Ask Hannah, Jonah, and Savannah.')).toBe(
      'Nah, skip that. Wait, NAH! Ask Hannah, Jonah, and Savannah.',
    );
    for (const voice of ['am_eric', 'paul', 'anna', 'cosette', 'stuart_bell']) {
      const spoken = prepareForTts('Nah, skip that. Wait, NAH! And nahh, ask Hannah, Jonah, and Savannah.', voice);
      expect(spoken).toBe('naah, skip that. Wait, naah! And naah, ask Hannah, Jonah, and Savannah.');
      expect(spoken).not.toMatch(/\bnah\b/i);
      expect(spoken).not.toMatch(/\bNAA\b/);
    }
  });

  test('handles newly audited PocketTTS traps (kHz, psql, EQ, DST, MTU, IEEE, tailscale0, rav3ndust, pwned) and algorithmic fallbacks (rc3, Q4_K_M, camelCase, snake_case, *ctl)', () => {
    const out1 = prepareForTts('Check kHz EQ and DSP over MTU on IEEE with psql and SQLite', 'am_eric');
    expect(out1).toBe('Check kilohertz E Q and D S P over M T U on I triple E with P sequel and sequel light.');

    const out2 = prepareForTts('Bind tailscale0 and eth0 on rc3 with Q4_K_M and Q80 quant', 'anna');
    expect(out2).toBe('Bind Tail scale zero and eth zero on R C 3 with Q 4 K M and Q 8 zero quant.');

    const out3 = prepareForTts('rav3ndust and P3N73S7 pwned strictNullChecks via prewarmSfxCache and virtctl plus foo_bar_baz', 'am_eric');
    expect(out3).toBe('raven dust and pen test poaned strict null checks via prewarm S F X cash and virt control plus foo bar baz.');

    // Known brand CamelCase stays intact & underscore lexicon rules now fire before snake_case cleanup
    expect(prepareForTts('OpenAI on macOS and iPhone via wpa_supplicant', 'am_eric')).toBe(
      'OpenAI on mac O S and eye phone via W P A supplicant.',
    );
  });

  test('completely drops standalone stage-direction turns like "sighs dramatically" and "*eyes narrowing*" so hosts never speak stage directions aloud', () => {
    expect(cleanDisplay('*sighs dramatically*')).toBe('');
    expect(cleanDisplay('sighs dramatically')).toBe('');
    expect(cleanDisplay('eyes narrowing')).toBe('');
    expect(cleanDisplay('*eyes narrowing*')).toBe('');
    expect(cleanDisplay('Dramatically.')).toBe('');
    expect(cleanDisplay('(sighs dramatically) Wait, hold on — did you hear Marcus?')).toBe(
      'Wait, hold on - did you hear Marcus?',
    );
  });

  test('pronounces tech "IT" / "I.T." as "I T" while preserving shouted pronoun "IT" and Italy "Milan, IT"', () => {
    expect(prepareForTts('Call your IT department and your IT admin right now', 'am_eric')).toBe(
      'Call your I T department and your I T admin right now.',
    );
    expect(prepareForTts('He worked in IT for years, doing real IT and enterprise IT, plus I.T. support.', 'am_eric')).toBe(
      'He worked in I T for years, doing real I T and enterprise I T, plus I T support.',
    );
    // Shouted pronoun "IT" stays pronoun "It"/"it" (never "I T" and never "Italy")
    const shout = prepareForTts("DAMN IT! YOU DON'T GET IT! IT'S BROKEN!", 'am_eric');
    expect(shout).not.toContain('I T');
    expect(shout).not.toContain('Italy');
    // Country code Milan, IT still expands to Italy
    expect(prepareForTts('Shoutout to Milan, IT!', 'am_eric')).toBe('Shoutout to Milan, Italy!');
    // Newly expanded tech lexicon entries
    const tech = prepareForTts('Check the EULA on RGMS over RPKI with iSCSI, iDRAC, LUKS, NVENC, TTFB, Cat6a, and WYSIWYG on Lobste.rs', 'am_eric');
    expect(tech).toContain('you la');
    expect(tech).toContain('R G M S');
    expect(tech).toContain('R P K I');
    expect(tech).toContain('eye scuzzy');
    expect(tech).toContain('eye drack');
    expect(tech).toContain('lucks');
    expect(tech).toContain('N venk');
    expect(tech).toContain('T T F B');
    expect(tech).toContain('cat six A');
    expect(tech).toContain('wizzy wig');
    expect(tech).toContain('lobsters');
  });

  test('pronounces JSON and JSONL as "jay sawn" / "jay sawn L" (never "jayson"/"Jason") while preserving the name Jason', () => {
    expect(cleanDisplay('Jason parsed the JSON and json configs into a JSONL log.')).toBe(
      'Jason parsed the JSON and json configs into a JSONL log.',
    );
    for (const voice of ['am_eric', 'alba', 'jean']) {
      const spoken = prepareForTts('Jason parsed the JSON and json configs into a JSONL log.', voice);
      expect(spoken).toBe('Jason parsed the jay sawn and jay sawn configs into a jay sawn L log.');
      expect(spoken).not.toMatch(/\bjayson\b/i);
    }
  });

  test('2026-12-12 Whisper audit fixes: spells XLR, IPP, IPC, PCL, PS, CH 01/02, Qwen4 cleanly and softens ugh', () => {
    const line = prepareForTts(
      'Ugh, the XLR mic and IPC socket on CH 01 beat IPP and PCL printers while Qwen4 runs PS scripts.',
      'anna',
    );
    expect(line).toContain('X L R');
    expect(line).toContain('I P C');
    expect(line).toContain('Channel 1');
    expect(line).toContain('I P P');
    expect(line).toContain('P C L');
    expect(line).toContain('Kwen 4');
    expect(line).toContain('P S');
    expect(line).toContain('uhh');
    expect(line).not.toMatch(/\b(?:Xlr|Ipp|Ipc|Pcl|Ps|uhg)\b/);
    const camel = prepareForTts('Check endSec and queuedLeadSec cleanly.', 'anna');
    expect(camel).toContain('end seconds');
    expect(camel).toContain('queued leed seconds');
  });

  test('Say-It-Like-Fred studio overrides hot-reload into prepareForTts and outrank lexicon/ALL-CAPS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nixfm-pron-override-'));
    const prevDir = process.env.NIXFM_STATE_DIR;
    try {
      process.env.NIXFM_STATE_DIR = dir;
      resetStudioOverrideCache();
      expect(listStudioPronunciationOverrides(dir)).toEqual([]);

      const saved = saveStudioPronunciationOverride(dir, 'ZELLIJ', 'zel lidj');
      expect(saved.totalOverrides).toBe(1);
      expect(listStudioPronunciationOverrides(dir)[0]?.spoken).toBe('zel lidj');

      // Override takes effect immediately without restart and wins over ALL-CAPS normalization
      expect(prepareForTts('Fred runs ZELLIJ and zellij on hex.', 'am_eric')).toBe(
        'Fred runs zel lidj and zel lidj on hex.',
      );

      // Updating the same term replaces rather than duplicating
      const updated = saveStudioPronunciationOverride(dir, 'zellij', 'zel ledge');
      expect(updated.totalOverrides).toBe(1);
      expect(prepareForTts('Open ZELLIJ now.', 'am_eric')).toBe('Open zel ledge now.');

      saveStudioPronunciationOverride(dir, 'Omarchy', 'Omachee');
      expect(prepareForTts('Omarchy!', 'fred_elevenlabs')).toBe('Omachee!');
    } finally {
      if (prevDir === undefined) delete process.env.NIXFM_STATE_DIR;
      else process.env.NIXFM_STATE_DIR = prevDir;
      resetStudioOverrideCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('disambiguates "read" homograph (/riːd/ -> "reed" vs /rɛd/ past tense -> "read") across real NIX/FM lines while keeping display clean', () => {
    const shouldBeReed: Array<[string, RegExp]> = [
      ['Click the graphic to read the full breakdown.', /\bto reed the full breakdown\b/],
      ['We will read your actual README and commits.', /\bwill reed your actual reed me\b/],
      ["Larry and a co-host will actually read your README.", /\bwill actually reed\b/],
      ["I'll never actually read them.", /\bnever actually reed them\b/],
      ["Documentation is bloat for people who can't read assembly.", /\bcan't reed assembly\b/],
      ['Click the graphic to open the link and read the code.', /\band reed the code\b/],
      ['Tap the session, read what it needs, and confirm.', /, reed what it needs/],
      ['Or just read the text like a normal person.', /\bor just reed the text\b/i],
      ['Just make sure you read the changelog.', /\byou reed the changelog\b/],
      ['While Larry and a co-host read your actual README.', /\band a co-host reed your\b/],
      ['While a studio co-host and I read your actual README.', /\band I reed your\b/],
      ['Never touch production with a read-only replica.', /\breed-only replica\b/],
      ['It handles read-heavy workloads much better.', /\breed-heavy workloads\b/],
      ['Check your memory read/write speeds.', /\breed and write speeds\b/],
      ["It's read-only and zero-hype.", /\breed-only\b/],
      ["It's a fascinating read for builders.", /\bfascinating reed\b/],
      ['That is a mandatory read.', /\bmandatory reed\b/],
      ['Did you read the paper?', /\bDid you reed the paper\?/],
      ['Read the manual before deploying.', /^Reed the manual/],
      ['I read Hacker News every morning.', /\bI reed Hacker News every morning\b/],
    ];
    for (const [input, pattern] of shouldBeReed) {
      expect(cleanDisplay(input)).toMatch(/\bread\b/i);
      const spoken = prepareForTts(input, 'am_eric');
      expect(spoken).toMatch(pattern);
    }

    const shouldStayRead = [
      'I just read this piece on Hacker News.',
      "Like a librarian who has read every single one of Fred's repos.",
      "It's being audited, not just read.",
      'I have already read that article.',
      'Have you read the spec yet?',
      'Fred read the logs yesterday.',
      'He read the error message twice.',
      'The report was read on air.',
      'Mark it as read.',
      'She is very well-read on distributed systems.',
      'I read that post earlier today.',
    ];
    for (const input of shouldStayRead) {
      const spoken = prepareForTts(input, 'am_eric');
      expect(spoken).toMatch(/\bread\b/i);
      expect(spoken).not.toMatch(/\breed\b/i);
    }
  });

  test('2026-12-14 top-to-bottom tech-speak audit: rates, filenames, ALL-CAPS acronyms, snake_case lexicon, homographs (lead/bass/tear/sake), and cruise ports', () => {
    const out1 = prepareForTts(
      'Check tok/s, req/s, GB/s, H.264, HEVC, VAAPI, AV1, HTML5, CSS3, nmcli, RAIDZ, RTT, TZ, DJ, HN, ISO, QR, DAC, ADC, DRM, and 37signals.',
      'am_eric',
    );
    expect(out1).toContain('tokens per second');
    expect(out1).toContain('requests per second');
    expect(out1).toContain('gigabytes per second');
    expect(out1).toContain('H two sixty four');
    expect(out1).toContain('H E V C');
    expect(out1).toContain('V A A P I');
    expect(out1).toContain('A V one');
    expect(out1).toContain('H T M L five');
    expect(out1).toContain('C S S three');
    expect(out1).toContain('N M C L I');
    expect(out1).toContain('raid Z');
    expect(out1).toContain('R T T');
    expect(out1).toContain('T Z');
    expect(out1).toContain('D J');
    expect(out1).toContain('H N');
    expect(out1).toContain('eye so');
    expect(out1).toContain('Q R');
    expect(out1).toContain('dack');
    expect(out1).toContain('A D C');
    expect(out1).toContain('D R M');
    expect(out1).toContain('thirty seven signals');

    // Filenames, version tags, snake_case lexicon re-application, Apple OS names
    const out2 = prepareForTts(
      'Edit AGENTS.md, radio.liq, and omarchy_tableau on iOS, iPadOS, vSphere, v8, and B2.',
      'am_eric',
    );
    expect(out2).toContain('Agents dot M D');
    expect(out2).toContain('radio dot lick');
    expect(out2).toContain('omartchi tableau');
    expect(out2).toContain('eye O S');
    expect(out2).toContain('eye pad O S');
    expect(out2).toContain('V sphere');
    expect(out2).toContain('V 8');
    expect(out2).toContain('B 2');

    // Homographs: lead (/liːd/ vs metal), bass (/beɪs/), tear (/tɛər/), drink sake vs "for God's sake"
    expect(prepareForTts('Check queuedLeadSec, lead time, and tech lead vs a lead pipe.', 'am_eric')).toBe(
      'Check queued leed seconds, leed time, and tech leed vs a lead pipe.',
    );
    expect(prepareForTts('Wait for the heavy bass drop and bass line during the tear down.', 'am_eric')).toBe(
      'Wait for the heavy base drop and base line during the tare down.',
    );
    expect(prepareForTts("Sipping warm sake in Akihabara, for God's sake!", 'am_eric')).toBe(
      "Sipping warm sah key in Ah-kee-ha-bah-ra, for God's sake!",
    );
    expect(prepareForTts('Sailing from Cozumel and Reykjavik to Santorini and Copacabana with caipirinhas on the lido deck.', 'am_eric'))
      .toContain('Coz-oo-mel');

    // Wi-Fi / WiFi / WIFI must stay "Wi-Fi" (never lowercase "wi fi" which makes fantine say "wifey"!)
    expect(prepareForTts('The ship Wi-Fi, WiFi, wifi, and WIFI captive portal is down.', 'fantine')).toBe(
      'The ship Wi-Fi, Wi-Fi, Wi-Fi, and Wi-Fi captive portal is down.',
    );
  });

  test('2026-12-14 cruise cities, landmarks, times, and time zones pronounce cleanly for BOTH PocketTTS and Fred ElevenLabs v4', () => {
    // PocketTTS hosts get smooth hyphenated phonetics + trap fixes
    const pocketCities = prepareForTts(
      'Sailing from Miami, USA to Nassau, Cozumel, Cartagena, Rio de Janeiro, Lisbon LX Factory, Barcelona Poblenou 22@, Amalfi, Santorini Oia and Fira, Reykjavik Hallgrimskirkja, Tokyo Golden Gai, and Sydney Circular Quay with Melbourne flat whites and conch fritters.',
      'fantine',
    );
    expect(pocketCities).toContain('Miami, U S A');
    expect(pocketCities).toContain('Nah-saw');
    expect(pocketCities).toContain('Coz-oo-mel');
    expect(pocketCities).toContain('Car-ta-hay-na');
    expect(pocketCities).toContain('Ree-oh deh zha-nair-oh');
    expect(pocketCities).toContain('L X Factory');
    expect(pocketCities).toContain('Poh-bleh-noh twenty two at');
    expect(pocketCities).toContain('Amalfi'); // never broken "ah mahl fee" -> "R. Marfi"!
    expect(pocketCities).toContain('Santorini Eeya and Fee-rah');
    expect(pocketCities).toContain('Rayk-ya-veek Hall-grims-keer-kah');
    expect(pocketCities).toContain('Golden Guy');
    expect(pocketCities).toContain('Circular Key');
    expect(pocketCities).toContain('Melburn');
    expect(pocketCities).toContain('conk fritters');

    // Fred (ElevenLabs v4) keeps native fluent spellings for world cities ElevenLabs nails,
    // while STILL fixing genuine pronunciation traps (Circular Quay, Oia, USA, LX Factory, Nassau, Cartagena, Reykjavik, Melbourne)
    const fredCities = prepareForTts(
      'Live from Miami, USA, Cozumel, Cartagena, Rio de Janeiro, Oia on Santorini, Reykjavik, Yokohama, and Sydney Circular Quay.',
      'fred_elevenlabs',
      { preserveLive: true },
    );
    expect(fredCities).toContain('Live from Miami, U S A');
    expect(fredCities).toContain('Cozumel');
    expect(fredCities).toContain('Car-ta-hay-na');
    expect(fredCities).toContain('Rio de Janeiro');
    expect(fredCities).toContain('Eeya on Santorini');
    expect(fredCities).toContain('Rayk-ya-veek');
    expect(fredCities).toContain('Yokohama');
    expect(fredCities).toContain('Circular Key');

    // Broadcast clock times & time zones expand cleanly (never PocketTTS "6.05 AMS" or raw "GMT+11"!)
    const clockLine = prepareForTts(
      'It is 6:05 AM EST in Miami, 10:00 PM AEDT in Sydney, 11:30 AM GMT+0 in Reykjavik, 8:45 PM GMT+9 in Tokyo, 3 PM ET on X Spaces, and check CT 131 AST parsing.',
      'fantine',
    );
    expect(clockLine).toContain('six oh five A M Eastern Standard Time');
    expect(clockLine).toContain('ten P M Australian Eastern Daylight Time');
    expect(clockLine).toContain('eleven thirty A M Greenwich Mean Time');
    expect(clockLine).toContain('eight forty five P M G M T plus nine');
    expect(clockLine).toContain('three P M Eastern Time');
    // Tech acronyms (Proxmox CT 131, AST) must NOT be corrupted outside clock context!
    expect(clockLine).not.toContain('Central Time 131');
    expect(clockLine).not.toContain('Atlantic Standard Time parsing');
  });

  test('Nix sounds like Nicks across voices, while names and links stay intact on screen', () => {
    const line = 'Fred Nix on NIX/FM at NixFM.com with @nixfred.';
    expect(cleanDisplay(line)).toBe(line);
    for (const voice of ['am_eric', 'cruise_tokyo_f', 'fred_elevenlabs']) {
      for (const brand of ['NIX/FM', 'NixFM', 'Nix FM', 'Nix-FM', 'NIX F M', 'N.I.X. FM', 'Nikes FM', 'Nicks F M']) {
        expect(prepareForTts(brand, voice)).toBe('Nicks F M.');
      }
      expect(prepareForTts(line, voice)).toContain('Fred Nicks on Nicks F M at Nicks F M dot com');
      expect(prepareForTts('NIX-DEEP 1 and NixOS', voice)).toContain('Nicks O S');
      expect(prepareForTts('nixfred.com', voice).toLowerCase()).toBe('nicks fred dot com.');
    }
    const other = "Nike's shoes, Nikes, Nixon, Unix, Phoenix and Nixie tubes.";
    expect(pronounceNixForSpeech(other)).toBe(other);
  });

  test('spoken project names retain the short vowel in handles, paths and hostnames', () => {
    for (const voice of ['am_eric', 'fred_elevenlabs']) {
      expect(prepareForTts('nixville.nixfred.com', voice).toLowerCase()).toBe('nicks ville dot nicks fred dot com.');
      expect(prepareForTts('nixfred/nixbash', voice).toLowerCase()).toContain('nicks bash');
      expect(prepareForTts('Nixville and NixCore', voice)).toBe('Nicks ville and Nicks Core.');
    }
    expect(pronounceNixForSpeech('NixStation, NixDeep and NixNet')).toBe('Nicks Station, Nicks Deep and Nicks Net');
  });

  test('Nixfred says Oh-ma-che in words and URLs without changing captions or related names', () => {
    const line = 'Omarchy, Infomarchy and Sonomarchy at omarchy.nixfred.com!';
    expect(cleanDisplay(line)).toBe(line);
    expect(prepareForTts(line, 'fred_elevenlabs')).toBe(
      'Oh-ma-che, infomartchi and sonomartchi at Oh-ma-che dot Nicks fred dot com!',
    );
  });

  test('Channel 2 voice input retains performance cues and leaves captions alone', () => {
    expect(pronounceFredDjScript("[excited] I'm nixfred on NIX F M!")).toBe("[excited] I'm Nicks Fred on Nicks F M!");
    expect(pronounceFredDjScript('radio dot nixfred dot com')).toBe('Nicks F M dot com');
    expect(pronounceFredDjScript('Omarchy, Omachee, Oh-MAH-chee!')).toBe('Oh-ma-che, Oh-ma-che, Oh-ma-che!');
    for (const file of ['omarchy-ch2-scripts.json', 'omarchy-ch2-bsides-scripts.json']) {
      const data = JSON.parse(readFileSync(join(import.meta.dir, '../data', file), 'utf8'));
      for (const part of [data.opener, ...data.sweepers, ...data.tracks]) {
        const spoken = pronounceFredDjScript(part.ttsText);
        expect(spoken).not.toMatch(/\bnix(?:fred|fm)?\b/i);
        expect(spoken).not.toMatch(/\b(?:omarchy|omachee|oh-mah-chee)\b/i);
        expect(pronounceFredDjScript(spoken)).toBe(spoken);
        expect(spoken.match(/\[[^\]]+\]/g)).toEqual(part.ttsText.match(/\[[^\]]+\]/g));
      }
    }
  });

  test('speaks NixFM.com as "Nicks F M dot com" and rewrites legacy radio.nixfred.com mentions automatically', () => {
    for (const voice of ['am_eric', 'stuart_bell', 'fantine', 'fred_elevenlabs']) {
      const direct = prepareForTts('Tune in at NixFM.com or review NixFM.com/space right now', voice);
      expect(direct).toContain('Nicks F M dot com');
      expect(direct).toContain('Nicks F M dot com slash space');
      expect(prepareForTts('Visit www.nixfm.com.', voice)).toBe('Visit Nicks F M dot com.');
      expect(prepareForTts('nixfm.nixfred.com/4', voice)).toBe('Nicks F M dot com slash 4.');

      const legacy = prepareForTts('Check radio.nixfred.com and https://radio.nixfred.com/library anytime', voice);
      expect(legacy).toContain('Nicks F M dot com');
      expect(legacy).toContain('Nicks F M dot com slash library');
      expect(legacy.toLowerCase()).not.toContain('radio dot nicks fred');
    }
    expect(cleanDisplay('Head to https://radio.nixfred.com/space or radio.nixfred.com!')).toBe(
      'Head to NixFM.com/space or NixFM.com!',
    );
  });

  test('strips orbital radio timing stage directions like "(two second delay)", "(2s delay)", and "[quindar beep]" while preserving normal dialogue', () => {
    expect(cleanDisplay('(two second delay) Station NIX-1 this is CAPCOM.')).toBe('Station NIX-1 this is CAPCOM.');
    expect(cleanDisplay('(Two second delay) I can see you all on the monitor.')).toBe('I can see you all on the monitor.');
    expect(cleanDisplay('(2-second radio delay) [quindar beep] Check your docking clamps.')).toBe('Check your docking clamps.');
    expect(cleanDisplay('Two second delay, Station NIX-1 CAPCOM here.')).toBe('Station NIX-1 CAPCOM here.');
    expect(cleanDisplay('(radio static) Hold the thruster burns (brief pause) right now.')).toBe('Hold the thruster burns right now.');
    // Real spoken reference to the delay in normal prose must NOT be mangled!
    expect(cleanDisplay('Larry keeps complaining through that two second delay from Atlanta.')).toBe(
      'Larry keeps complaining through that two second delay from Atlanta.',
    );
  });
});
