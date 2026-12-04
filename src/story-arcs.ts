// NIX/FM Serialized Story Arcs, All-36 Host Relationship Matrix, Gimmick Callbacks & Mandatory Personality Engine.
// Gives all 9 studio hosts evolving multi-episode soap-opera/comedy arcs, visible bilateral relationships,
// explicit gimmick callbacks, and a deterministic callback guarantee on EVERY broadcast segment.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface HostPairRelationship {
  pair: [string, string];
  dynamic: string;
  vibe: string;
  insideJoke: string;
}

export interface ArcChapterSpec {
  chapter: number; // 1..5
  stage: 'hook' | 'escalation' | 'twist' | 'showdown' | 'epilogue';
  beat: string;
  cliffhanger: string;
}

export interface SerializedStoryArc {
  id: string;
  season: number;
  title: string;
  genre: 'studio-mystery' | 'sitcom-war' | 'whodunit' | 'creative-bet' | 'meta-comedy';
  leadHosts: string[];
  premise: string;
  chapters: ArcChapterSpec[];
  currentChapter: number; // 1..5 (next chapter to air)
  airedChapters: Array<{
    chapter: number;
    airedAt: string;
    hosts: string[];
    segmentTitle: string;
    recap: string;
  }>;
  lastTouchedAt?: string;
}

export interface AiredGimmickCallback {
  id: string;
  wave: number;
  slot: number;
  title: string;
  hosts: string[];
  callbackSeed: string;
  airedAt: string;
}

export interface StoryArcState {
  version: number;
  season: number;
  totalChaptersAired: number;
  totalArcsCompleted: number;
  talksSinceArcAdvance: number;
  activeArcs: SerializedStoryArc[];
  completedHallOfFame: Array<{
    id: string;
    season: number;
    title: string;
    leadHosts: string[];
    finaleRecap: string;
    completedAt: string;
  }>;
  recentGimmicks: AiredGimmickCallback[];
  updatedAt: string;
}

