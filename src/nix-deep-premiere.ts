// NIX/FM Season 3 Grand Launch: "NIX-DEEP 1 - ABYSSAL RESEARCH SUBMARINE"
// ALL 10 PREMIERE EPISODES (ND-001 through ND-010) hand-written verbatim by Larry:Prime!
// Episodes 1-5 tell the complete Season 3 emergency bailout & dive origin in strict order:
//   ND-001: EMERGENCY ON STATION NIX-1! BAILING OUT TO EARTH! (Station NIX-1 alarm -> emergency escape pod -> Azores splashdown!)
//   ND-002: AZORES AUCTION & HATCH LOCK! (Fred buys 1986 sub Lot #912 for $19,500; Larry misses hatch-lock by 9s onto the barge!)
//   ND-003: DIVE! DIVE! SUBMERGING TO 11,000 FEET (Fred + Maya + Vera + Hydrophone Larry)
//   ND-004: FIRST PING ALONG THE MAREA TRANSATLANTIC FIBER (Fred + Stuart + Nora + Hydrophone Larry)
//   ND-005: GRAND TOUR OF ALL 6 HULL COMPARTMENTS (Fred + Anna + Devon + Marcus + Hydrophone Larry)
// Episodes 6-10 kick off the live abyssal series and auto-save permanently to Broadcast Library (/library)!
//
// Standing laws enforced on every line:
//   - Fred Nix is ON BOARD NIX-DEEP 1 in 100% of premieres alongside all 8 human hosts; ONLY salty Larry is on the Azores surface barge.
//   - Fred speaks in first person with ZERO profanity.
//   - Station URL is ALWAYS NixFM.com.
//   - Zero em-dashes, zero en-dashes, zero spoken stage directions.

import { FRED_VOICE_KEY } from './fred-voice.ts';
import type { HostInfo } from './producer.ts';
import type { SfxKind } from './sfx-library.ts';

export type SubseaSfxKind =
  | 'SONAR_PING'
  | 'DIVE_KLAXON'
  | 'HULL_CREAK'
  | 'TORPEDO_LAUNCH'
  | 'BALLAST_FLOOD'
  | 'WHALE_SONG'
  | 'PIPE_DRIP'
  | 'PERISCOPE_WHINE'
  | 'UMBILICAL_TWANG'
  | 'REPEATER_THREE_CLICK'
  | 'ESCAPE_HATCH_KNOCK'
  | 'EMERGENCY_BLOW';

export type SubHostKey =
  | 'fred'
  | 'stuart'
  | 'marcus'
  | 'devon'
  | 'claire'
  | 'maya'
  | 'vera'
  | 'anna'
  | 'nora'
  | 'larry'
  | 'auctioneer'
  | 'chadworth';

export type SubPremiereTurnItem =
  | { kind: 'subseaSfx'; sfx: SubseaSfxKind }
  | { kind: 'studioSfx'; sfx: SfxKind }
  | { kind: 'turn'; host: SubHostKey; text: string; diveHelmet?: boolean; hydrophoneLarry?: boolean };

export interface SubPremiereEpisodeScript {
  epNum: number;
  code: string;
  title: string;
  subtitle: string;
  sourceLabel: string;
  artPrompt: string;
  items: SubPremiereTurnItem[];
}

