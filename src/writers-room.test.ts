import { describe, expect, test } from 'bun:test';
import {
  formatBeatSheetForPrompt,
  parseBeatSheetJson,
  planSegmentBeatSheet,
} from './writers-room.ts';

describe("Writers' Room 2-stage logic planner", () => {
  test('parses fenced or trailing-prose JSON beat sheets cleanly', () => {
    const raw = `Here is your plan:
\`\`\`json
{
  "thesis": "Local bare metal wins on reliability when cloud queues stall.",
  "openingHook": "Start mid-sentence comparing 20ms LAN latency against a 429 rate-limit page.",
  "beats": [
    {"step": 1, "speakerLead": "Devon", "focus": "Cite the real LAN response latency", "receipt": "Zero cloud egress"},
    {"step": 2, "speakerLead": "Maya", "focus": "Push back on hardware upkeep and fan noise", "receipt": "Noctua curve trade-offs"},
    {"step": 3, "speakerLead": "Devon", "focus": "Concede setup effort but show 24/7 uptime math", "receipt": "Zero monthly API bills"}
  ],
  "payoff": "Maya agrees local wins once the rack stays quiet.",
  "logicGuard": "Do not confuse VRAM capacity with network bandwidth."
}
\`\`\`
Done!`;

    const parsed = parseBeatSheetJson(raw, ['Devon', 'Maya']);
    expect(parsed).not.toBeNull();
    expect(parsed!.beats.length).toBe(3);
    expect(parsed!.thesis).toContain('Local bare metal');
    const block = formatBeatSheetForPrompt(parsed);
    expect(block).toContain('CENTRAL THESIS');
    expect(block).toContain('BEAT 2 (Maya leads)');
    expect(block).toContain('LOGIC GUARD');
  });

  test('fails open (returns null) on malformed output or busy LLM without throwing', async () => {
    const bad = await planSegmentBeatSheet({
      format: 'talk',
      title: 'Test Segment',
      hosts: ['Claire', 'Larry'],
      angle: 'Test',
      facts: ['Fact 1'],
      ollamaChat: async () => 'not json at all',
    });
    expect(bad).toBeNull();

    const err = await planSegmentBeatSheet({
      format: 'mirror',
      title: 'Test Mirror',
      hosts: ['Claire', 'Larry'],
      angle: 'Test',
      facts: ['Fact 1'],
      ollamaChat: async () => {
        throw new Error('hex Ollama busy');
      },
    });
    expect(err).toBeNull();
  });
});