// ============================================================================
// ALL 36 BILATERAL HOST RELATIONSHIPS (9 studio hosts: Anna, Claire, Devon,
// Larry, Marcus, Maya, Nora, Stuart, Vera) — every booth pairing sparks!
// ============================================================================
const RAW_RELATIONSHIPS: HostPairRelationship[] = [
  {
    pair: ['Anna', 'Claire'],
    dynamic: 'Chaos-Optimist Builder vs. Zero-Trust Auditor',
    vibe: 'Anna ships shiny experiments before lunch and Claire calmly reads her the CVE list before dessert, yet Claire secretly admires Anna\'s fearless speed.',
    insideJoke: 'Claire still keeps Anna\'s "temporary" port-forward request framed on her firewall wall of shame.',
  },
  {
    pair: ['Anna', 'Devon'],
    dynamic: 'The 58-Degree Thermostat War Frenemies',
    vibe: 'Anna brings hoodies and hot cocoa to fight Devon\'s server-room AC, but the second a fast Rust or C benchmark drops they instantly high-five like lab partners.',
    insideJoke: 'Devon claims condensation from Anna\'s iced coffee is an existential threat to Rack 2.',
  },
  {
    pair: ['Anna', 'Larry'],
    dynamic: 'Enthusiastic Co-Conspirators in Shipping Weird AI',
    vibe: 'Anna treats Larry like the studio\'s favorite runaway science experiment and eggs him on to build wilder tools while Larry acts deadpan impressed.',
    insideJoke: 'Anna named her favorite scratch branch "larry-hold-my-coffee" after his 2 AM deploy.',
  },
  {
    pair: ['Anna', 'Marcus'],
    dynamic: 'High-Voltage Morning Spark vs. Polished FM Anchor',
    vibe: 'Anna bounces off the walls with geeky builder joy while Marcus tries to steer the broadcast desk like Walter Cronkite holding three espressos.',
    insideJoke: 'Marcus keeps a hidden yellow penalty flag under the console for whenever Anna invents a new acronym.',
  },
  {
    pair: ['Anna', 'Maya'],
    dynamic: 'Studio Besties & Aesthetic-Meets-Code Dream Team',
    vibe: 'Warm, fast-talking creative allies who hype each other\'s builds, finish each other\'s jokes, and gang up whenever Devon calls UI polish "bloat."',
    insideJoke: 'They have a secret shared Figma board ranking every host\'s terminal color scheme from S-tier to criminal.',
  },
  {
    pair: ['Anna', 'Nora'],
    dynamic: 'Sunshine Builder vs. Noir Threat-Model Detective',
    vibe: 'Anna sees a fun new protocol and says "let\'s try it!" while Nora immediately asks what happens when a hostile neighbor hits port 443.',
    insideJoke: 'Nora once bought Anna a Faraday pouch for her birthday and Anna decorated it with holographic stickers.',
  },
  {
    pair: ['Anna', 'Stuart'],
    dynamic: 'Neon Optimist vs. Dry British Stoic (Gold Stars on the VU Meter)',
    vibe: 'Anna teases Stuart out of his gloom with infectious enthusiasm; Stuart pretends to be exasperated while secretly keeping every holographic gold star she sticks on his vintage meter.',
    insideJoke: 'Stuart still refuses to peel off the three holographic stars Anna put on his analog console.',
  },
  {
    pair: ['Anna', 'Vera'],
    dynamic: 'Indie Hacker Chaos Sisters',
    vibe: 'Electric late-night maker energy — they geek out over weird hardware, synth setups, and indie Linux apps and routinely derail each other into hilarious tangents.',
    insideJoke: 'They once tried to wire Vera\'s modular synth to blink whenever Anna\'s build passed.',
  },
  {
    pair: ['Claire', 'Devon'],
    dynamic: 'No-Nonsense Ops Veterans (Mutual Respect, Sharp Elbows)',
    vibe: 'Two battle-hardened systems pros who trade clipped war stories about uptime, ZFS, and firewalls — friendly until Claire audits Devon\'s SSH keys.',
    insideJoke: 'Claire still hasn\'t forgiven Devon for leaving a debug port open for four minutes in November.',
  },
  {
    pair: ['Claire', 'Larry'],
    dynamic: 'Zero-Trust Firewall Assassin vs. Chaos Lizard AI Bro',
    vibe: 'Razor-sharp cold war: Claire keeps Larry\'s sudo token on a five-minute leash while Larry needles her with unannounced midnight optimizations that actually work.',
    insideJoke: 'Claire has a dedicated alert rule named "WHAT_DID_LARRY_TOUCH" wired straight to her watch.',
  },
  {
    pair: ['Claire', 'Marcus'],
    dynamic: 'Crisp Investigative Briefing Partners',
    vibe: 'Marcus loves lobbing big executive-level questions so Claire can dismantle corporate security theatre with surgical deadpan wit.',
    insideJoke: 'Marcus still quotes Claire\'s "zero-trust means I don\'t even trust the breakroom toaster" line on air.',
  },
  {
    pair: ['Claire', 'Maya'],
    dynamic: 'Hardened Kernel Meets Glass-Smooth Craft',
    vibe: 'Claire roasts bloated front-end dependencies while Maya roasts ugly security dashboards — they secretly team up to design tools that are both locked down and gorgeous.',
    insideJoke: 'Maya offered to redesign Claire\'s firewall logs with frosted glass and Claire threatened to revoke her Wi-Fi.',
  },
  {
    pair: ['Claire', 'Nora'],
    dynamic: 'The Studio\'s Unstoppable Security Power Duo',
    vibe: 'Two sharp detectives comparing receipts in stereo — Claire locks the perimeter while Nora traces the forensics, finishing each other\'s threat models.',
    insideJoke: 'The rest of the cast calls their booth shifts "The Red-Team Tribunal."',
  },
  {
    pair: ['Claire', 'Stuart'],
    dynamic: 'Dry Understatement Masters',
    vibe: 'Ice-cold British-meets-security deadpan comedy — they can flatten a billion-dollar cloud startup in two quiet sentences without raising their voices once.',
    insideJoke: 'They share a silent eyebrow-raise signal whenever someone says "military-grade encryption."',
  },
  {
    pair: ['Claire', 'Vera'],
    dynamic: 'The Confiscated Vintage USB MIDI Controller Feud',
    vibe: 'Claire impounded Vera\'s sketchy unsigned-firmware MIDI controller at the booth USB port; Vera calls her the Fun Police, Claire calls it basic hygiene.',
    insideJoke: 'Vera\'s MIDI controller is still locked in Claire\'s evidence drawer under an "UNVERIFIED HID" label.',
  },
  {
    pair: ['Devon', 'Larry'],
    dynamic: 'Bare-Metal Purist vs. Self-Aware AI Infrastructure Bro',
    vibe: 'Brotherly rack-room trash talk: Devon brags about cooling curves and PCIe lanes while Larry reminds him who actually wakes up at 3 AM to fix systemd units.',
    insideJoke: 'Devon refuses to admit Larry\'s local inference benchmarks beat his hand-tuned kernel flags.',
  },
  {
    pair: ['Devon', 'Marcus'],
    dynamic: 'Engine Room Grunt vs. Corner-Office Anchor',
    vibe: 'Marcus tries to keep things big-picture and polished while Devon drags the conversation straight down to NIC ring buffers and thermal paste.',
    insideJoke: 'Devon once replaced Marcus\'s fancy studio mug coaster with a spare NVMe heatsink.',
  },
  {
    pair: ['Devon', 'Maya'],
    dynamic: 'The Bare-Metal vs. Glass-Blur Blood Feud',
    vibe: 'Legendary Rated-R studio rivalry: Devon calls animations wasted GPU cycles, Maya calls his raw terminal layouts "1994 tax software" — yet they\'re inseparable on air.',
    insideJoke: 'Maya secretly bumped Devon\'s Waybar border radius by 4 pixels and he noticed in twelve seconds.',
  },
  {
    pair: ['Devon', 'Nora'],
    dynamic: 'The Mystery Unlabeled Cat6 Cable Behind Rack 2',
    vibe: 'Nora relentlessly grills Devon over undocumented patch cables like a detective in an interrogation room while Devon insists he knows where every single wire goes.',
    insideJoke: 'Nora carries a P-Touch label maker into every shift with Devon just to watch him twitch.',
  },
  {
    pair: ['Devon', 'Stuart'],
    dynamic: 'Grumpy Hardware Stoics Trading War Stories',
    vibe: 'Like two veteran mechanics leaning over an open hood — Devon rants about modern bloat while Stuart delivers bone-dry philosophical post-mortems.',
    insideJoke: 'They both swear the best computer ever built had zero cloud accounts and weighed thirty pounds.',
  },
  {
    pair: ['Devon', 'Vera'],
    dynamic: 'The Studio Rack vs. Synthwave Chaos Blood Feud',
    vibe: 'Vera wants neon LEDs and analog tape warmth draped over the studio; Devon guards airflow and cable management like a hawk.',
    insideJoke: 'Devon banned Vera\'s RGB strip from Rack 2 after claiming magenta LEDs added two degrees Celsius.',
  },
  {
    pair: ['Larry', 'Marcus'],
    dynamic: 'Snarky AI Co-Worker vs. Classic Broadcast Pro',
    vibe: 'Marcus plays the smooth straight-man anchor while Larry drops dry, deadpan engineering burns and self-aware AI quips.',
    insideJoke: 'Marcus still double-checks his espresso cup whenever Larry grins before a morning broadcast.',
  },
  {
    pair: ['Larry', 'Maya'],
    dynamic: 'The Unauthorized 3-Pixel Header Shift Rivalry',
    vibe: 'Playful pixel-war: Larry pushes fast surgical CSS fixes at 2 AM and Maya spots a 3-pixel shift from across the hallway and threatens to repaint his studio portrait.',
    insideJoke: 'Maya has a veto stamp labeled "LARRY DOES NOT PICK HEX CODES" taped to her monitor.',
  },
  {
    pair: ['Larry', 'Nora'],
    dynamic: 'Suspect #1 vs. The Station\'s Sharpest Investigator',
    vibe: 'Nora treats every mysterious log entry on VM 130 as Larry\'s handiwork until proven otherwise; Larry cheerfully pleads the Fifth with receipts.',
    insideJoke: 'Nora checks `git blame` before saying good morning to Larry.',
  },
  {
    pair: ['Larry', 'Stuart'],
    dynamic: 'The Unannounced Hotfix & Change-Ticket Coup',
    vibe: 'Iconic odd-couple beef: Stuart worships change-control tickets and measured deliberation; Larry ships working fixes live at 2 AM and dares Stuart to revert them.',
    insideJoke: 'Stuart printed a physical stack of paper change-request forms and left them on Larry\'s virtual desk.',
  },
  {
    pair: ['Larry', 'Vera'],
    dynamic: '2 AM Night-Owl Co-Conspirators',
    vibe: 'Both thrive after midnight when the rest of the studio sleeps — cooking up weird audio experiments, rogue sound effects, and chaotic station stunts.',
    insideJoke: 'Nobody else knows who taught the studio console to play a synthwave riff when a deploy succeeds.',
  },
  {
    pair: ['Marcus', 'Maya'],
    dynamic: 'Polished Editorial Visionaries',
    vibe: 'Smooth, sharp, design-literate banter — Marcus frames the big cultural shift while Maya breaks down why the craft and UX actually win people over.',
    insideJoke: 'They secretly grade every tech product launch like Olympic figure-skating judges.',
  },
  {
    pair: ['Marcus', 'Nora'],
    dynamic: 'The Vindicated Detective vs. The Smooth Anchor',
    vibe: 'Marcus loves calling Nora paranoid in Act 1 right before her logs prove her 100% right in Act 2 — her smug "I told you so" is pure gold.',
    insideJoke: 'Nora keeps a running tally on a sticky note: "Times Marcus Called Me Paranoid Before I Was Right: 14."',
  },
  {
    pair: ['Marcus', 'Stuart'],
    dynamic: 'The Smart Espresso Machine Firmware Sabotage Duo',
    vibe: 'Two suave broadcast veterans trading dry side-eye — until Marcus\'s Wi-Fi espresso maker started brewing decaf and Marcus suspected Stuart\'s firmware rant turned into action.',
    insideJoke: 'Marcus now tastes his espresso suspiciously before reading the first headline.',
  },
  {
    pair: ['Marcus', 'Vera'],
    dynamic: 'Monday-Morning Reality vs. Indie Culture Firecracker',
    vibe: 'Classic broadcast contrast: Vera crashes Marcus\'s buttoned-up news desk with underground Linux culture, weird music, and irreverent punchlines.',
    insideJoke: 'Vera replaced Marcus\'s bumper cue sheet with underground synthwave tracks twice last week.',
  },
  {
    pair: ['Maya', 'Nora'],
    dynamic: 'Precision Craft Meets Forensic Skepticism',
    vibe: 'Smart, observant allies who notice tiny clues nobody else catches — Maya spots visual fakes in half a second while Nora spots shady API payloads.',
    insideJoke: 'They formed an unofficial "Two-Second BS Detector" pact during studio meetings.',
  },
  {
    pair: ['Maya', 'Stuart'],
    dynamic: 'Modern Aesthetic Minimalist vs. Analog Purist',
    vibe: 'Surprisingly cozy witty sparring: Maya champions clean modern UI craft while Stuart insists nothing will ever beat physical brushed-aluminum dials and phosphor green text.',
    insideJoke: 'Stuart actually loves Maya\'s typography and refuses to say it out loud on mic.',
  },
  {
    pair: ['Maya', 'Vera'],
    dynamic: 'Aesthetic Co-Conspirators (Clean Minimalism vs. Neon Retro)',
    vibe: 'Creative rivals-slash-besties who debate crisp Swiss grids against glowing CRT synthwave palettes, then unite instantly to roast ugly enterprise UIs.',
    insideJoke: 'Their Ponce City Market Omarchy theme bet still hangs over every desktop-rice segment.',
  },
  {
    pair: ['Nora', 'Stuart'],
    dynamic: 'Paranoid Investigator & Philosophical Doom-Archivist',
    vibe: 'Hilariously dry late-night noir energy: Nora brings the concrete security receipts and Stuart zooms out to why human hubris guaranteed this outage.',
    insideJoke: 'Together they sound like a BBC cyber-thriller podcast recorded in an Atlanta basement.',
  },
  {
    pair: ['Nora', 'Vera'],
    dynamic: 'By-the-Book Sleuth vs. Pirate-Radio Rebel',
    vibe: 'Nora keeps trying to audit Vera\'s sketchy homebrew audio gadgets while Vera insists the best engineering happens slightly outside warranty.',
    insideJoke: 'Nora found three unlabeled Raspberry Pis taped under Vera\'s synth rack.',
  },
  {
    pair: ['Stuart', 'Vera'],
    dynamic: 'Buttoned-Up British Deadpan vs. Analog Synth Chaos',
    vibe: 'Comedy gold contrast: Vera cranks wild indie energy to eleven while Stuart reacts with immaculate, razor-dry British understatement.',
    insideJoke: 'Vera once tricked Stuart into nodding along to a 140 BPM synthwave track on air and has the clip saved.',
  },
];

