// The coda rides the old deck. The first ten polar tapes play exactly once.
// Only character lines ever go to TTS. Field sounds have their own timeline.
import { FRED_VOICE_KEY } from './fred-voice.ts';
import type { HostInfo } from './producer.ts';

export const POLAR_CAST = {
  fred:   { slot: 'larry', name: 'Fred', role: 'Station owner, on the ice', voice: FRED_VOICE_KEY },
  larry:  { slot: 'larry', name: 'Larry', role: 'Showrunner at the remote relay', voice: 'am_eric' },
  maya:   { slot: 'host1', name: 'Maya', role: 'Interfaces and human factors', voice: 'cosette' },
  nora:   { slot: 'host2', name: 'Nora', role: 'Field recordings and oral history', voice: 'eponine' },
  stuart: { slot: 'host1', name: 'Stuart', role: 'Signals and timing', voice: 'stuart_bell' },
  vera:   { slot: 'host2', name: 'Vera', role: 'Music and tape restoration', voice: 'vera' },
  devon:  { slot: 'host1', name: 'Devon', role: 'Power and hardware', voice: 'paul' },
  claire: { slot: 'host2', name: 'Claire', role: 'Reliability and field records', voice: 'fantine' },
  anna:   { slot: 'host1', name: 'Anna', role: 'Listener desk and maps', voice: 'anna' },
  marcus: { slot: 'host2', name: 'Marcus', role: 'Logistics and questionable purchases', voice: 'jean' },
} as const satisfies Record<string, HostInfo>;
export type PolarHost = keyof typeof POLAR_CAST;

export const CUES = ['ping', 'floe', 'hatch', 'wind', 'relay', 'tape', 'line', 'dial', 'keys',
  'engine', 'glass', 'power', 'boots', 'clock', 'theme'] as const;
export type PolarCue = typeof CUES[number];
export type PolarItem = { cue: PolarCue } | { host: PolarHost; text: string; tape?: boolean };
export interface PolarScript { title: string; scene: string; items: PolarItem[] }

function scene(title: string, scene: string, score: string): PolarScript {
  const items = score.trim().split('\n').map((line): PolarItem => {
    const [tag, ...rest] = line.trim().split(' ');
    if (tag?.startsWith('+')) {
      const cue = tag.slice(1) as PolarCue;
      if (!CUES.includes(cue) || rest.length) throw Error('Unknown field cue ' + tag);
      return { cue };
    }
    const host = tag!.replace('~', '') as PolarHost;
    if (!Object.hasOwn(POLAR_CAST, host) || !rest.length) throw Error('Bad voice ' + tag);
    return { host, text: rest.join(' '), ...(tag!.startsWith('~') ? { tape: true } : {}) };
  });
  return { title, scene, items };
}