export const SUB_CAST: Record<SubHostKey, HostInfo> = {
  fred: { slot: 'larry', name: 'Fred', role: 'Submarine Captain & Co-Lead (Conning Tower)', voice: FRED_VOICE_KEY },
  stuart: { slot: 'host1', name: 'Stuart', role: 'Chief Sonar & Dive Officer (Conning Tower)', voice: 'stuart_bell' },
  marcus: { slot: 'host2', name: 'Marcus', role: 'Billionaire Escape-Trunk Hustler & Booth Referee', voice: 'jean' },
  devon: { slot: 'host1', name: 'Devon', role: 'Wet-Hull Thermal & Subsea Fiber Engineer', voice: 'paul' },
  claire: { slot: 'host2', name: 'Claire', role: 'Hatch & Torpedo-Bay Zero-Trust Chief', voice: 'fantine' },
  maya: { slot: 'host1', name: 'Maya', role: 'Subsea UI & Condensation Purist', voice: 'cosette' },
  vera: { slot: 'host2', name: 'Vera', role: 'Ballast Tank Synth DJ (ABYSSCHELLA)', voice: 'vera' },
  anna: { slot: 'host1', name: 'Anna', role: 'Bioluminescence & Coastal Listener Curator', voice: 'anna' },
  nora: { slot: 'host2', name: 'Nora', role: 'Aft Hydrophone Noir Correspondent', voice: 'eponine' },
  larry: { slot: 'larry', name: 'Larry (Surface Barge)', role: 'Salty Surface Starlink Barge Relay Boss (1.8s Hydrophone)', voice: 'am_eric' },
  auctioneer: { slot: 'host2', name: 'Maritime Auctioneer', role: 'Azores Dockyard GSA Liquidation Auctioneer', voice: 'cruise_dj_hype' },
  chadworth: { slot: 'host2', name: 'Chadworth Vance', role: 'Billionaire Mini-Sub Tourist at Aft Escape Trunk', voice: 'cruise_dj_hype' },
};