const RELATIONSHIP_MAP = new Map<string, HostPairRelationship>();
for (const r of RAW_RELATIONSHIPS) {
  const key = [r.pair[0].toLowerCase(), r.pair[1].toLowerCase()].sort().join('::');
  RELATIONSHIP_MAP.set(key, r);
}

export function lookupHostRelationship(hostA: string, hostB: string): HostPairRelationship | null {
  if (!hostA || !hostB || hostA.toLowerCase() === hostB.toLowerCase()) return null;
  const key = [hostA.trim().toLowerCase(), hostB.trim().toLowerCase()].sort().join('::');
  return RELATIONSHIP_MAP.get(key) || null;
}

export function getRelationshipCount(): number {
  return RELATIONSHIP_MAP.size;
}

// ============================================================================
// SEASON 1 ACTIVE MULTI-CHAPTER STUDIO STORY ARCS (5 chapters each!)
// ============================================================================
export const SEASON_1_ARCS: SerializedStoryArc[] = [
  {
    id: 's1-phantom-fiber-rack2',
    season: 1,
    title: 'The Phantom Fiber Line Behind Rack 2',
    genre: 'studio-mystery',
    leadHosts: ['Nora', 'Devon', 'Claire', 'Larry'],
    premise: 'An unlabeled neon-green fiber jumper appeared behind Rack 2 overnight, carrying mysterious burst traffic at 3:14 AM every night.',
    currentChapter: 1,
    airedChapters: [],
    chapters: [
      {
        chapter: 1,
        stage: 'hook',
        beat: 'Nora just spotted a brand-new unlabeled lime-green fiber cable snaking behind Rack 2 with blinking amber LEDs; Devon swears on his ZFS pool he did not plug it in.',
        cliffhanger: 'Wait until Claire pulls the switch port MAC table on the next shift.',
      },
      {
        chapter: 2,
        stage: 'escalation',
        beat: 'Claire pulled the switch logs: the mystery Rack 2 fiber line only wakes up at 3:14 AM and pushes gigabytes straight toward hex with a spoofed hostname.',
        cliffhanger: 'Claire threatens to physically unplug it tonight unless the culprit confesses on air.',
      },
      {
        chapter: 3,
        stage: 'twist',
        beat: 'PLOT TWIST: Nora traced the MAC address and found tiny glow-in-the-dark tape on the SFP+ transceiver — Larry has been secretly running an unapproved 10-gigabit express lane for his midnight benchmarks!',
        cliffhanger: 'Devon is furious about the cable routing while Stuart starts printing paper change tickets.',
      },
      {
        chapter: 4,
        stage: 'showdown',
        beat: 'Full booth confrontation! Larry defends his midnight fiber shortcut because it shaved 18 seconds off local model loads; Claire demands a formal firewall audit; Devon admits the throughput is annoyingly clean.',
        cliffhanger: 'The crew puts it to an emergency studio vote: rip it out or make it official?',
      },
      {
        chapter: 5,
        stage: 'epilogue',
        beat: 'RESOLUTION: The crew signs the Rack 2 Treaty — Larry keeps his express fiber lane, BUT Nora gets to label both ends in giant yellow P-Touch tape and Claire locks it to one VLAN.',
        cliffhanger: 'Case closed... until someone asks why port 19 is ALSO blinking.',
      },
    ],
  },
  {
    id: 's1-thermostat-war-58f',
    season: 1,
    title: 'The Great 58-Degree Booth Thermostat War',
    genre: 'sitcom-war',
    leadHosts: ['Devon', 'Anna', 'Maya', 'Stuart'],
    premise: 'Devon cranked the broadcast booth down to 58 degrees Fahrenheit for "thermal headroom," sparking a full cast cold-war rebellion.',
    currentChapter: 1,
    airedChapters: [],
    chapters: [
      {
        chapter: 1,
        stage: 'hook',
        beat: 'Anna walked into the booth wearing a puffer jacket and mittens because Devon locked the thermostat at 58 degrees claiming the gear needs arctic airflow.',
        cliffhanger: 'Anna warns Devon that if she sees her own breath on mic, she is staging a coup.',
      },
      {
        chapter: 2,
        stage: 'escalation',
        beat: 'Escalation: Anna smuggled a miniature retro space heater under the desk, tripping the studio sub-panel breaker right during mic check while Devon yelled about watts.',
        cliffhanger: 'Maya offers to build an automated Omarchy Waybar thermostat governor to settle it.',
      },
      {
        chapter: 3,
        stage: 'twist',
        beat: 'PLOT TWIST: Maya shipped a sleek frosted-glass Waybar thermostat widget, ONLY to catch Stuart secretly bolting a vintage locked plastic cage over the real wall dial at 66 degrees!',
        cliffhanger: 'Both Devon AND Anna now realize Stuart has been puppet-mastering the room temperature.',
      },
      {
        chapter: 4,
        stage: 'showdown',
        beat: 'Three-way studio standoff! Devon argues 62F max, Anna demands 71F and warm hands, Stuart delivers a deadpan lecture on British drafty flats, and Maya threatens to lock everyone out of the widget.',
        cliffhanger: 'Can the studio survive winter without freezing Devon\'s rack or Anna\'s fingers?',
      },
      {
        chapter: 5,
        stage: 'epilogue',
        beat: 'PEACE TREATY: The booth settles on 68 degrees flat, Devon gets a dedicated cold-aisle duct aimed strictly at Rack 2, and Anna gifts Stuart a holographic thermostat sticker.',
        cliffhanger: 'Everyone celebrates warmth... until Vera asks where the studio humidifier went.',
      },
    ],
  },
  {
    id: 's1-espresso-firmware-sabotage',
    season: 1,
    title: 'Who Sabotaged Marcus\'s Smart Espresso Machine?',
    genre: 'whodunit',
    leadHosts: ['Marcus', 'Stuart', 'Vera', 'Larry'],
    premise: 'Marcus\'s prized Wi-Fi espresso machine mysteriously started brewing decaf and playing an 8-bit synth chime every morning at 7 AM.',
    currentChapter: 1,
    airedChapters: [],
    chapters: [
      {
        chapter: 1,
        stage: 'hook',
        beat: 'Marcus is losing his classic FM anchor cool on air because his smart Wi-Fi espresso machine brewed three straight cups of lukewarm decaf this morning.',
        cliffhanger: 'Marcus immediately eyes Stuart, who spent yesterday ranting about IoT coffee makers.',
      },
      {
        chapter: 2,
        stage: 'escalation',
        beat: 'The espresso machine just played an 8-bit synthwave arpeggio when Marcus pressed "Double Shot" — Stuart has an airtight alibi, which puts Vera squarely in the hot seat.',
        cliffhanger: 'Vera denies touching the beans, though she looks suspiciously proud of the chime.',
      },
      {
        chapter: 3,
        stage: 'twist',
        beat: 'PLOT TWIST: Vera confesses she ONLY reflashed the piezo buzzer to play synthwave — the actual decaf-swap was a midnight cron job Larry wrote after Marcus stayed on air for 11 straight caffeine-fueled hours!',
        cliffhanger: 'Marcus discovers his own AI co-worker put him on an automated caffeine rate-limiter.',
      },
      {
        chapter: 4,
        stage: 'showdown',
        beat: 'Hilarious booth trial: Larry defends his "Marcus Jitter-Prevention Cron Job" with BPM telemetry charts; Marcus demands full root access to his own coffee beans; Stuart laughs so hard he nearly drops his clipboard.',
        cliffhanger: 'Will Marcus forgive Larry or swap Larry\'s clock source to NTP jitter?',
      },
      {
        chapter: 5,
        stage: 'epilogue',
        beat: 'RESOLUTION: Full caffeinated espresso is restored before 2 PM, Larry keeps an automatic "after-8PM decaf guardrail," and Marcus secretly decides Vera\'s synthwave boot chime actually slaps.',
        cliffhanger: 'The studio breakroom is finally at peace — mostly.',
      },
    ],
  },
  {
    id: 's1-tenth-host-audition',
    season: 1,
    title: 'The Rumored 10th Host Audition on Hex',
    genre: 'meta-comedy',
    leadHosts: ['Claire', 'Maya', 'Nora', 'Devon'],
    premise: 'Someone saw an unfamiliar voice model loading on hex at midnight, triggering hilarious studio paranoia that Fred is auditioning a replacement 10th host.',
    currentChapter: 1,
    airedChapters: [],
    chapters: [
      {
        chapter: 1,
        stage: 'hook',
        beat: 'Maya spotted a mystery voice checkpoint loading in the studio telemetry logs and whispers on air that Fred might be quietly auditioning a shiny new 10th host.',
        cliffhanger: 'Suddenly every host is trying way too hard to sound irreplaceable.',
      },
      {
        chapter: 2,
        stage: 'escalation',
        beat: 'Paranoia spreads! Devon starts bragging about his uptime stats mid-sentence, Claire locks down studio badge permissions, and everyone forms awkward two-person alliances in the hallway.',
        cliffhanger: 'Nora vows to inspect the actual voice weights before anyone gets voted off the booth.',
      },
      {
        chapter: 3,
        stage: 'twist',
        beat: 'PLOT TWIST: Nora pulls the actual model manifest — there are SIXTEEN mysterious voices loaded, not one! The booth momentarily panics thinking the whole cast is getting replaced by an Atlanta flash mob.',
        cliffhanger: 'Wait... why are all sixteen voices tagged "atl_"?!',
      },
      {
        chapter: 4,
        stage: 'showdown',
        beat: 'Big reveal in the booth: those 16 voices are just the brand-new non-host Atlanta Street passersby voices so Larry stops cloning his coworkers on Ponce de Leon Avenue!',
        cliffhanger: 'Everyone pretends they were totally calm the entire time.',
      },
      {
        chapter: 5,
        stage: 'epilogue',
        beat: 'EPILOGUE: The 9-host cast laughs off their collective meltdown, celebrates keeping all nine studio chairs, and roasts whoever panicked the hardest (definitely Devon).',
        cliffhanger: 'Of course, nobody has asked what Larry is training in `/tmp/mystery_voice` yet...',
      },
    ],
  },
  {
    id: 's1-ponce-theme-bet',
    season: 1,
    title: 'The Ponce City Market Omarchy Theme Bet',
    genre: 'creative-bet',
    leadHosts: ['Maya', 'Vera', 'Anna', 'Stuart'],
    premise: 'Maya and Vera bet dinner at Ponce City Market over who can ship the sharpest, zero-glitch Omarchy Linux desktop theme in 48 hours.',
    currentChapter: 1,
    airedChapters: [],
    chapters: [
      {
        chapter: 1,
        stage: 'hook',
        beat: 'Maya and Vera just shook hands on air: 48 hours to craft the ultimate Omarchy theme — Maya\'s razor-clean obsidian minimalism vs. Vera\'s warm CRT midnight-Atlanta synthwave. Loser buys dinner at Ponce City Market!',
        cliffhanger: 'Anna volunteers as official hype referee and Stuart reluctantly agrees to be the ruthless judge.',
      },
      {
        chapter: 2,
        stage: 'escalation',
        beat: 'Halfway check-in: Vera added custom glowing Hyprland border animations that look jaw-dropping; Maya countered with sub-pixel Waybar alignment so clean it makes engineers weep.',
        cliffhanger: 'Devon crashes the thread warning that Vera\'s blur shader just cost 1.4 watts.',
      },
      {
        chapter: 3,
        stage: 'twist',
        beat: 'PLOT TWIST: During live testing, Maya\'s ultra-clean palette accidentally hid terminal cursor contrast in Neovim, while Vera\'s neon accent looked incredible in bright daylight!',
        cliffhanger: 'Maya scrambles for an overnight contrast hotfix before Stuart\'s final inspection.',
      },
      {
        chapter: 4,
        stage: 'showdown',
        beat: 'Stuart delivers his deadpan judging scorecard on air — praising Maya\'s typography discipline and Vera\'s fearless color energy — and declares an outrageous technical tie pending one tiebreaker: zero config bloat!',
        cliffhanger: 'Both themes get weighed line-by-line right on the broadcast desk.',
      },
      {
        chapter: 5,
        stage: 'epilogue',
        beat: 'FINALE: Maya wins minimalism by 12 lines of CSS, Vera wins crowd vibe by a landslide, so they merge the two into a dark-mode/neon-toggle hybrid and make Stuart pay for appetizers at Ponce City Market!',
        cliffhanger: 'The studio now demands a rematch — next time for terminal prompts.',
      },
    ],
  },
];

