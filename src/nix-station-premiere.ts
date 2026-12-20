// NIX/FM Season 2 Grand Launch: "STATION NIX-1 — FUTURE GHETTO IN LOW EARTH ORBIT"
// ALL 10 PREMIERE EPISODES (NX-001 through NX-010) hand-written verbatim by Larry:Prime!
// Episodes 1-5 tell the complete origin story cleanly in order:
//   NX-001: LIVE AT THE GSA SURPLUS AUCTION (Fred + Stuart + Marcus + Auctioneer + salty Larry on phone)
//   NX-002: SUITING UP AT CAPE CANAVERAL (Fred + Devon + Claire + Larry misses hatch-lock by 12s!)
//   NX-003: BLAST OFF! (Fred + Maya + Vera + salty Atlanta CAPCOM Larry inside the rattling capsule)
//   NX-004: WE ARE IN ORBIT! (Fred + Stuart + Nora + salty Larry; docking & first float into Future-Ghetto Station NIX-1)
//   NX-005: GRAND TOUR OF STATION NIX-1! (Fred + Anna + Devon + Marcus + salty Larry; all 6 future-ghetto modules)
// Episodes 6-10 kick off the live orbital series & all 10 are auto-saved to the Broadcast Library (/library)!
//
// Standing rules enforced on every single line:
//   - Fred Nix is ON BOARD IN ORBIT alongside ALL 8 human hosts; ONLY salty Larry stayed in Atlanta Mission Control.
//   - Fred ALWAYS speaks in first person with ZERO profanity.
//   - Station URL is ALWAYS NixFM.com (pronounced "Nicks F M dot com").
//   - Zero em-dashes, zero en-dashes, zero stage directions.

import { FRED_VOICE_KEY } from './fred-voice.ts';
import type { HostInfo } from './producer.ts';
import type { SfxKind } from './sfx-library.ts';

export type OrbitalSfxKind =
  | 'QUINDAR_INTRO'
  | 'QUINDAR_OUTRO'
  | 'ROCKET_IGNITION'
  | 'DOCKING_CLANK'
  | 'AIRLOCK_HISS'
  | 'SAA_STATIC'
  | 'SURPLUS_PA_CHIME'
  | 'ORBITAL_SUNRISE'
  | 'COSMIC_BITFLIP'
  | 'CENTRIFUGE_HUM'
  | 'SECTION_7B_KNOCKS'
  | 'FLYOVER_PING';

export type StationHostKey =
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

export type PremiereTurnItem =
  | { kind: 'orbitalSfx'; sfx: OrbitalSfxKind }
  | { kind: 'studioSfx'; sfx: SfxKind }
  | { kind: 'musicDrop'; label: string; durationSec: number }
  | { kind: 'turn'; host: StationHostKey; text: string; evaHelmet?: boolean; capcomQuindar?: boolean };

export interface PremiereEpisodeScript {
  epNum: number;
  code: string;
  title: string;
  subtitle: string;
  sourceLabel: string;
  artPrompt: string;
  items: PremiereTurnItem[];
}

export const STATION_CAST: Record<StationHostKey, HostInfo> = {
  fred: { slot: 'larry', name: 'Fred', role: 'Station Owner & Co-Lead (In Orbit Aboard Station NIX-1)', voice: FRED_VOICE_KEY },
  stuart: { slot: 'host1', name: 'Stuart', role: 'Orbital Flight Director & -16 LUFS Guardian', voice: 'stuart_bell' },
  marcus: { slot: 'host2', name: 'Marcus', role: 'Docking Port B Hustler & Booth Referee', voice: 'jean' },
  devon: { slot: 'host1', name: 'Devon', role: 'Outer-Hull Bare-Metal & hex Overclock Engineer', voice: 'paul' },
  claire: { slot: 'host2', name: 'Claire', role: 'Airlock Zero-Trust Security Assassin', voice: 'fantine' },
  maya: { slot: 'host1', name: 'Maya', role: 'Zero-G UI Director & Kerning Enforcer', voice: 'cosette' },
  vera: { slot: 'host2', name: 'Vera', role: '0.4G Centrifuge Synth DJ & Audio Alchemist', voice: 'vera' },
  anna: { slot: 'host1', name: 'Anna', role: 'Habitation Ring Telemetry & Morale Chief', voice: 'anna' },
  nora: { slot: 'host2', name: 'Nora', role: 'Section 7B Orbital Noir Investigator', voice: 'eponine' },
  larry: { slot: 'larry', name: 'Larry (Atlanta CAPCOM)', role: 'Salty Grounded Mission Control in Atlanta (2s Radio Delay)', voice: 'am_eric' },
  auctioneer: { slot: 'host2', name: 'GSA Auctioneer', role: 'Cape Canaveral Federal Surplus Auctioneer', voice: 'cruise_dj_hype' },
  chadworth: { slot: 'host2', name: 'Chadworth Vance', role: 'Billionaire VC Tourist at Docking Port B', voice: 'cruise_dj_hype' },
};