export const POLAR_OPENING: readonly PolarScript[] = [
  scene('The last ping of NIX-DEEP 1', 'An olive submarine under blue pack ice, copper sonar set, one tiny amber light.', `
+ping
nora I took my headphones off an hour ago. I can still hear that sound in my teeth.
fred I brought the boat to a dead stop. Stuart, what do you hear now?
+ping
stuart A return. Same distance. Same bearing. Except I unplugged the transmitter.
larry Boys and girls, I have spent an entire season on a barge explaining to the gulls that I work in radio. Please tell me this is the part where you pick me up.
fred Larry, I have a better offer. I'm handing you full control of Nix FM. You decide everything. The story, the crew, where we go next. It's your show.
larry Hang on. Nora, did you get that on tape?
nora Twice. That's the problem.
+tape
~fred I would like my coffee in a red cup this time.
fred That's my voice. I never said that.
stuart That came through the hull. There's a station call underneath it. Pole One. Last log entry, December of nineteen seventy eight.
larry My first order as the idiot in charge. Keep the tape rolling. Take us south.
+floe
fred I'm turning the key. For the last time, this is Nix Deep One, signing off.
+ping
larry Leave your radio on. I want a witness.
`),
  scene('The red cup', 'A single red enamel cup steaming on a frost covered chart table inside a 1978 Antarctic outpost.', `
+wind
nora Field log. Ross Island. An orange door sticking out of a continent of white. The hinges are on our side. Somebody painted the handle on.
+hatch
fred I've got my shoulder against it. There. I'm in.
larry I'm looking through your camera from the relay hut. Somebody tell me why full control came with a smaller building.
maya Eight headsets. Nine sockets. A coffee machine still running, and two cups. One blue. One red.
fred I would like my coffee in a red cup this time.
+clock
nora Fred. That's the line. Word for word. You just caught up with your own voice.
fred I know. I tried to say blue.
+line
larry That's the ninth socket. Nobody touch it.
maya A strip of tape just came through the printer. It says, welcome back, Larry.
larry I have never been here.
+theme
fred I'm Fred Nix. You're listening to Nix FM. This is Line Nine.
`),
  scene('A minute and eighteen seconds', 'Overhead detail of two mechanical stopwatches and a strip of punched paper curled over a reel deck.', `
+clock
stuart I have two clocks. One is on the wall. One is in my pocket. I'm putting the pocket watch under a mixing bowl.
fred I've got the tape head against the glass. I can hear somebody laughing.
+tape
~larry Who the hell keeps a live trout in a filing cabinet?
larry I am absolutely certain I can go the rest of my life without saying that.
stuart Mark the tape. Use the steady clock for elapsed time. If somebody corrects the wall clock, we lose the experiment.
fred I use the same trick timing a slow service. I log the date for people and count the ticks for the machine.
nora A minute passes. Larry opens the bottom drawer.
+hatch
larry Who the hell keeps a live trout in a filing cabinet?
+clock
stuart Seventy eight seconds. Exactly.
larry For the record, it was a photograph. For a minute there I was really rooting for the fish.
fred I'm keeping both clocks running. Somebody wants us to know how much time we have.
`),
  scene('What the snow remembers', 'Side light on eight parallel instrument cables disappearing into a wall of wind carved ice.', `
+boots
anna The cables are easy to follow. They go through the snow like the lines on the back of an old road map.
fred I traced eight of them to the aerial field. The ninth runs right under my boots.
larry Stop walking. I'm going to tap my microphone.
+relay
anna Heard it twice. Once on the headset, once in the ground.
fred I'm unplugging my headset. Try it again.
+relay
anna Once. Under us.
larry Good. We've isolated two paths. Terrible. I am now technically a public address system for a glacier.
fred I brought a contact microphone. I'm pressing it flat against the ice.
+glass
nora That's music. It's a woman playing three notes on a piano, over and over.
anna There's a name carved in the cable spool. June Bell. Night operator.
larry Set a place for June. We owe her a proper introduction.
`),
  scene('June had the night shift', 'An empty green vinyl chair opposite an ivory upright piano, light leaking from a radio booth.', `
+tape
nora I found June's log in a biscuit tin. She wrote in pencil so the ink wouldn't freeze. Listen to the last entry.
vera December twenty first. Played the little one her song. Weather closing in. If I can't get out, leave the line up.
fred I want to hear that piano again. Can you take the hiss off?
vera I can. First I make a copy. Noise is part of the evidence until we know what it is.
+glass
larry There's a little clunk before the third note.
vera That's the pedal. Listen to what happens when I line up two passes and flip the polarity of one.
+keys
nora The piano disappears. There's a second chair scraping the floor.
fred I thought she was alone out here.
larry Somebody sat with her every night. Our job is to find out who.
`),
  scene('The seat with your name on it', 'A black bakelite switchboard with eight cloth cords, one luminous amber socket left empty.', `
+line
maya I took the faceplate off the board. There's a little folded card behind the ninth jack.
fred I'm holding it up to the lamp. It says, whoever is listening.
larry Well. I got full control of this show and it lasted nearly five episodes.
anna That line goes all the way out to the listener. We can ask for a decision and bring the answer back into the room.
fred I'm leaving the ninth seat open. If you're listening on NixFM.com, look for Line Nine on Channel One.
maya The two switches tell you exactly what each one does. You can change your mind until the window closes.
larry And if nobody votes, I have to make the call. I'll put my name on it.
+dial
anna The switchboard just lit up in a room that doesn't have power.
fred I'd like to see the wiring diagram.
larry So would the wiring diagram.
+theme
`),
  scene('Six rooms and a very bad extension cord', 'A generator hall seen down the spine of a corrugated Antarctic hut, ochre work lamps and blue shadows.', `
+engine
devon Quick tour. Generator hall, tape room, galley, radio booth, machine shop and a cold lab with a lock on the inside.
marcus I bought a label maker. That's how we know which one is the galley.
fred I can see the lights dipping with every word I say. I'm going to hold a note.
larry Please don't. I can see the meter from here. I can also see the extension cord Marcus has run out the window.
marcus That powers the sign.
fred I didn't know we had a sign.
+power
devon We don't anymore. Look at the graph. Voltage steadied the instant I unplugged it.
larry Tiny lesson for anyone tuning a Linux box. Make one change. Keep a before and after. Especially when Marcus is within reach of a socket.
marcus It said welcome home, June.
fred I'm putting that sign in the window. We can light it when she answers.
`),
  scene('The hole in the map', 'Topographic tracing paper layered over a light box with a perfect blank circle in the center.', `
+wind
anna I've got an aerial survey of the ice. Every square has a number except the one we're standing on.
fred I'm looking at the raw file. That square has a value of zero.
maya And someone told the map to draw zero as transparent. Watch when I give missing readings a color of their own.
+keys
anna There it is. A perfect circle, a hundred yards across.
larry Zero means somebody measured it. Missing means nobody knows. Cost me three whole weekends to learn that writing a dashboard.
fred I'm writing the coordinates on my glove. The circle is centered on the cold lab.
anna On June's map the same circle is labeled, applause.
larry I have a deeply professional objection to any room in this building learning how to clap.
+floe
`),
  scene('A tape that cannot be rewound', 'An endless loop of quarter inch tape wound around brass rollers suspended from the ceiling.', `
+tape
vera The reels are empty. The tape runs up the wall, across the ceiling and back into the machine.
fred I marked it with a tiny white dot. I'm waiting for it to come around.
stuart If this is a loop, the dot gives us a start point. It's the same problem as a ring buffer. You need to know which sample is oldest.
larry I could put the last minute of my life on a loop. It would mostly be me looking for the end of a roll of tape.
+clock
fred I see two white dots now.
vera Hold the lamp still. One is on the oxide. One is punched clean through it.
stuart That's a read head up there. Down here is a cutter. It's making a permanent record of what the other head hears.
larry June built a second memory. Find me the bits she chose to keep.
`),
  scene('The oldest open ticket', 'Dust outlines a missing paper punch beside an olive drab minicomputer and folded green bar paper.', `
+keys
claire A printout from the station computer. One work order open since nineteen seventy eight.
fred I'm reading the last line. Please stop making my mother say goodnight twice.
nora The little one. June had a kid on the other end of the line.
larry That explains the song. It doesn't explain how the damn thing knew what Fred was going to say.
claire If a transmission times out, you send it again. If the first one actually got there, somebody hears it twice.
fred I give each message a number. When a retry arrives I can acknowledge it without playing it again.
+dial
nora June put a number on hers. Nine. Every single night.
larry Oh, June. You were trying to get one goodnight all the way through.
`),
  scene('Somebody left the light on', 'Amber window of a stranded Antarctic relay hut seen through a circular frost rimmed porthole.', `
+wind
larry This is Larry at the relay. I've got a confession. I keep checking the window for that sign.
fred I wired it to its own battery. I'm turning it on now.
+power
anna I see it. Welcome home, June.
nora There's another light on the ridge. It blinked back.
+line
fred I gave you full control, Larry. What are you going to do with it?
larry Give the most important switch to the person on the other end of this radio. You. Go to NixFM.com and open Line Nine.
anna Each decision stays in the station log. When the next watch takes over, they inherit what we did.
larry If we get this right, one woman who worked the night shift in nineteen seventy eight gets to finish a call.
fred I'm Fred Nix. The light stays on.
+theme
`),
];