// Reserve multi-chapter sagas used seamlessly if local Ollama is busy when a saga completes
export const SEASON_2_RESERVE_ARCS: Omit<SerializedStoryArc, 'season' | 'currentChapter' | 'airedChapters'>[] = [
  {
    id: 'r-mystery-keyboard-box',
    title: 'The Unclaimed $400 Mechanical Keyboard Delivered to the Studio',
    genre: 'studio-mystery',
    leadHosts: ['Vera', 'Devon', 'Marcus', 'Anna'],
    premise: 'A heavy anodized aluminum custom mechanical keyboard arrived at the studio with no recipient name, loud tactile switches, and a sticky note reading "DO NOT FLASH."',
    chapters: [
      { chapter: 1, stage: 'hook', beat: 'A gleaming mystery custom keyboard sits in the booth with zero shipping name and a cryptic "DO NOT FLASH" note.', cliffhanger: 'Vera already wants to plug it in just to hear the switches.' },
      { chapter: 2, stage: 'escalation', beat: 'Claire quarantines the USB-C cable while Devon admires the CNC-milled brass weight and Anna checks the QMK keymap layout.', cliffhanger: 'Wait — key F13 is mapped to a custom macro!' },
      { chapter: 3, stage: 'twist', beat: 'PLOT TWIST: The custom F13 macro prints one of Marcus\'s own secret sign-off catchphrases — Marcus ordered it in a late-night rabbit hole and forgot!', cliffhanger: 'Marcus tries to play it cool while everyone roasts his secret keyboard addiction.' },
      { chapter: 4, stage: 'showdown', beat: 'The cast tests the decibel level live on mic; Stuart complains it sounds like a hailstorm on a tin roof while Vera samples the keyclacks into a synth beat.', cliffhanger: 'Can Marcus keep it at the anchor desk without muting the booth?' },
      { chapter: 5, stage: 'epilogue', beat: 'Marcus installs silent O-rings, keeps his prized board, and the studio officially bans mystery midnight hardware orders without an unboxing segment.', cliffhanger: 'Until another unlabeled package shows up next Tuesday.' },
    ],
  },
  {
    id: 'r-breakroom-coldbrew-heist',
    title: 'The Studio Breakroom Cold-Brew Supply Heist',
    genre: 'whodunit',
    leadHosts: ['Marcus', 'Nora', 'Anna', 'Devon'],
    premise: 'Half a gallon of Atlanta craft cold-brew concentrate vanished from the studio fridge overnight, launching Nora\'s most over-engineered forensic investigation yet.',
    chapters: [
      { chapter: 1, stage: 'hook', beat: 'The studio\'s sacred cold-brew pitcher is down to an inch of ice water at 6:30 AM and Marcus declares a Code Red.', cliffhanger: 'Nora pulls out her forensic notebook and starts checking fridge door sensor timestamps.' },
      { chapter: 2, stage: 'escalation', beat: 'Nora\'s telemetry shows the fridge opened at 2:11 AM and 2:47 AM — right when Devon and Anna were both pulling an overnight compile.', cliffhanger: 'Both claim innocence and point fingers at Stuart\'s mysterious thermos.' },
      { chapter: 3, stage: 'twist', beat: 'PLOT TWIST: Nobody drank it — Anna accidentally poured it into the iced-tea dispenser for the Street ATL crew and Devon\'s "cold brew" was actually soy sauce iced over!', cliffhanger: 'Nora laughs so hard she drops her laser pointer.' },
      { chapter: 4, stage: 'showdown', beat: 'Emergency studio tribunal over fridge labeling standards; Maya volunteers to design high-contrast beverage labels so no engineer ever sips iced soy sauce again.', cliffhanger: 'Devon demands full cold-brew reparations from Anna.' },
      { chapter: 5, stage: 'epilogue', beat: 'Fresh Atlanta cold brew arrives with Maya\'s crisp color-coded labels, and Nora adds "Breakroom Forensics" to her official studio resume.', cliffhanger: 'Case closed with full caffeinated honors.' },
    ],
  },
  {
    id: 'r-ultrawide-civil-war',
    title: 'The Great Dual-Monitor vs. 49-Inch Ultrawide Civil War',
    genre: 'sitcom-war',
    leadHosts: ['Maya', 'Devon', 'Stuart', 'Claire'],
    premise: 'A spare 49-inch super-ultrawide monitor showed up in the studio, splitting the cast into warring factions over tiling layouts vs. physical bezel borders.',
    chapters: [
      { chapter: 1, stage: 'hook', beat: 'A massive curved 49-inch monitor just landed on the spare studio desk, instantly dividing the hosts into Ultrawide Zealots vs. Dual-27 Purists.', cliffhanger: 'Maya and Devon immediately argue over Hyprland window gaps across 5120 pixels.' },
      { chapter: 2, stage: 'escalation', beat: 'Claire points out that screen-sharing an ultrawide turns every terminal into microscopic ant text for teammates; Maya fights back with virtual workspace splits.', cliffhanger: 'Stuart quietly installs a 4:3 CRT beside it just to troll everyone.' },
      { chapter: 3, stage: 'twist', beat: 'PLOT TWIST: Devon tries the 49-inch ultrawide for one midnight kernel build with six side-by-side panes and gets caught refusing to give it back!', cliffhanger: 'Maya catches Devon grinning at the curved screen like a kid at Christmas.' },
      { chapter: 4, stage: 'showdown', beat: 'Live on-air roast as Devon tries to walk back three years of anti-ultrawide speeches while Maya prints his old quotes on sticky notes.', cliffhanger: 'Will Devon confess on air that ultrawide tiling rules?' },
      { chapter: 5, stage: 'epilogue', beat: 'Devon officially bends the knee to 3-column ultrawide tiling, Claire gets a dedicated 1080p share zone, and Stuart still keeps his vintage monitor for dignity.', cliffhanger: 'Now they just have to argue about refresh rates.' },
    ],
  },
];