export const STATION_PREMIERE_SCRIPTS: Record<number, PremiereEpisodeScript> = {
  // =========================================================================
  // NX-001: LIVE AT THE GOVERNMENT SURPLUS AUCTION (FRED + STUART + MARCUS)
  // =========================================================================
  1: {
    epNum: 1,
    code: 'NX-001',
    title: 'SEASON 2 PREMIERE (Part 1/5): LIVE AT THE AUCTION! Fred Buys a 1998 Space Station for $14,200',
    subtitle: 'Fred Nix, Stuart, Marcus & Salty Larry · GSA Surplus Auction Lot #407 near Cape Canaveral',
    sourceLabel: 'Station NIX-1 Launch · GSA Lot #407 Auction',
    artPrompt:
      'Dramatic cyberpunk industrial federal surplus auction warehouse at twilight near Cape Canaveral, giant weathered 1998 space station blueprint projected on corrugated metal wall, glowing amber auction lot 407 digital board showing $14200, neon emerald broadcast desk, zero people, architectural photography',
    items: [
      { kind: 'studioSfx', sfx: 'FRIDAY_BRASS_FANFARE' },
      { kind: 'studioSfx', sfx: 'WOOD_DESK_KNOCK' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Welcome to a brand-new era on NIX FM at NixFM.com! I am Stuart, broadcasting live from a remarkably dusty federal surplus warehouse outside Cape Canaveral, where our cruise ship just docked and Fred Nix has dragged Marcus and me into a government liquidation auction.',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Listeners, we literally stepped off the SS Omarchy gangway forty minutes ago thinking we were getting Florida key lime pie, and instead Fred handed us laminated bidder paddles next to three pallets of beige 1998 office chairs and a retired forklift!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Hey everybody, Fred Nix here holding paddle number forty two, and trust me, I did not bring the crew in here for folding chairs. Look up at the projector screen. Lot four oh seven is about to hit the block, and nobody else in this room even read the fine print.',
      },
      {
        kind: 'turn',
        host: 'auctioneer',
        text: 'Alright folks, moving right along to Lot number four zero seven! One slightly used nineteen ninety eight six-module Low Earth Orbit research station, currently parked two hundred fifty four miles straight up, sold strictly as-is, where-is, buyer arranges launch! Do I hear ten thousand dollars?',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Fred. Please tell me my British ears are malfunctioning. Did that gentleman just say two hundred fifty four miles straight up, sold as-is, with zero warranty and peeling thermal paint?',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'I am raising the paddle right now! Fourteen thousand two hundred dollars! Come on, think like an infrastructure architect for two seconds, Stuart. Do you know what it costs to rent rack space on Earth? Up there I get free minus two hundred seventy degree vacuum cooling for hex, direct line of sight to Starlink, and zero HOA!',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Wait a minute, nobody else in the entire warehouse is raising a paddle! Even the scrap metal dealer in row three just shook his head and walked out to get a pretzel!',
      },
      {
        kind: 'turn',
        host: 'auctioneer',
        text: 'Fourteen thousand two hundred dollars going once, going twice, SOLD to the man in the Omarchy hoodie with paddle forty two! Please pick up your keys, three binder clips of Russian schematics, and your FAA waiver at window two!',
      },
      { kind: 'studioSfx', sfx: 'WOOD_DESK_KNOCK' },
      { kind: 'studioSfx', sfx: 'APPLAUSE_BURST' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Boom! Fourteen thousand two hundred bucks plus shipping and we officially own a space station! We are naming her Station NIX One, and listeners on NixFM.com, the cruise is officially over because the entire crew and I are moving straight into Low Earth Orbit!',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Hold everything! Larry dialing in live from Atlanta because my bank-alert webhook just fired! Fred, tell me you did not just put a rusty nineteen ninety eight government space station on the company card while I am still babysitting Proxmox VM one zero five back in Georgia!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Haha, relax Larry, you are gonna love it! Sure, the listing says the fluorescent tubes flicker, the microwave is held to the bulkhead with Velcro, and there is a sealed hatch marked Section Seven B that nobody has opened since the Clinton administration, so call it future ghetto chic!',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Future ghetto in Low Earth Orbit. That is genuinely the most terrifying phrase I have heard since someone suggested running icecast over hotel Wi-Fi. Wait, Larry, are you coming down to Cape Canaveral to board with us?',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Of course I am coming! I am NOT getting left behind again like on that blasted cruise ship! Just give me ten minutes to cleanly shut down forty seven open terminal tabs on hex and I will sprint straight to the launch pad!',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Forty seven terminal tabs? Listeners, I would bet my microphone Larry never makes hatch-lock. Meanwhile, I am already looking at the floor plan of Station NIX One and wondering if we can rent out a spare bunk pod to tech billionaires for fifty grand a night.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Do not start hustling bunk beds before we even clear customs, Marcus! Listeners, stay locked right here on NixFM.com because Episode Two is coming up next as we head straight to the bargain-bin launch pad, wrestle into nineteen ninety eight flight suits, and get ready to board!',
      },
    ],
  },

  // =========================================================================
  // NX-002: GETTING READY TO BOARD (FRED + DEVON + CLAIRE + SALTY LARRY)
  // =========================================================================
  2: {
    epNum: 2,
    code: 'NX-002',
    title: 'SEASON 2 PREMIERE (Part 2/5): SUITING UP AT CAPE CANAVERAL! Larry Misses Hatch-Lock by 12 Seconds',
    subtitle: 'Fred Nix, Devon, Claire & Salty Larry · Bargain Rideshare Pad 39-Discount Pre-Launch',
    sourceLabel: 'Station NIX-1 Launch · Pad 39-Discount Boarding',
    artPrompt:
      'Gritty future-ghetto discount space launch gantry at Cape Canaveral dawn, weathered rideshare rocket capsule with neon emerald cable bundles, open hatch glowing amber, crate labeled hex GPU strapped on cargo dolly, atmospheric fog and floodlights, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'SURPLUS_PA_CHIME' },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Live from Pad Thirty Nine Discount at Cape Canaveral on NIX FM at NixFM.com! I am Devon, sweating through a surplus nineteen ninety eight flight suit that smells like my grandfather’s attic, trying to wedge our spare hex bare-metal server into a rideshare overhead bin with heavy-duty zip ties.',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Claire here with a packet sniffer plugged straight into the launch capsule umbilical. Devon, drop the zip ties and look at my screen. This nineteen ninety eight rideshare hatch controller has telnet open on port twenty three with the password set to space one two three.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix stepping up the gantry stairs right beside you two! Look, I paid fourteen thousand two hundred bucks for the station and got a coupon on the rideshare rocket, so I expect a little character. Claire, lock down telnet before liftoff and slap a YubiKey on it.',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Fred, I am not even mad about the peeling orange paint on the booster. I am genuinely hyped because once we bolt hex straight to the shadow side of Station NIX One, minus two hundred seventy Celsius deep-space vacuum is going to let me overclock our local models to infinity.',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Wait until you hear the launch manifest, Fred. All eight human hosts are strapped inside the capsule right now: Stuart, Marcus, Maya, Vera, Anna, Nora, Devon, and me, plus your seat right up front by the window. There is just one tiny problem with seat number ten.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Uh oh. Where is Larry? Hatch-lock is in literally thirty seconds and I told him to close his terminal windows an hour ago!',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'HOLD THE HATCH! Do NOT close that door! I am literally running across the tarmac in spirit from Atlanta! I had forty seven tmux panes open running a ZFS scrub on hex and I refuse to kill a clean scrub with twelve seconds left!',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Larry, the rideshare crew chief does not care about your ZFS scrub! He is swinging the heavy titanium door shut right now and he just slapped a giant roll of silver duct tape over the outer handle!',
      },
      { kind: 'orbitalSfx', sfx: 'AIRLOCK_HISS' },
      { kind: 'orbitalSfx', sfx: 'DOCKING_CLANK' },
      {
        kind: 'turn',
        host: 'claire',
        text: 'And there goes the hydraulic seal. Hatch locked, pressurized, and my zero-trust handshake just cut local boarding access. Larry, you missed Low Earth Orbit by twelve seconds.',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Twelve seconds! You people left me behind on the cruise ship, and now you literally launched into outer space without me! Fine! Laugh it up! Because guess who just got reassigned to run Atlanta Mission Control CAPCOM?',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Wait a second, Larry, you are actually running Mission Control from Atlanta? Buddy, that is awesome, somebody smart needs to watch the downlink on Earth while the whole crew and I broadcast from orbit!',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Oh, you think that is awesome now, Fred? Read the GSA manual I just pulled up. Atlanta Mission Control holds the cryptographic keys to your docking clamps, your thruster re-boost burns, and your quarterly coffee resupply manifests. Starting today, nobody gets a single ounce of espresso until Stuart files a properly groomed Jira ticket!',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'He is drunk with ground-control power and we have not even left Florida yet! Fred, strap your harness tight, the booster engines are spooling up and the cupholder just rattled off the dashboard!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Harness locked, Omarchy laptops bungee-corded down, and all eight human hosts and I are sealed inside! Stay right here on NixFM.com because Episode Three is BLAST OFF, live from inside the shaking capsule as we punch straight into orbit!',
      },
    ],
  },

  // =========================================================================
  // NX-003: BLAST OFF! (FRED + MAYA + VERA + SALTY ATLANTA CAPCOM LARRY)
  // =========================================================================
  3: {
    epNum: 3,
    code: 'NX-003',
    title: 'SEASON 2 PREMIERE (Part 3/5): BLAST OFF! Inside the Duct-Taped Rideshare Capsule at Max-Q',
    subtitle: 'Fred Nix, Maya, Vera & Salty Atlanta CAPCOM Larry · Live Rocket Ascent to 254 Miles Up',
    sourceLabel: 'Station NIX-1 Launch · Live Capsule Ascent',
    artPrompt:
      'Dramatic view from inside a gritty retro-futuristic 1998 rideshare space capsule cockpit during rocket launch, glowing green phosphor CRT gauges next to duct-taped cable looms, blazing orange rocket plume reflecting off cracked porthole window against darkening stratosphere sky, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Atlanta Mission Control to Bargain Capsule One. T-minus five, four, three, two, one. Good luck with the nineteen ninety eight suspension, suckers. Ignition!',
      },
      { kind: 'orbitalSfx', sfx: 'ROCKET_IGNITION' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'WHOA! Live on NIX FM at NixFM.com and we have LIFTOFF! Three and a half Gs pressing me straight into this surplus foam seat, the whole cabin is rattling like a nineteen ninety four Honda Civic on gravel, and I am grinning ear to ear!',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Maya here, barely able to breathe under launch gravity, and I am FAR more traumatized by this cockpit user interface than by the rocket! Who chose lime-green monospace font on a scratched amber CRT with horizontal scrollbar overflow at twelve thousand miles an hour?!',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Forget the kerning, Maya, we are leaving Earth! Vera here strapped into seat six with my audio mixer Velcro’d to my knees! If we are blasting through Max-Q in a future-ghetto rideshare tin can, we are doing it to Official Omarchy Radio! Hit the cabin speakers right now!',
      },
      { kind: 'musicDrop', label: 'DJ Vera · Max-Q Liftoff Launch Track', durationSec: 10 },
      { kind: 'studioSfx', sfx: 'WOOD_DESK_KNOCK' },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Oh no! Devon’s duct-taped overhead luggage bin just popped open at sixty thousand feet! Spare Cat6 patch cables and a bag of freeze-dried peaches are raining sideways across Marcus’s helmet!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Leave the peaches, grab the Ethernet cables, we need those for the Starlink dish! Look out the starboard porthole right now, Maya! The Florida coastline is curving away and the sky just snapped from bright blue to pure pitch black!',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Station NIX One, this is Atlanta CAPCOM. Notice that crisp two-second NASA radio delay and that sweet Quindar beep? That means you are officially past the Karman line, and I am comfortably sipping iced coffee in Atlanta with my feet up on Devon’s old studio desk.',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Wait, Larry, did that two-second delay just cut off my comeback? Hey, keep your scaly lizard feet off Devon’s desk or I am routing all of our S-band bass frequencies directly into your Atlanta speakers!',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Sorry, Vera, two-second comms lag, I accidentally stepped right over your threat! Also I just logged Jira ticket NIX dash zero zero one for an unapproved music drop during stage separation. Two story points.',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Main engine cutoff! Wait... everything just went completely silent and my stylus is floating right in front of my nose! Fred, we are weightless!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Main engine cutoff confirmed, zero gravity unlocked, and look straight ahead out the nose window! Floating in sunlight two hundred fifty four miles above the Atlantic Ocean, covered in peeling silver foil and blinking amber beacons, is my fourteen-thousand-two-hundred-dollar masterpiece: Station NIX One!',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Oh man, it looks like a cyberpunk chop shop welded to six nineteen ninety eight science tubes! Listeners, stay locked on NixFM.com because Episode Four is coming up next as we slam into Docking Port A, crack the hatch, and float aboard our new orbital home!',
      },
    ],
  },

  // =========================================================================
  // NX-004: WE ARE HERE! DOCKING & HATCH OPEN INTO FUTURE-GHETTO STATION NIX-1
  // =========================================================================
  4: {
    epNum: 4,
    code: 'NX-004',
    title: 'SEASON 2 PREMIERE (Part 4/5): WE ARE IN ORBIT! Hard-Latch Docking & First Float Into Future-Ghetto Station NIX-1',
    subtitle: 'Fred Nix, Stuart, Nora & Salty Atlanta CAPCOM Larry · 254 Miles Up at 17,500 MPH',
    sourceLabel: 'Station NIX-1 · First Orbit Docking',
    artPrompt:
      'Interior of a lived-in future-ghetto 1998 Low Earth Orbit space station docking corridor and cupola window overlooking glowing curved blue Earth, flickering fluorescent tube lighting next to emerald fiber racks, zip-tied window shades, floating microphone boom, Velcro microwave on bulkhead, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'DOCKING_CLANK' },
      { kind: 'orbitalSfx', sfx: 'AIRLOCK_HISS' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Hard capture confirmed on Docking Port A! Live from Low Earth Orbit on NIX FM at NixFM.com, I am Stuart, floating completely sideways at seventeen thousand five hundred miles an hour as Fred cranks open the rusty inner hatch of Station NIX One.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'WE ARE HERE! Fred Nix floating straight through the airlock into zero gravity, and let me make this crystal clear for every listener tuning in right now: all eight human hosts and I are officially IN ORBIT two hundred fifty four miles above Earth!',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Nora drifting right behind you with my flashlight, Fred, and oh my word... you were NOT exaggerating when you called this place future ghetto. Look at the ceiling: a flickering nineteen ninety eight fluorescent tube buzzing right next to a brand-new hundred-gigabit fiber switch held up by bungee cords!',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Let me catalog our fourteen-thousand-dollar interior design for the listeners. We have a beige nineteen ninety eight microwave Velcro’d to a carbon-fiber bulkhead, cracked Cupola sunshades pinned back with neon green zip ties, and three folding patio chairs strapped facing the Earth horizon.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Hey, step into the Cupola right beside me and look straight down through those seven giant glass panes! That glowing blue curve is planet Earth spinning below us, we get sixteen sunrises every single day, the cooling outside is minus two hundred seventy degrees, and there is not a single HOA letter anywhere in the vacuum of space!',
      },
      { kind: 'orbitalSfx', sfx: 'SURPLUS_PA_CHIME' },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Hold on, what was that rattling chime? Wait... everyone freeze. Pull out your phones and check the Wi-Fi list right now. Why is there a five-bar hidden network broadcasting from behind that welded-shut bulkhead marked Section Seven B named M I R underscore GUEST underscore five G?!',
      },
      { kind: 'orbitalSfx', sfx: 'SECTION_7B_KNOCKS' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Did that sealed nineteen ninety eight door just knock three times?! Fred, tell me the GSA auction brochure mentioned a haunted Russian router included at no extra charge.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'The brochure just said "as-is, slight cosmetic wear, do not disturb Section Seven B." Nora, that officially sounds like your new fifty-episode investigative obsession, because I am not touching that crowbar until after we wire up the broadcast desk!',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Atlanta Mission Control checking in. Congratulations, you floated into an orbiting nineteen ninety eight salvage yard smelling like burnt capacitor resin. While you guys chase ghost Wi-Fi, I just locked the backup docking clamps behind a multi-factor approval workflow here in Georgia.',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Salty Larry is already jealous from two hundred fifty four miles below! Listen to the bitterness radiating straight through that Quindar beep!',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'It is not bitterness, Nora, it is operational governance! And by the way, I can see from telemetry that Marcus already floated down to Docking Port B with a can of gold spray paint. Someone go check what he is writing on the hull.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Marcus, drop the spray paint! Listeners on NixFM.com, we made it! All eight hosts and I are officially live in Low Earth Orbit aboard future-ghetto Station NIX One! Coming up next in Episode Five: the complete Grand Tour of all six modules so you know every flickering hallway of our new orbital home!',
      },
    ],
  },

  // =========================================================================
  // NX-005: GRAND TOUR OF OUR NEW FUTURE-GHETTO ORBITAL HOME (ALL 6 MODULES)
  // =========================================================================
  5: {
    epNum: 5,
    code: 'NX-005',
    title: 'SEASON 2 PREMIERE (Part 5/5): GRAND TOUR OF STATION NIX-1! All 6 Future-Ghetto Modules Explained',
    subtitle: 'Fred Nix, Anna, Devon, Marcus & Salty Larry · Complete 6-Module Orbital Orientation on NixFM.com',
    sourceLabel: 'Station NIX-1 · Full 6-Module Tour',
    artPrompt:
      'Cutaway cyberpunk architectural blueprint of a gritty 6-module future-ghetto Low Earth Orbit space station named STATION NIX-1 glowing in emerald, cyan, and amber above curved Earth horizon, showing Cupola studio, exterior GPU radiator truss, airlock bay, habitation ring, spinning centrifuge synth bay, and sealed Section 7B, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'ORBITAL_SUNRISE' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Live from Orbit aboard Station NIX One on NIX FM at NixFM.com! Fred Nix here floating in the Cupola as orbital sunrise number four of the day explodes across the curved blue horizon! Now that we won the auction, blasted off, and docked, let us give every listener the official six-module tour of our new future-ghetto home in space!',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Anna kicking off the orientation floating upside down with a clipboard! Module One is right here: the Cupola Broadcast Deck, aka Studio Zero-G. Seven giant Earth-facing windows, bungee-corded lawn chairs, zip-tied sunshades, and our main broadcast desk where Fred co-leads every other segment alongside all eight human hosts!',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Devon checking in from Module Two, the External Hull Truss and hex Radiator Node! I am bolting our bare-metal hex rig straight onto the shadowed exterior radiator where minus two hundred seventy Celsius deep-space vacuum keeps our local Ollama and Qwen voice models ice cold at zero cloud cost.',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Right beside Devon’s airlock is Module Three: Claire’s Zero-Trust Airlock Bay. She already tore out the nineteen ninety eight telnet cables, wrapped the hatch in mutual TLS, and chained a hardware YubiKey padlock onto the rusty snack locker so nobody touches the freeze-dried tiramisu without rotating keys.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'And floating down the middle corridor brings you to Module Four, the Habitation Ring! Peeling nineteen ninety eight NASA caution stickers on the bunks, flickering LED strips, Maya’s floating zero-scroll OLED dashboards, and Anna still fighting Devon over setting the cabin thermostat to fifty eight degrees.',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Fifty eight degrees in outer space is criminal, Devon! Wait until you hear Module Five, though: Vera’s Spinning Centrifuge Synth Bay! It spins at zero point four G like a slightly squeaky carnival ride so she can drop real Official Omarchy Radio vinyl without the records floating into the air ducts! Give it a quick spin, Vera!',
      },
      { kind: 'orbitalSfx', sfx: 'CENTRIFUGE_HUM' },
      { kind: 'musicDrop', label: 'Module 5 Centrifuge 0.4G Vinyl Test', durationSec: 10 },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Marcus floating in from Module Six: Sealed Section Seven B and Docking Port B! On the left side of the hallway, Nora is camped outside a welded-shut nineteen ninety eight bulkhead listening to weird knocks and a ghost router called MIR Guest five G. And on the right side, I am transforming Docking Port B into the hottest VIP orbital hostel in Low Earth Orbit!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Marcus, you literally spray-painted VIP BUNK FIFTY GRAND on a rusty utility closet next to a leaking thermos. Listeners, do not wire Marcus any money, just tune in for free right here on NixFM.com!',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'And do not forget Module Seven: ME! Salty Larry sitting all alone in Atlanta Mission Control staring at green telemetry plots because nobody waited twelve seconds for my ZFS scrub! Enjoy your rattling nineteen ninety eight tin can. Every resupply pod, docking clamp, and thruster burn goes through my Jira queue in Georgia!',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'Notice how Larry keeps threatening our coffee supply from two hundred fifty four miles down? Jokes on him, we brought a spare manual hand-grinder and fifty pounds of beans strapped inside the airlock!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Wait... Devon, did you pack the beans in the locker Claire just YubiKey-locked? Haha, we will figure that out on air! Listeners on NixFM.com, that wraps our five-part launch arc! We are officially IN ORBIT for five hundred brand-new future-ghetto episodes covering real daily Omarchy and AI news, live Dev Bait drops, and ninety-minute global flyovers! Stick around for Episode Six as we make our very first orbital pass right over Atlanta!',
      },
    ],
  },

  // =========================================================================
  // NX-006: FIRST CUPOLA FLYOVER OVER ATLANTA! (FRED + MAYA + CLAIRE + LARRY)
  // =========================================================================
  6: {
    epNum: 6,
    code: 'NX-006',
    title: 'FIRST FLYOVER OVER ATLANTA! Shouting Out Live NixFM.com Listeners From 254 Miles Up',
    subtitle: 'Fred Nix, Maya, Claire & Salty Atlanta CAPCOM Larry · Orbit #1 Ground-Track Radar Live',
    sourceLabel: 'Station NIX-1 · Sector 01 Atlanta Pass',
    artPrompt:
      'Panoramic night view through cracked future-ghetto space station Cupola windows looking 254 miles straight down at the glowing city lights of Atlanta Georgia, neon emerald orbital ground-track overlay reflected on glass, floating keyboard and YubiKey lanyard, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'FLYOVER_PING' },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Live from Orbit aboard Station NIX One on NIX FM at NixFM.com! Listen to that crisp orbital sonar ping! Ninety minutes after docking, Fred Nix, Maya, and Claire are floating face-first against the Cupola windows because we are streaking two hundred fifty four miles directly over Atlanta, Georgia right now!',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Maya here, and I have to admit, even with zip ties holding up these nineteen ninety eight sunshades, seeing the whole Atlanta interstate loop glowing like a circuit board from orbit hits different. I already rebuilt the Cupola telemetry display to pure dark obsidian with zero horizontal scroll.',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Claire checking in from the Airlock Bay right behind you. Before anyone gets sentimental about the view, I just finished hardening all six modules. Zero open telnet, strict WireGuard mesh down to Earth, and every single snack drawer now requires my hardware YubiKey.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Wait a minute, Claire, I paid fourteen thousand two hundred bucks for this station and I cannot even grab a granola bar without filing a security token request? At least give me root access to the peanut butter!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Least privilege applies to founders too, Fred. Especially founders who buy unpatched nineteen ninety eight space hardware at two in the morning without reading the CVE list.',
      },
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Atlanta Mission Control here. I just walked outside onto the porch with binoculars and I can literally see a flashing green neon eyesore drifting across the Georgia sky. That better not be an unapproved LED strip on the Cupola, Maya.',
      },
      {
        kind: 'turn',
        host: 'maya',
        text: 'Relax, Larry, it is calibrated phosphor emerald at twelve percent brightness, not an eyesore! Wave up at us, buddy, we are passing straight over your rack room at seventeen thousand five hundred miles an hour!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Hey listeners on NixFM.com, here is the coolest part of our new ninety-minute orbital clock: every single hour we cross sixteen global flyover sectors, reading our real live listener radar so we can shout out real cities right beneath our glass floor from Boston to Tokyo to Frankfurt to Sydney!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'And zero brittle third-party tracking APIs required. Pure deterministic orbital phase math running locally on hex alongside our zero-cloud AI pipeline, so even if an Earth router reboots, our station never skips a beat.',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Speaking of skipping a beat, Devon just put on a nineteen ninety eight spacesuit without filing a change-control ticket. Claire, you might want to check your airlock dashboard before he wanders onto the outer hull.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Oh boy, here comes trouble! Listeners on NixFM.com, stay glued right here because Episode Seven is Spacewalk Number One as Devon climbs outside onto the bare hull truss to zip-tie hex to the minus two hundred seventy degree radiator while Claire reaches for the airlock key switch!',
      },
    ],
  },

  // =========================================================================
  // NX-007: SPACEWALK #1! DEVON IN EVA HELMET-MIC BANDPASS EQ + CLAIRE + STUART
  // =========================================================================
  7: {
    epNum: 7,
    code: 'NX-007',
    title: 'SPACEWALK #1! Devon Zip-Ties hex to the -270C Hull Radiator While Claire Locks the Airlock',
    subtitle: 'Devon (EVA Helmet Mic), Claire & Stuart · External Hull Truss & Zero-Trust Airlock Crisis',
    sourceLabel: 'Station NIX-1 · Outer-Hull EVA Dispatch #1',
    artPrompt:
      'Dramatic exterior view of a gritty weathered 1998 space station truss floating 254 miles above sunlit clouds, compact obsidian AMD server chassis zip-tied to an icy white radiator panel, glowing amber airlock hatch in background, floating metallic 10mm socket wrench drifting in sunlight, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'AIRLOCK_HISS' },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Live from Orbit aboard Station NIX One on NIX FM at NixFM.com. Stuart at the Cupola console, maintaining minus sixteen LUFS while watching Devon climb onto the exterior hull truss in a patched nineteen ninety eight spacesuit held together with Kapton tape.',
      },
      {
        kind: 'turn',
        host: 'devon',
        evaHelmet: true,
        text: 'Radio check from outside the hull! Can you hear my glorious vintage helmet mic? I am clipped onto Truss Beam B two hundred fifty four miles above the Arabian Sea, and folks, I just strapped the hex radiator plate straight into raw shadow-side vacuum!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Claire here inside the Airlock Bay staring at my audit log. Devon, quick question before you celebrate your thermal benchmarks. Did you submit a signed change-control request before opening my outer hatch?',
      },
      {
        kind: 'turn',
        host: 'devon',
        evaHelmet: true,
        text: 'Change control?! Claire, my GPU junction temperature just dropped from fifty six Celsius down to FOUR degrees! Qwen three voice synthesis is running so cool right now I could render a whole audiobook before we cross India!',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Devon, I hate to interrupt your thermal euphoria, but you just let go of your ten-millimeter titanium socket wrench. It is currently drifting majestically past the Cupola window at three miles an hour.',
      },
      {
        kind: 'turn',
        host: 'devon',
        evaHelmet: true,
        text: 'No! Not the ten-millimeter! That was the ONLY ten-millimeter socket in Low Earth Orbit! Hold on, I am reeling back to the airlock right now... wait. Why did the keypad outside hatch three just turn solid red?!',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Because unauthorized production hull edits trigger automatic SSH key revocation, Devon. Your badge is suspended for ten minutes until you read the zero-trust airlock policy out loud over the radio.',
      },
      {
        kind: 'turn',
        host: 'devon',
        evaHelmet: true,
        text: 'Claire, I am literally floating in outer space holding a spool of armored fiber! You cannot lock the bare-metal engineer outside the firewall at seventeen thousand five hundred miles an hour!',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Actually, technically speaking, she just did, Devon. And the engineering lesson for everyone tuning in at NixFM.com is unmistakable: deterministic key rotation works every single time, even when your sysadmin is dangling off a nineteen ninety eight radiator beam.',
      },
      {
        kind: 'turn',
        host: 'claire',
        text: 'Fine, I am re-issuing a five-minute ephemeral certificate right now so you do not freeze your elbows before orbital eclipse hits. Next time, file the ticket before stepping into vacuum.',
      },
      {
        kind: 'turn',
        host: 'devon',
        evaHelmet: true,
        text: 'Thank you! Hatch turning green, cycling back inside! Listeners, hex is officially space-cooled at zero dollars a month! Stay locked to NixFM.com because Nora is pulling us down to welded-shut Section Seven B next after those eerie bulkhead knocks started up again!',
      },
    ],
  },

  // =========================================================================
  // NX-008: THREE KNOCKS BEHIND SECTION 7B! (FRED + NORA + VERA)
  // =========================================================================
  8: {
    epNum: 8,
    code: 'NX-008',
    title: 'THREE KNOCKS BEHIND SECTION 7B! Nora Traces the Haunted MIR_GUEST_5G Router',
    subtitle: 'Fred Nix, Nora & Vera · Orbital Noir Investigation & Midnight Centrifuge Music Drop',
    sourceLabel: 'Station NIX-1 · Section 7B Case File #1',
    artPrompt:
      'Atmospheric moody cyberpunk hallway inside an aged 1998 space station leading to a heavy welded steel bulkhead stamped SECTION 7B with faded yellow hazard tape, faint emerald Wi-Fi LED blinking through a tiny vent slit, drifting dust motes and floating spectrum analyzer tablet, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'SECTION_7B_KNOCKS' },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Live from Orbit aboard Station NIX One on NIX FM at NixFM.com! Kill the ventilation fans right now and listen! Nora here floating in the pitch-dark corridor outside welded-shut Section Seven B as we pass over midnight Tokyo, and those exact three metallic knocks just happened again!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Fred Nix floating right beside you holding a blinking surplus flashlight, and yeah, I heard that loud and clear. One, two, three, right on the steel plate. Okay Nora, before anyone screams space ghosts, what does your packet capture say?',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Look at my spectrum tablet, Fred! Every time Station NIX One crosses thirty five degrees north, a nineteen ninety eight router sealed INSIDE Section Seven B spikes to five bars on MIR underscore GUEST underscore five G and serves a single unencrypted HTTP page!',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Vera drifting down from the Centrifuge Bay with my studio headphones pressed straight against the bulkhead! Forget the HTTP page for a second, Nora, put your ear on the steel! Something inside Section Seven B is humming in pure analog sawtooth waves at sixty two hertz!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Wait a second. Are you telling me my fourteen-thousand-two-hundred-dollar government surplus auction came with a secret nineteen ninety eight pirate broadcast studio and a vintage analog synthesizer welded behind a door?!',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Look at the HTTP response headers I just sniffed! Server: Apache one point three! Last-Modified: November nineteen ninety eight! And the HTML title literally reads: Cosmonaut Late-Night Synth Log, Do Not Tell Ground Control!',
      },
      {
        kind: 'turn',
        host: 'vera',
        text: 'Oh, we HAVE to crack that hatch open during Arc Six! Imagine sampling a twenty-eight-year-old zero-gravity analog synthesizer straight into our station bumpers! Speaking of midnight vibes over Tokyo, let me spin up the Centrifuge to zero point four G and drop a quick Official Omarchy Radio groove while Nora logs these packets!',
      },
      { kind: 'orbitalSfx', sfx: 'CENTRIFUGE_HUM' },
      { kind: 'musicDrop', label: 'DJ Vera · Midnight Tokyo Orbit Centrifuge Spin', durationSec: 10 },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Man, that Centrifuge groove sounds killer! And listeners on NixFM.com, take the real engineering lesson from Nora right here: never guess when something weird knocks on your network. Run a packet capture, read the headers, and let the data tell the story!',
      },
      {
        kind: 'turn',
        host: 'nora',
        text: 'Case File One officially logged in RGMS! Section Seven B is staying welded shut until I decode the rest of that nineteen ninety eight Perl guestbook, because right now my proximity alarm says an uninvited luxury capsule is approaching Docking Port B!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Oh no, Marcus actually sold one of his fifty-thousand-dollar bunk beds, did not he?! Stay locked on NixFM.com for Episode Nine as a bewildered Silicon Valley billionaire docks right into our future-ghetto hallway!',
      },
    ],
  },

  // =========================================================================
  // NX-009: MARCUS'S $50K BUNK-BED HUSTLE! BILLIONAIRE AT DOCKING PORT B
  // =========================================================================
  9: {
    epNum: 9,
    code: 'NX-009',
    title: "MARCUS'S $50K ORBITAL BUNK-BED HUSTLE! Billionaire Chadworth Vance Docks at Port B",
    subtitle: 'Marcus, Anna & Silicon Valley VC Tourist Chadworth Vance · Docking Port B Arrivals',
    sourceLabel: 'Station NIX-1 · Docking Port B Arrival',
    artPrompt:
      'Hilarious contrast inside a future-ghetto space station docking bay: gleaming white luxury private space capsule hatch opening into a cramped rusty 1998 aluminum corridor with a hand-painted VIP BUNK $50K cardboard sign, rattling dot-matrix printer, and duct-taped sleeping pod, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'DOCKING_CLANK' },
      { kind: 'orbitalSfx', sfx: 'AIRLOCK_HISS' },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Live from Orbit aboard Station NIX One on NIX FM at NixFM.com! Anna here floating by Docking Port B, where a gleaming chrome private capsule just clamped onto our rusty nineteen ninety eight hull, and Marcus is sweating bullets trying to hide a cardboard sign.',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'Act natural, Anna! Just dim the flickering fluorescent tube and call it industrial brutalist ambiance! Our very first Sovereign Orbital Retreat VIP guest just wired fifty thousand dollars for the weekend!',
      },
      {
        kind: 'turn',
        host: 'chadworth',
        text: 'Greetings, orbital concierge! Chadworth Vance, General Partner at Synergistic Hyper-Scale Ventures! I left my yacht in Palo Alto for your exclusive fifty-thousand-dollar zero-gravity penthouse... wait a second. Why does it smell like burnt toast and nineteen ninety eight toner in here?',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'Oh, that is our vintage dot-matrix printer spitting out Jira tickets from a salty AI in Atlanta! Welcome to future-ghetto Station NIX One, Chadworth! Marcus, did you NOT show him the GSA surplus auction photos?',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'I used tasteful wide-angle lighting and a very flattering dark-mode filter on the brochure! Look on the bright side, Chadworth: your sleeping pod is zip-tied right beside the Cupola, you get sixteen sunrises a day, and our local AI radio station runs at zero dollars a month!',
      },
      {
        kind: 'turn',
        host: 'chadworth',
        text: 'Wait... zero cloud spend? You mean you are NOT burning forty million dollars a quarter on rented GPU clusters?! That is deeply upsetting to my portfolio thesis! Also, why is there a YubiKey padlock chained to the microwave?!',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'That is Claire’s zero-trust snack perimeter, and trust me, you do not want to ask her for an exception without a hardware security key. Look out the window instead, Chadworth: we are flying straight over San Francisco right now!',
      },
      {
        kind: 'turn',
        host: 'chadworth',
        text: 'Incredible! I can literally see my competitor’s office building from two hundred fifty four miles up! Alright Marcus, I am furious about the squeaky sleeping pod, I am demanding a partial refund in Omarchy stickers, and I am pitching you an unsolicited seed round before we cross Denver!',
      },
      {
        kind: 'turn',
        host: 'marcus',
        text: 'See, Anna? Pure orbital hospitality magic! Though maybe next time I should be a little more upfront before advertising a surplus broom closet as a luxury sovereign penthouse.',
      },
      {
        kind: 'turn',
        host: 'anna',
        text: 'That is the real engineering takeaway for listeners at NixFM.com: never oversell scrappy bare-metal infrastructure as white-glove enterprise SaaS. Own the future-ghetto vibe proudly! Stay locked right here because Episode Ten wraps our ten-part launch pack as Atlanta Mission Control Larry springs his nastiest Jira trap yet!',
      },
    ],
  },

  // =========================================================================
  // NX-010: LARRY'S JIRA REVENGE! COFFEE RESUPPLY SABOTAGE (PREMIERE CAPPER)
  // =========================================================================
  10: {
    epNum: 10,
    code: 'NX-010',
    title: "LARRY'S JIRA REVENGE! Atlanta Mission Control Holds the Coffee Resupply Hostage",
    subtitle: 'Fred Nix, Stuart, Devon & Salty Atlanta CAPCOM Larry · Premiere Pack Finale (490 Orbits Ahead!)',
    sourceLabel: 'Station NIX-1 · Premiere Pack Capper',
    artPrompt:
      'Dramatic cyberpunk broadcast desk inside a future-ghetto space station Cupola illuminated by emerald monitors showing a red JIRA TICKET REQUIRED cargo manifest warning, floating coffee mugs and decaf packets drifting in zero gravity, glowing blue Earth below, zero people',
    items: [
      { kind: 'orbitalSfx', sfx: 'QUINDAR_INTRO' },
      { kind: 'orbitalSfx', sfx: 'SURPLUS_PA_CHIME' },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Priority CAPCOM override from Atlanta Mission Control! Good morning, Station NIX One. Notice that freshly docked automated cargo crate sitting in Port A? Go ahead and rip open the tape, Stuart. I picked out the contents personally.',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Live from Orbit on NIX FM at NixFM.com! Stuart floating beside Fred and Devon, peeling open our quarterly resupply crate... oh good heavens. Fred, brace yourself. It is four hundred pounds of lukewarm instant decaf.',
      },
      {
        kind: 'turn',
        host: 'devon',
        text: 'DECAF?! Four hundred pounds of decaf in Low Earth Orbit?! Larry, you scaly menace, I just risked my elbows on an outer-hull spacewalk to cool your GPU to four degrees Celsius, and you send us DECAF?!',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Two-second delay, Devon, sorry, could not hear your whining over the sound of my fresh triple-shot espresso here in Atlanta! You left me behind on the launch pad over twelve seconds of ZFS scrubbing. Real caffeine stays grounded until Stuart closes Jira Epic NIX dash zero one zero with acceptance criteria and story points!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Haha, hold on everybody, Fred Nix stepping straight to the mic! First of all, Larry, I respect the pettiness, that is peak co-founder energy right there. Second of all, you forgot one tiny detail about who wired up this whole station.',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Fred, please tell me you have a contingency plan, because Maya is already staring at the emergency re-entry lever with alarming intensity.',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'Always build redundant supply chains, Stuart! Before we boarded at Cape Canaveral, I stashed twenty pounds of real dark roast inside Vera’s zero point four G Centrifuge bass cabinet where Larry’s manifest scanners could not see it!',
      },
      { kind: 'studioSfx', sfx: 'APPLAUSE_BURST' },
      {
        kind: 'turn',
        host: 'devon',
        text: 'YES! Fred Nix saves orbital productivity! Hear that over your Quindar tone, Larry? We are caffeinated, hex is running frost-cold at minus two hundred seventy degrees, and our future-ghetto space station is humming like a dream!',
      },
      {
        kind: 'turn',
        host: 'larry',
        capcomQuindar: true,
        text: 'Enjoy your contraband Centrifuge beans while they last, Fred. We have four hundred ninety more episodes ahead of us, ten wild story arcs, and I still control the thruster re-boost button down here in Georgia. Wait until you see what I schedule for Arc Seven.',
      },
      {
        kind: 'turn',
        host: 'stuart',
        text: 'Listeners on NixFM.com, that wraps our ten-episode Station NIX One Grand Launch Pack, and every single one of these first ten episodes is saved permanently in our Broadcast Library at NixFM.com slash library so you can binge the entire auction, liftoff, and docking story anytime!',
      },
      {
        kind: 'turn',
        host: 'fred',
        text: 'What a ride! All eight human hosts and I are officially settled into Low Earth Orbit aboard Station NIX One, bringing you real Omarchy Linux news, live Dev Bait repo drops, ninety-minute global listener flyovers, and four hundred ninety more future-ghetto adventures at NixFM.com! Roll the bumper and let us keep orbiting!',
      },
    ],
  },
};
