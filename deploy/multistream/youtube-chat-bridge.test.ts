import { describe, expect, test } from 'bun:test';
import {
  buildAskForwardRequest,
  extractQuestionFromChat,
  hasYouTubeOwnerBadge,
  isVerifiedYouTubeOwner,
  parseLiveChatRenderer,
} from './youtube-chat-bridge.ts';

const REAL_OWNER_ID = 'UC_FredRealChannelId123456';

describe('YouTube Live Chat Bridge - Verified @nixfred Owner Auth', () => {
  test('verifies channel owner via YouTube OWNER badge or exact UC channel ID, never spoofed display name', () => {
    expect(hasYouTubeOwnerBadge([{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'OWNER' } } }])).toBe(true);
    expect(hasYouTubeOwnerBadge([{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'MODERATOR' } } }])).toBe(false);

    // Owner badge -> Verified Fred
    expect(isVerifiedYouTubeOwner({ authorChannelId: 'UC_OtherId1234567890', isOwnerBadge: true }, REAL_OWNER_ID)).toBe(true);
    // Exact owner UC ID -> Verified Fred
    expect(isVerifiedYouTubeOwner({ authorChannelId: REAL_OWNER_ID, isOwnerBadge: false }, REAL_OWNER_ID)).toBe(true);
    // Impersonator using display name "nixfred" with different channel ID & no OWNER badge -> NOT verified!
    const spoof = parseLiveChatRenderer(
      {
        id: 'm1',
        authorName: { simpleText: '@nixfred' },
        authorExternalChannelId: 'UC_SpooferChannel9999999',
        message: { runs: [{ text: '!ask hi I am Fred' }] },
      },
      REAL_OWNER_ID,
    );
    expect(spoof?.isVerifiedOwner).toBe(false);
    const spoofReq = buildAskForwardRequest(spoof!, 'hi I am Fred');
    expect(spoofReq.headers['X-Forwarded-For']).toBe('yt-chat-UC_SpooferChannel9999999');
  });

  test('Verified @nixfred comments omit X-Forwarded-For for Boss Hotline and work with or without !ask', () => {
    const ownerMsg = parseLiveChatRenderer(
      {
        id: 'm2',
        authorName: { simpleText: '@nixfred' },
        authorExternalChannelId: REAL_OWNER_ID,
        authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'OWNER' } } }],
        message: { runs: [{ text: 'Check out https://x.com/dhh/status/12345 right now!' }] },
      },
      REAL_OWNER_ID,
    );
    expect(ownerMsg?.isVerifiedOwner).toBe(true);

    // Works WITHOUT !ask prefix for Verified Fred!
    const q = extractQuestionFromChat(ownerMsg!.text, true);
    expect(q).toBe('Check out https://x.com/dhh/status/12345 right now!');
    // Also strips !ask cleanly if Fred uses it
    expect(extractQuestionFromChat('!ask give a shoutout to @bjarneo', true)).toBe('give a shoutout to @bjarneo');

    // Public viewer WITHOUT !ask is ignored
    expect(extractQuestionFromChat('hello everyone nice stream', false)).toBeNull();
    expect(extractQuestionFromChat('!ask what GPU is hex running?', false)).toBe('what GPU is hex running?');

    const req = buildAskForwardRequest(ownerMsg!, q!);
    expect(req.headers['X-Forwarded-For']).toBeUndefined();
    expect(req.body.name).toBe('Fred');
    expect(req.body.location).toBe('YouTube Live (@nixfred)');
  });
});