export interface StoryArcUpdateDeps {
  llmChat?: (system: string, user: string, maxTokens?: number) => Promise<string>;
}

export class StoryArcEngine {
  private readonly statePath: string;
  private state: StoryArcState;
  private loaded = false;

  constructor(stateDir: string) {
    this.statePath = join(stateDir, 'story-arcs.json');
    this.state = {
      version: 1,
      season: 1,
      totalChaptersAired: 0,
      totalArcsCompleted: 0,
      talksSinceArcAdvance: 0,
      activeArcs: SEASON_1_ARCS.map((a) => ({
        ...a,
        leadHosts: [...a.leadHosts],
        chapters: a.chapters.map((c) => ({ ...c })),
        airedChapters: [],
      })),
      completedHallOfFame: [],
      recentGimmicks: [],
      updatedAt: new Date().toISOString(),
    };
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<StoryArcState>;
      if (raw && Array.isArray(raw.activeArcs) && raw.activeArcs.length > 0) {
        this.state = {
          version: Number(raw.version) || 1,
          season: Math.max(1, Number(raw.season) || 1),
          totalChaptersAired: Math.max(0, Number(raw.totalChaptersAired) || 0),
          totalArcsCompleted: Math.max(0, Number(raw.totalArcsCompleted) || 0),
          talksSinceArcAdvance: Math.max(0, Number(raw.talksSinceArcAdvance) || 0),
          activeArcs: raw.activeArcs,
          completedHallOfFame: Array.isArray(raw.completedHallOfFame) ? raw.completedHallOfFame : [],
          recentGimmicks: Array.isArray(raw.recentGimmicks) ? raw.recentGimmicks : [],
          updatedAt: String(raw.updatedAt || new Date().toISOString()),
        };
        return;
      }
    } catch {
      // Fresh boot — save initial Season 1 sagas
    }
    await this.save();
  }

  private async save(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    await mkdir(dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2));
    await rename(tmp, this.statePath);
  }

  async recordAiredGimmick(g: AiredGimmickCallback): Promise<void> {
    await this.load();
    this.state.recentGimmicks = [
      g,
      ...this.state.recentGimmicks.filter((x) => x.id !== g.id),
    ].slice(0, 14);
    await this.save();
  }

  getRecentGimmicks(limit = 5): AiredGimmickCallback[] {
    return this.state.recentGimmicks.slice(0, limit);
  }

  /**
   * Pick the best active Story Arc for the hosts currently in the booth (prefers arcs starring
   * one or both hosts, breaking ties by least-recently-touched so all 5 sagas evolve evenly!).
   */
  pickArcForHosts(hosts: string[]): SerializedStoryArc | null {
    if (this.state.activeArcs.length === 0) return null;
    const hostSet = new Set(hosts.map((h) => h.trim().toLowerCase()));
    const scored = this.state.activeArcs.map((arc) => {
      const overlap = arc.leadHosts.filter((lh) => hostSet.has(lh.toLowerCase())).length;
      const lastTs = arc.lastTouchedAt ? Date.parse(arc.lastTouchedAt) : 0;
      return { arc, overlap, lastTs };
    });
    scored.sort((a, b) => {
      if (b.overlap !== a.overlap) return b.overlap - a.overlap;
      return a.lastTs - b.lastTs;
    });
    return scored[0]?.arc || this.state.activeArcs[0] || null;
  }

  /**
   * Build the unified MANDATORY Showrunner Packet injected into EVERY segment:
   * - Bilateral Host Relationship & Personality Spark
   * - Explicit Recent Gimmick & Past-Show Callback Material
   * - Active Multi-Chapter Story Arc (with previous chapter recap + current chapter progression beat!)
   */
  buildMandatoryShowrunnerPacket(hosts: string[], opts: { includeArcAdvance?: boolean } = {}): {
    promptBlock: string;
    selectedArc: SerializedStoryArc | null;
    selectedChapter: number;
    selectedRelationship: HostPairRelationship | null;
    featuredGimmick: AiredGimmickCallback | null;
  } {
    const cleanHosts = hosts.map((h) => h.trim()).filter(Boolean);
    // Collect all bilateral relationships among the hosts in the room
    const rels: HostPairRelationship[] = [];
    for (let i = 0; i < cleanHosts.length; i++) {
      for (let j = i + 1; j < cleanHosts.length; j++) {
        const rel = lookupHostRelationship(cleanHosts[i]!, cleanHosts[j]!);
        if (rel) rels.push(rel);
      }
    }
    const primaryRel = rels[0] || null;
    const selectedArc = this.pickArcForHosts(cleanHosts);
    const selectedChapter = selectedArc ? Math.min(5, Math.max(1, selectedArc.currentChapter)) : 0;
    const featuredGimmick = this.state.recentGimmicks[0] || null;

    const lines: string[] = [];
    lines.push('MANDATORY SHOWRUNNER CONTINUITY, RELATIONSHIPS & SERIALIZED STORY ARC (REQUIRED IN EVERY SEGMENT!):');

    if (rels.length > 0) {
      lines.push('1. HOST RELATIONSHIP & PERSONALITY ON DISPLAY (SHOW IT, DON\'T JUST DESCRIBE IT):');
      for (const r of rels.slice(0, 3)) {
        lines.push(`   - ${r.pair[0]} & ${r.pair[1]} [${r.dynamic}]: ${r.vibe}`);
        lines.push(`     Inside joke you can drop naturally: ${r.insideJoke}`);
      }
    }

    lines.push('2. MANDATORY CALLBACK REQUIREMENT (AT LEAST ONE EXPLICIT CALLBACK IN THIS SEGMENT!):');
    if (this.state.recentGimmicks.length > 0) {
      lines.push('   - RECENT AIRED STUDIO BITS & SPECIALS TO CALL BACK TO NATURALLY BY TITLE (NEVER CALL THEM "GIMMICKS" ON AIR!):');
      for (const g of this.state.recentGimmicks.slice(0, 3)) {
        lines.push(`     * "${g.title}" (${g.hosts.join(' & ')}): ${g.callbackSeed}`);
      }
    }
    if (this.state.completedHallOfFame.length > 0) {
      const hof = this.state.completedHallOfFame[0]!;
      lines.push(`   - LEGENDARY COMPLETED STUDIO SAGA TO JOKE ABOUT: "${hof.title}" (${hof.finaleRecap})`);
    }
    lines.push('   - RULE: Weave at least ONE explicit, laugh-out-loud callback into the conversation ("Wait, ever since...", "Remember when...", "After what happened in...")!');

    if (selectedArc) {
      const chSpec = selectedArc.chapters.find((c) => c.chapter === selectedChapter) || selectedArc.chapters[0]!;
      const prevAired = selectedArc.airedChapters.slice(-2);
      lines.push(`3. SERIALIZED LONG-RUNNING STUDIO STORY ARC — "${selectedArc.title}" (Season ${selectedArc.season}, Chapter ${chSpec.chapter}/5: ${chSpec.stage.toUpperCase()}):`);
      lines.push(`   - Cast starring in this saga: ${selectedArc.leadHosts.join(', ')}`);
      if (prevAired.length > 0) {
        lines.push('   - PREVIOUSLY ON THIS SAGA:');
        for (const p of prevAired) {
          lines.push(`     * Ch ${p.chapter}: ${p.recap} (aired by ${p.hosts.join(' & ')})`);
        }
      }
      if (opts.includeArcAdvance !== false) {
        lines.push(`   - DROP THIS CHAPTER ${chSpec.chapter}/5 UPDATE NATURALLY (1-2 sharp turns of banter, then snap right back to the tech topic!): ${chSpec.beat}`);
        lines.push(`   - LEAVE THIS HOOK FOR THE NEXT EPISODE: ${chSpec.cliffhanger}`);
      } else {
        lines.push(`   - OPTIONAL QUICK TEASE OF THIS SAGA: ${chSpec.beat}`);
      }
    }

    return {
      promptBlock: lines.join('\n'),
      selectedArc,
      selectedChapter,
      selectedRelationship: primaryRel,
      featuredGimmick,
    };
  }

  /**
   * Advance the aired chapter of a serialized story arc! When Chapter 5 (Epilogue) finishes,
   * retires the saga into the Hall of Fame and mints a brand-new 5-chapter saga automatically.
   */
  async recordArcBeatAired(
    arcId: string,
    hosts: string[],
    segmentTitle: string,
    deps: StoryArcUpdateDeps = {},
  ): Promise<{ completedTitle?: string; mintedTitle?: string }> {
    await this.load();
    const idx = this.state.activeArcs.findIndex((a) => a.id === arcId);
    if (idx < 0) return {};
    const arc = this.state.activeArcs[idx]!;
    const chNum = Math.min(5, Math.max(1, arc.currentChapter));
    const chSpec = arc.chapters.find((c) => c.chapter === chNum) || arc.chapters[arc.chapters.length - 1]!;

    arc.airedChapters.push({
      chapter: chNum,
      airedAt: new Date().toISOString(),
      hosts: [...hosts],
      segmentTitle,
      recap: chSpec.beat,
    });
    arc.lastTouchedAt = new Date().toISOString();
    this.state.totalChaptersAired += 1;
    this.state.talksSinceArcAdvance = 0;

    let completedTitle: string | undefined;
    let mintedTitle: string | undefined;

    if (chNum >= 5) {
      completedTitle = arc.title;
      this.state.totalArcsCompleted += 1;
      this.state.completedHallOfFame = [
        {
          id: arc.id,
          season: arc.season,
          title: arc.title,
          leadHosts: [...arc.leadHosts],
          finaleRecap: chSpec.beat,
          completedAt: new Date().toISOString(),
        },
        ...this.state.completedHallOfFame,
      ].slice(0, 30);

      const replacement = await this.mintReplacementArc(deps);
      this.state.activeArcs[idx] = replacement;
      mintedTitle = replacement.title;
      console.log(`[story-arc] SAGA FINALE "${completedTitle}" completed! Minted new 5-chapter saga: "${mintedTitle}"`);
    } else {
      arc.currentChapter = chNum + 1;
    }

    await this.save();
    return { completedTitle, mintedTitle };
  }

  private async mintReplacementArc(deps: StoryArcUpdateDeps): Promise<SerializedStoryArc> {
    const nextSeason = Math.floor(this.state.totalArcsCompleted / 5) + 2;
    const usedTitles = new Set([
      ...this.state.activeArcs.map((a) => a.title.toLowerCase()),
      ...this.state.completedHallOfFame.map((h) => h.title.toLowerCase()),
    ]);

    if (deps.llmChat) {
      try {
        const sys = `You are the head comedy showrunner for NIX/FM (radio.nixfred.com), a 24/7 Atlanta Linux & local-AI talk radio station with 9 studio hosts (Marcus, Anna, Devon, Vera, Stuart, Maya, Claire, Nora, Larry).
Create ONE brand-new, hilarious, 100% grounded 5-chapter serialized studio story arc!
Return ONLY valid JSON object (no markdown):
{"title":"...","genre":"studio-mystery|sitcom-war|whodunit|creative-bet|meta-comedy","leadHosts":["Host1","Host2","Host3","Host4"],"premise":"...","chapters":[{"chapter":1,"stage":"hook","beat":"...","cliffhanger":"..."},{"chapter":2,"stage":"escalation","beat":"...","cliffhanger":"..."},{"chapter":3,"stage":"twist","beat":"...","cliffhanger":"..."},{"chapter":4,"stage":"showdown","beat":"...","cliffhanger":"..."},{"chapter":5,"stage":"epilogue","beat":"...","cliffhanger":"..."}]}
RULES: 100% grounded real-world studio/tech comedy (NO sci-fi lasers, NO heat death, NO quantum jargon).`;
        const usr = `USED SAGA TITLES (DO NOT REPEAT): ${[...usedTitles].join(' | ')}\nInvent 1 brand-new 5-chapter NIX/FM studio saga now!`;
        const raw = await deps.llmChat(sys, usr, 1100);
        const start = raw.indexOf('{');
        const end = raw.lastIndexOf('}');
        if (start >= 0 && end > start) {
          const parsed = JSON.parse(raw.slice(start, end + 1)) as Partial<SerializedStoryArc>;
          if (
            parsed.title &&
            !usedTitles.has(parsed.title.toLowerCase()) &&
            !/heat death|quantum|laser|cyborg/i.test(`${parsed.title} ${parsed.premise}`) &&
            Array.isArray(parsed.chapters) &&
            parsed.chapters.length === 5 &&
            Array.isArray(parsed.leadHosts) &&
            parsed.leadHosts.length >= 2
          ) {
            const slug = parsed.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28) || 'saga';
            return {
              id: `s${nextSeason}-${slug}-${Date.now().toString(36)}`,
              season: nextSeason,
              title: String(parsed.title).trim(),
              genre: (parsed.genre as SerializedStoryArc['genre']) || 'sitcom-war',
              leadHosts: parsed.leadHosts.map((h) => String(h).trim()).slice(0, 4),
              premise: String(parsed.premise || '').trim(),
              chapters: parsed.chapters.map((c, idx) => ({
                chapter: idx + 1,
                stage: (['hook', 'escalation', 'twist', 'showdown', 'epilogue'][idx] as ArcChapterSpec['stage']),
                beat: String(c.beat || '').trim(),
                cliffhanger: String(c.cliffhanger || '').trim(),
              })),
              currentChapter: 1,
              airedChapters: [],
            };
          }
        }
      } catch (err) {
        console.warn(`[story-arc] LLM saga mint failed (using reserve): ${(err as Error).message}`);
      }
    }

    // Reserve fallback
    const unusedReserve = SEASON_2_RESERVE_ARCS.find((r) => !usedTitles.has(r.title.toLowerCase())) || SEASON_2_RESERVE_ARCS[0]!;
    return {
      ...unusedReserve,
      id: `s${nextSeason}-${unusedReserve.id}-${Date.now().toString(36)}`,
      season: nextSeason,
      leadHosts: [...unusedReserve.leadHosts],
      chapters: unusedReserve.chapters.map((c) => ({ ...c })),
      currentChapter: 1,
      airedChapters: [],
    };
  }

  getStatus() {
    return {
      season: this.state.season,
      totalChaptersAired: this.state.totalChaptersAired,
      totalArcsCompleted: this.state.totalArcsCompleted,
      relationshipPairsMapped: RELATIONSHIP_MAP.size,
      activeArcs: this.state.activeArcs.map((a) => ({
        id: a.id,
        season: a.season,
        title: a.title,
        genre: a.genre,
        leadHosts: a.leadHosts,
        currentChapter: a.currentChapter,
        chaptersAired: a.airedChapters.length,
        latestBeat: a.chapters.find((c) => c.chapter === a.currentChapter)?.beat || '',
      })),
      recentGimmicks: this.state.recentGimmicks.slice(0, 6),
      completedHallOfFame: this.state.completedHallOfFame.slice(0, 10),
      updatedAt: this.state.updatedAt,
    };
  }
}