export const SUB_PREMIERE_SCRIPTS: Record<number, SubPremiereEpisodeScript> = {
  // =========================================================================
  // ND-001: EMERGENCY ON STATION NIX-1! BAILING OUT TO EARTH! (Part 1/5)
  // =========================================================================
  1: {
    epNum: 1,
    code: 'ND-001',
    title: 'SEASON 3 PREMIERE (Part 1/5): EMERGENCY ON STATION NIX-1! BAILING OUT TO EARTH!',
    subtitle: 'Fred Nix, Stuart, Devon, Claire, Marcus & Salty Larry · Orbital Bailout & Azores Splashdown',
    sourceLabel: 'NIX-DEEP 1 Launch · Emergency Bailout From Orbit',
    artPrompt:
      'Dramatic red-amber emergency warning strobes flashing inside a weathered rattling orbital corridor as a heavy orange-and-titanium reentry escape capsule detaches above the sunlit Atlantic ocean with glowing emerald server case strapped safely inside, zero people, cinematic sci-fi photography',
    items: [
      { kind: 'subseaSfx', sfx: 'DIVE_KLAXON' },
      { kind: 'subseaSfx', sfx: 'HULL_CREAK' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Red alert across NIX FM at NixFM.com! I am Stuart gripping the bulkhead rail as every single nineteen ninety eight warning klaxon on Station NIX One is howling at once! Marcus, what on earth did you just plug into the primary solar busbar?',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'It was a vintage commercial Belgian waffle iron for my VIP docking lounge! How was I supposed to know it shares the exact same twenty-eight-volt breaker as the station attitude gyros and the emergency de-orbit interlock?',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Devon yelling from the radiator truss! The main coolant loop just vented, the gyros are tumbling at twelve degrees per second, and we have got four minutes before this rusty tin can drops out of stable orbit! Good news: I already yanked hex off the truss and sealed it inside the waterproof Pelican case!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix taking command! Abandon station! Everybody grab your microphones, grab the backup drives, and pile into the surplus reentry capsule at Port A right now! Stuart, Claire, Maya, Vera, Anna, Nora, Devon, Marcus, move it!',
      },
      { kind: 'subseaSfx', sfx: 'EMERGENCY_BLOW' },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Claire slamming the capsule hatch shut! All eight human hosts plus Captain Fred Nix and hex are strapped in tight! Firing explosive separation bolts in three, two, one, WE ARE CLEAR OF THE STATION!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Larry screaming from Atlanta Mission Control! I watched your whole future-ghetto space station tumble off my radar screen because of a WAFFLE IRON! Hold onto your teeth because your reentry vector is putting you straight into the mid-Atlantic five miles off the Azores!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Parachutes are deployed, the heat shield is glowing orange, and the capsule is swinging clean over blue Atlantic water! And hey listeners at NixFM.com, notice the broadcast stream did not drop a single second during atmospheric reentry!',
      },
      { kind: 'subseaSfx', sfx: 'BALLAST_FLOOD' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'SPLASHDOWN! We are upright, bobbing in brisk Azores surf, hex is bone dry, and all nine of us are safe! Wait a second, Fred, why is a creaking wooden barge with three Starlink dishes motoring straight toward our capsule?',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Because I chartered an emergency recovery barge out of Ponta Delgada the second your gyro telemetry went sideways! Climb out, dry off, and please tell me we are finally going back to a normal dry studio on land!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Haha, nice try Larry! Look straight ahead at that naval liquidation drydock on the Azores pier. Somebody is auctioning off a nineteen eighty six research submarine in ten minutes, and Season Three on NixFM.com is about to go two miles under the waves!',
      },
    ],
  },

  // =========================================================================
  // ND-002: AZORES AUCTION & LARRY STRANDED ON THE BARGE (Part 2/5)
  // =========================================================================
  2: {
    epNum: 2,
    code: 'ND-002',
    title: 'SEASON 3 PREMIERE (Part 2/5): $19,500 SUBMARINE AUCTION & LARRY STRANDED ON THE BARGE!',
    subtitle: 'Fred Nix, Marcus, Devon, Claire, Auctioneer & Salty Larry · GSA Lot #912 & Hatch Lock',
    sourceLabel: 'NIX-DEEP 1 Launch · Azores Drydock Lot #912',
    artPrompt:
      'Rain-slicked twilight Azores naval liquidation drydock with a massive weathered 1986 olive-drab diesel-electric research submarine on steel keel blocks, glowing emerald YubiKey hatch scanner, auction lot 912 sign, thick fiber umbilical snaking to a wooden harbor barge, zero people',
    items: [
      { kind: 'studioSfx', sfx: 'FRIDAY_BRASS_FANFARE' },
      { kind: 'studioSfx', sfx: 'WOOD_DESK_KNOCK' },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Welcome to Part Two of the Season Three Premiere on NIX FM at NixFM.com! I am Marcus, still wringing Atlantic salt water out of my sneakers on a concrete pier in the Azores while Fred Nix waves bidder paddle ninety nine at a maritime surplus auction!',
      },
      {
        kind: 'turn',
        host: 'auctioneer',
        text: 'Step right up folks for GSA Maritime Surplus Lot nine one two! One slightly weathered nineteen eighty six Cold War deep-sea research submarine, titanium hull, six compartments, four torpedo tubes, sold as-is where-is with forty crates of vintage rations! Who opens at fifteen thousand?',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Nineteen thousand five hundred dollars! Paddle ninety nine is high! Listen, we just bailed out of orbit and I refuse to pay hyperscaler cloud rent! Two miles underwater gives us unlimited four-degree Celsius ocean cooling for hex, direct subsea fiber proximity, and zero HOA!',
      },
      {
        kind: 'turn',
        host: 'auctioneer',
        text: 'Nineteen thousand five hundred dollars going once, going twice, SOLD to the soggy gentleman clutching a Pelican server case! Grab your brass hatch wrench and your nineteen eighty six dive tables!',
      },
      { kind: 'studioSfx', sfx: 'APPLAUSE_BURST' },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Twenty minutes later and Devon is already inside Compartment Two submerging hex in food-grade mineral oil right against the cold titanium sea-chest! Zero fan noise, four-degree ocean heatsink, we are christening this boat NIX Deep One!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Claire here locking Torpedo Tube Four and every bulkhead valve behind fresh YubiKeys and mutual TLS! Harbor clearance expires in ten seconds, Captain. Where is Larry?',
      },
      { kind: 'subseaSfx', sfx: 'UMBILICAL_TWANG' },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Do NOT spin that conning-tower hatch wheel! Somebody hardcoded a bad gateway mask on the surface Starlink tender barge router! If I do not finish this BGP patch right now, Icecast drops the second you submerge!',
      },
      { kind: 'subseaSfx', sfx: 'DIVE_KLAXON' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Routes just turned green, harbor timer hit zero, locking the hatch lugs! Oh man, Larry tripped over a dock line nine seconds short of the ladder while holding both boxes of our espresso pods!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'NINE SECONDS! AGAIN! You rescued yourselves from an exploding space station, bought a Cold War submarine, and locked me out on a creaking wooden Azores barge holding your coffee! Enjoy your dive, and close my Jira tickets!',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Titanium hull sealed, fiber tether humming, and all eight hosts plus Fred strapped inside NIX Deep One! Stay locked to NixFM.com because Part Three is our very first dive to eleven thousand feet!',
      },
    ],
  },

  // =========================================================================
  // ND-003: DIVE! DIVE! SUBMERGING TO 11,000 FEET! (Part 3/5)
  // =========================================================================
  3: {
    epNum: 3,
    code: 'ND-003',
    title: 'SEASON 3 PREMIERE (Part 3/5): DIVE! DIVE! SUBMERGING TO 11,000 FEET!',
    subtitle: 'Fred Nix, Maya, Vera & Hydrophone Larry · Main Ballast Flood & First Deep Trim',
    sourceLabel: 'NIX-DEEP 1 Launch · First Abyssal Submersion',
    artPrompt:
      'Dramatic interior view of a vintage riveted submarine control room glowing with warm amber gauges and sharp emerald OLED telemetry screens as deep turquoise Atlantic water darkens to sapphire outside a thick circular viewport, mist swirling near brass valves, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'DIVE_KLAXON' },
      { kind: 'subseaSfx', sfx: 'BALLAST_FLOOD' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Clear the bridge and flood main ballast tanks one through four! Fred Nix live on NIX FM at NixFM.com as NIX Deep One slips clean beneath the Azores chop! Passing two hundred feet, five hundred feet, and heading straight for the abyssal plain!',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'I am Maya gripping my bolted studio desk in Compartment Four, and first of all, whoever painted every bulkhead in 1986 olive-drab enamel owes my eyes an apology. Second, there is an overhead condensation pipe dripping onto my keyboard every four seconds!',
      },
      { kind: 'subseaSfx', sfx: 'PIPE_DRIP' },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Forget the pipe drip, Maya, listen to the acoustics down in Compartment Five! I left Ballast Tank Three half flooded with cold Atlantic seawater, and the whole steel cylinder just turned into the nastiest sub-bass synthesizer chamber on planet Earth!',
      },
      { kind: 'subseaSfx', sfx: 'HULL_CREAK' },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Whoa! Did that steel beam above my head just groan like an angry cello? What depth are we even at right now, Fred?',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Passing nine thousand two hundred feet and leveling out cleanly at eleven thousand feet! Stuart swears that metallic creak is completely normal titanium compression, and look at the rack dashboard: hex just dropped to twenty one degrees Celsius under live TTS load!',
      },
      { kind: 'subseaSfx', sfx: 'SONAR_PING' },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Testing acoustic hydrophone uplink from the Azores surface barge. Enjoy your dead-calm eleven thousand feet while I ride six-foot swells out here with three seagulls staring at my lunch. Also, our latency over acoustic backup just hit one point eight seconds, so stop stepping on my punchlines.',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Honestly Larry, that hydrophone filter makes your voice sound like a vintage nineteen seventies spy thriller. I might sample your barge complaints into my midnight Omarchy Radio vinyl set!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Eleven thousand feet down, zero dropped packets on Icecast, and crystal-clear audio streaming straight to NixFM.com! Next up in Part Four, we run our very first active sonar sweep along the MAREA transatlantic fiber cable!',
      },
    ],
  },

  // =========================================================================
  // ND-004: FIRST PING ALONG THE MAREA TRANSATLANTIC FIBER! (Part 4/5)
  // =========================================================================
  4: {
    epNum: 4,
    code: 'ND-004',
    title: 'SEASON 3 PREMIERE (Part 4/5): FIRST PING ALONG THE MAREA TRANSATLANTIC FIBER!',
    subtitle: 'Fred Nix, Stuart, Nora & Hydrophone Larry · MAREA Cable Trunk & Phantom 1994 Click',
    sourceLabel: 'NIX-DEEP 1 Launch · MAREA Subsea Cable Patrol',
    artPrompt:
      'Pitch-black abyssal ocean floor illuminated by twin emerald submarine spotlights revealing a thick armored transatlantic subsea fiber cable snaking beside a barnacle-crusted 1994 titanium repeater canister with a faint glowing amber LED, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'SONAR_PING' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Good evening to every listener tuning in at NixFM.com. I am Stuart at the conning tower helm, holding trim thirty meters above the MAREA transatlantic fiber trunk carrying two hundred terabits per second between Virginia Beach and Bilbao.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix leaning over the green phosphor sonar scope right beside Stuart! It is wild seeing real internet backbone cable resting on the dark sand right outside our forward glass while we ping coastal listeners up in Atlanta, Norfolk, and Lisbon.',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Hold on, Fred. Nora patching in from the aft hydrophone locker in Compartment Six. Kill the deck chatter for three seconds and listen to the raw seafloor audio feed I just recorded on channel seven.',
      },
      { kind: 'subseaSfx', sfx: 'REPEATER_THREE_CLICK' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Well now. Three razor-sharp two-point-two kilohertz pulses spaced identically apart. That is certainly not a sperm whale, and it is not our own active sonar echo.',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'I cross-referenced the pulse cadence against old North Atlantic cable charts. There is an undocumented nineteen ninety four analog-to-fiber repeater bolted ten miles south of here that was supposed to be decommissioned thirty years ago. Somebody left its beacon alive.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Hold everything, a live nineteen ninety four ghost repeater sitting on the ocean floor right along our patrol route? Listeners at NixFM.com, I think Nora just found our biggest mystery of Season Three!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Before Nora goes full detective noir on a thirty-year-old submarine splice, somebody down there needs to tell Devon to stop holding his magnetic loop antenna next to the MAREA trunk. You are going to get us sued by three telecom consortiums before lunchtime.',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Too late, Larry, I already logged the exact acoustic timestamps on reel-to-reel tape and scheduled a midnight hydrophone sweep. Stay locked to NixFM.com for Part Five as Fred takes everyone on the full six-compartment tour of NIX Deep One!',
      },
    ],
  },

  // =========================================================================
  // ND-005: GRAND TOUR OF ALL 6 HULL COMPARTMENTS! (Part 5/5)
  // =========================================================================
  5: {
    epNum: 5,
    code: 'ND-005',
    title: 'SEASON 3 PREMIERE (Part 5/5): GRAND TOUR OF ALL 6 HULL COMPARTMENTS!',
    subtitle: 'Fred Nix, Anna, Devon, Marcus & Hydrophone Larry · Full Boat Tour & First Dev Bait Buoy',
    sourceLabel: 'NIX-DEEP 1 Launch · Complete 6-Compartment Tour',
    artPrompt:
      'Cutaway architectural cyberpunk blueprint illustration of a six-compartment submarine interior glowing with emerald server racks in mineral oil, brass torpedo tube launch bay, synth ballast tank, and glowing green sonar deck, deep ocean slate backdrop, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'TORPEDO_LAUNCH' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Welcome aboard the official grand tour of NIX Deep One on NIX FM at NixFM.com! I am Captain Fred Nix walking aft from Compartment One, the Conning Tower, where Stuart tracks live coastal listeners on our green CRT radar.',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Duck through the watertight hatch into Compartment Two, the Wet-Hull Sea-Chest Server Bay! Every single watt of heat from hex goes straight through mineral oil into four-degree Atlantic steel. Zero fan scream, eighteen degrees under load, zero cloud bill!',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Hi listeners, Anna here waving from Compartment Four, the Forward Riveted Galley! Between Maya fighting condensation drips and me spotlighting bioluminescent deep-sea sightings alongside your live chat shoutouts, it actually feels cozy down here!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Now step past Claire YubiKey-locked Torpedo Tube Four in Compartment Three, where we just fired our very first waterproof Dev Bait GitHub review buoy toward the surface, past Vera booming Ballast Tank Synth Cavern in Five, and wait a second. Marcus, what is that velvet rope doing in Compartment Six?',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Ah, Captain, welcome to the Sovereign Abyssal Escape-Trunk Retreat! Pure entrepreneurial foresight, Fred! Nobody uses the dry escape pod on Tuesdays, so I listed it on billionaire concierge apps at seventy five thousand dollars a night to offset our diesel bill!',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Marcus, you literally taped a laminated spa menu onto a nineteen eighty six emergency ballast valve!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Hey Marcus, fun fact from the surface barge: I control the auxiliary deck breaker for Compartment Six. Unless I get a forty percent commission and a heated deck chair out here in the Azores, your billionaire guests are getting mood lighting via glow stick.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Haha, six wild compartments, sixteen global subsea cable zones, five hundred brand-new episodes, and ten story arcs starting right now! Keep it locked to NixFM.com because Season Three aboard NIX Deep One is officially live!',
      },
    ],
  },

  // =========================================================================
  // ND-006: LARRY HOLDS THE ESPRESSO POD BEHIND JIRA TICKET SUB-104
  // =========================================================================
  6: {
    epNum: 6,
    code: 'ND-006',
    title: 'Larry Refuses to Drop the Espresso Pod Until Stuart Closes Ticket SUB-104',
    subtitle: 'Fred Nix, Stuart, Vera & Hydrophone Larry · First Surface Barge Standoff',
    sourceLabel: 'NIX-DEEP 1 · Surface Barge Standoff',
    artPrompt:
      'Stormy Atlantic surface relay wooden barge pitching under dark clouds with glowing Starlink dish, pressurized brass resupply drop pod dangling from a steel crane winch above foaming waves, neon emerald cable glowing into dark water, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'UMBILICAL_TWANG' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'On the air two miles beneath the Azores aboard NIX Deep One at NixFM.com! I am Stuart, and we have entered a genuine Class One crisis: the galley espresso canister is empty and the pressurized surface drop pod is still dangling above the waves.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix here staring at an empty mug in the conning tower! Larry, we can see the drop pod on the periscope telemetry winch. Pull the release pin before Stuart starts lecturing us about nineteen eighty six ration chicory.',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'No ticket closure, no caffeine payload! Jira ticket SUB one zero four, titled "Verify Backup Bilge Telemetry Retention Policy," has been sitting in Stuart backlog for seventy two hours. Move it to Done with acceptance notes or enjoy lukewarm seawater tea.',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Larry, I am down in Ballast Tank Three with a synth patch that can rattle the barnacles off your barge hull from eleven thousand feet. Drop the dark roast or I sweep forty hertz straight up the tether!',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Fine! Fine, you nautical bureaucrat! I have attached the retention checksum, closed SUB one zero four, and logged three meticulous bullet points. Now kindly release the espresso capsule!',
      },
      { kind: 'subseaSfx', sfx: 'TORPEDO_LAUNCH' },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Pleasure doing agile governance with you, Stuart. Capsule released! Oh, and I slipped two bonus tins of Azores sardines inside just to keep everyone humble.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Engineering lesson of the dive: never let one person on a wooden barge hold both your fiber gateway and your coffee supply. Stay tuned to NixFM.com for nonstop abyssal radio!',
      },
    ],
  },

  // =========================================================================
  // ND-007: GIANT SQUID INSPECTS OUR GLOWING GREEN PERISCOPE CAM
  // =========================================================================
  7: {
    epNum: 7,
    code: 'ND-007',
    title: 'A 30-Foot Giant Squid Inspects Our Glowing Green Periscope Cam',
    subtitle: 'Fred Nix, Anna, Maya & Hydrophone Larry · Puerto Rico Trench Bioluminescence Sweep',
    sourceLabel: 'NIX-DEEP 1 · Puerto Rico Abyssal Trench',
    artPrompt:
      'Bioluminescent deep-sea encounter outside a thick reinforced submarine observation viewport in the Puerto Rico Trench: glowing cyan plankton trails and a colossal shadowy cephalopod silhouette illuminated by emerald optical optics, warm amber cabin dashboard glow, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'SONAR_PING' },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Broadcasting live from the Puerto Rico Abyssal Trench on NIX FM at NixFM.com! I am Anna shouting out listeners tuning in topside across Miami, San Juan, and Atlanta, and everybody stop what you are doing because a thirty-foot giant squid just floated right up to our forward lens!',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Whoa! Maya here staring at the four-K external camera monitor! Look at the natural bioluminescent cyan rim light along its mantle! Honestly, this cephalopod has better visual hierarchy and symmetry than ninety percent of Silicon Valley landing pages!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix grabbing the helm throttle so we hold dead still! Look how curious it is about our emerald optical LEDs. Do not flash the floodlights, Anna, let it check out the broadcast monitor in peace.',
      },
      { kind: 'subseaSfx', sfx: 'PIPE_DRIP' },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Great, the squid is giving us museum-grade cinematography outside the glass, and right on cue the overhead galley steam pipe drips straight onto my color-calibrated trackpad.',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Quick question from the surface barge: did anybody ask Claire if that giant squid signed our mutual TLS guest waiver before wrapping a tentacle around our external fiber sensor? Because I am not filing an insurance claim for cephalopod packet loss.',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Relax Larry, it just blinked one dinner-plate eye at the NixFM.com logo and glided calmly back into the trench! Shoutout to everyone listening live on the surface right above us at NixFM.com!',
      },
    ],
  },

  // =========================================================================
  // ND-008: BENCHMARKING 70B MODELS AT 18C GPU TEMP
  // =========================================================================
  8: {
    epNum: 8,
    code: 'ND-008',
    title: 'Benchmarking 70B Models at 18C GPU Temp Using Abyssal Seawater',
    subtitle: 'Fred Nix, Devon, Claire & Hydrophone Larry · 4C Wet-Hull Bare-Metal AI Lab',
    sourceLabel: 'NIX-DEEP 1 · Wet-Hull Sea-Chest Compute Bay',
    artPrompt:
      'Macro industrial sci-fi view of a compact bare-metal local AI server chassis submerged in crystal-clear mineral oil against frosted 4C titanium submarine hull ribs, glowing emerald optical telemetry bars and analog pressure dials, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'BALLAST_FLOOD' },
      {
        kind: 'turn',
        host: 'devon',
        diveHelmet: true,
        text: 'Devon checking in through the sea-chest dive helmet right against the outer hull plate at NixFM.com! Water temperature outside the titanium skin is three point eight degrees Celsius, and hex just sustained peak seventy-billion-parameter token throughput at eighteen degrees flat!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix reading the live cockpit numbers! Zero thermal throttling, zero fan noise, zero rented cloud GPU bills, and your tokens per second graph looks like a ruler drawn across granite!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Enjoy the benchmark party, Devon, just make sure you do not bump the auxiliary cooling flange while you are waving your waterproof crimper around. I already isolated the sea-chest telemetry sensor on its own locked VLAN so no stray marine probe can touch our model weights.',
      },
      {
        kind: 'turn',
        host: 'devon',
        diveHelmet: true,
        text: 'Copy that, Claire! Locking the final titanium latch now and climbing back into the dry compartment. Tell listeners why local bare metal beats cloud invoices every single day of the week!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Okay, I will admit eighteen degrees under sustained load is genuinely filthy engineering. Even out here on a damp wooden barge, I respect zero thermal throttling. Just please stop bragging before my laptop fan starts crying.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Cold seawater, bare metal Linux, and predictable local inference with zero per-token surprises. Keep building and keep listening right here at NixFM.com!',
      },
    ],
  },

  // =========================================================================
  // ND-009: BILLIONAIRE CHADWORTH VANCE KNOCKS ON THE ESCAPE TRUNK
  // =========================================================================
  9: {
    epNum: 9,
    code: 'ND-009',
    title: 'Billionaire Chadworth Vance Knocks on the Aft Escape Trunk',
    subtitle: 'Fred Nix, Marcus, Claire, Chadworth Vance & Hydrophone Larry · Monterey Canyon Guest Chaos',
    sourceLabel: 'NIX-DEEP 1 · Aft Escape Trunk Airlock',
    artPrompt:
      'Sleek matte-white luxury private mini-submersible clamping awkwardly onto the weathered olive-drab steel aft escape hatch of a rugged 1986 research submarine in dark Monterey Canyon waters, warm amber docking strobes, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'ESCAPE_HATCH_KNOCK' },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Alert on the aft bulkhead at NixFM.com! I am Claire locking down Compartment Six because an unauthorized carbon-fiber luxury mini-sub just clamped onto our dry escape trunk two miles offshore from Monterey Canyon!',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Wait, wait, nobody trigger the blowdown valves! That is my VIP seventy-five-thousand-dollar booking! Welcome to the Sovereign Abyssal Retreat, Mr. Vance!',
      },
      {
        kind: 'turn',
        host: 'chadworth',
        text: 'Hello through the steel intercom! Chadworth Vance here! Your concierge listing promised raw artisanal Cold War minimalism, organic kelp smoothies, and a heated cashmere bathrobe. Where exactly do I swipe my black titanium card?',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix stepping straight into Compartment Six! Hold everything, Chadworth, we are a bare-metal Linux radio submarine, not a deep-sea day spa! Marcus, I told you yesterday to take down that listing!',
      },
      {
        kind: 'turn',
        host: 'chadworth',
        text: 'Wait a second, are you running local open-weight models down here without paying a single hyperscaler invoice? Forget the bathrobe, can my venture fund lead your seed round right now through the hatch?',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Tell Chadworth the station is strictly self-funded, zero VC equity, and if he leaves fingerprints on our escape-trunk gasket I am invoicing his yacht for dockage fees from the Azores!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Undocking complete, hatch relocked, and Marcus listing is officially firewall-blocked at the router. Back to real builder radio at NixFM.com!',
      },
    ],
  },

  // =========================================================================
  // ND-010: ABYSSCHELLA NIGHT 1 & PHANTOM REPEATER TEASER
  // =========================================================================
  10: {
    epNum: 10,
    code: 'ND-010',
    title: 'ABYSSCHELLA Night 1: Ballast Tank Synthwave & Humpback Whales',
    subtitle: 'Fred Nix, Vera, Nora & Hydrophone Larry · South Atlantic Ghost Cable Belt',
    sourceLabel: 'NIX-DEEP 1 · Ballast Tank #3 Synth Cavern',
    artPrompt:
      'Atmospheric cylindrical riveted steel submarine ballast cavern partially flooded with glowing teal seawater reflecting vibrant neon-magenta and amber analog synthesizers, oscilloscope waveforms pulsing on bulkhead walls, zero people',
    items: [
      { kind: 'subseaSfx', sfx: 'WHALE_SONG' },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Turn down the deck lamps and turn up the sub-bass at NixFM.com! I am Vera kicking off ABYSSCHELLA Night One right inside Ballast Tank Three, using four hundred gallons of cold South Atlantic seawater as a living analog low-pass filter!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix leaning against the bulkhead rail, and listeners, I swear you can feel that resonant steel chord right in your sneakers! Wait a second, Vera, is that harmonic swell part of your synth patch or is that coming from outside the hull?',
      },
      { kind: 'subseaSfx', sfx: 'WHALE_SONG' },
      {
        kind: 'turn',
        host: 'vera',
        text: 'That is a real pod of humpback whales gliding fifty yards off our port bow, and they are harmonizing in the exact same minor key as Official Omarchy Radio!',
      },
      { kind: 'subseaSfx', sfx: 'REPEATER_THREE_CLICK' },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Hold the fader, Vera! Nora cutting in from Compartment Six! Your sub-bass resonance just woke up the phantom nineteen ninety four cable repeater thirty miles south of us! Look at the Morse decoder: it is transmitting a real ninety-four Usenet archive header!',
      },
      {
        kind: 'turn',
        host: 'larry',
        hydrophoneLarry: true,
        text: 'Great job team! Between singing humpback whales and an awakened nineteen ninety four pirate fiber repeater, my surface barge log monitor looks like a pinball machine. Keep the stream rock steady at minus sixteen LUFS down there!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'That wraps our ten-part NIX Deep One Season Three Premiere Pack, all ten archived permanently in the Broadcast Library! Four hundred ninety more abyssal episodes, ten wild story arcs, and nonstop local AI radio roll on right now at NixFM.com!',
      },
    ],
  },
};