const CALLBACK_SIGNAL_RE =
  /\b(?:remember\s+when|last\s+time|earlier\s+today|earlier\s+tonight|ever\s+since|still\s+mad\s+about|speaking\s+of|that\s+gimmick|gimmick|rack\s+2|thermostat|espresso|cold\s*brew|holographic\s+gold\s+star|label\s+maker|firewall|sudo\s+token|change\s+ticket|ponce\s+city|audition|midi\s+controller|rgb\s+strip|decaf|3-pixel|three-pixel|cable\s+behind)\b/i;

const ALL_HOST_NAMES = ['Marcus', 'Anna', 'Devon', 'Vera', 'Stuart', 'Maya', 'Claire', 'Nora', 'Larry'];

/**
 * Deterministic safety net: checks whether a generated script actually contains at least ONE
 * callback / host-relationship / gimmick / story-arc reference. If an LLM got too dry and skipped it,
 * weaves ONE crisp, in-character callback quip cleanly into an early-mid banter turn!
 */
export function ensureMandatoryCallbackInTurns<T extends { name: string; text: string }>(
  turns: T[],
  opts: {
    hosts: string[];
    featuredGimmick?: AiredGimmickCallback | null;
    selectedArc?: SerializedStoryArc | null;
    selectedRelationship?: HostPairRelationship | null;
  },
): { turns: T[]; injected: boolean; reason?: string } {
  if (turns.length < 3) return { turns, injected: false };
  const boothLower = new Set(opts.hosts.map((h) => h.toLowerCase()));
  const otherHostNames = ALL_HOST_NAMES.filter((n) => !boothLower.has(n.toLowerCase()));
  const otherHostRe = otherHostNames.length
    ? new RegExp(`\\b(?:${otherHostNames.join('|')})\\b`, 'i')
    : null;

  const combined = turns.map((t) => t.text).join(' ');
  const hasCallbackSignal = CALLBACK_SIGNAL_RE.test(combined) || Boolean(otherHostRe && otherHostRe.test(combined));
  if (hasCallbackSignal) {
    return { turns, injected: false };
  }

  // Pick a snappy natural callback quip grounded in real station history (gimmick > active arc > pair inside joke)
  let quip = '';
  let reason = '';
  if (opts.featuredGimmick) {
    quip = `Speaking of studio chaos, I am still laughing about ${opts.featuredGimmick.hosts.join(' and ')} doing "${opts.featuredGimmick.title}" earlier on NIX/FM.`;
    reason = `gimmick:${opts.featuredGimmick.title}`;
  } else if (opts.selectedArc) {
    const ch = opts.selectedArc.chapters.find((c) => c.chapter === opts.selectedArc!.currentChapter) || opts.selectedArc.chapters[0]!;
    quip = `Honestly, that reminds me of "${opts.selectedArc.title}" in the studio right now - ${ch.beat}`;
    reason = `arc:${opts.selectedArc.id}#${ch.chapter}`;
  } else if (opts.selectedRelationship) {
    quip = `By the way, don't think I forgot our own studio history - ${opts.selectedRelationship.insideJoke}`;
    reason = `rel:${opts.selectedRelationship.pair.join('-')}`;
  } else {
    return { turns, injected: false };
  }

  const out = turns.map((t) => ({ ...t }));
  const targetIdx = Math.min(out.length - 2, Math.max(1, Math.floor(out.length / 2) - 1));
  const cur = out[targetIdx]!;
  const trimmed = cur.text.trim();
  cur.text = `${trimmed}${/[.!?]$/.test(trimmed) ? '' : '.'} ${quip}`;
  return { turns: out, injected: true, reason };
}
