import { describe, expect, test } from 'bun:test';
import { buildPublicListenerIdentityBlock, detectMisaddressedAsFred } from './qa-identity.ts';

describe('Public Q&A Caller Identity Guardrail (never misaddress callers as Fred)', () => {
  test('catches every real misaddressing pattern observed in today transcripts', () => {
    expect(detectMisaddressedAsFred('That is surprisingly heavy, Fred.')).not.toBeNull();
    expect(detectMisaddressedAsFred('I know this much, Fred: blockchains take time.')).not.toBeNull();
    expect(detectMisaddressedAsFred("Fred, that's a direct studio ping from your engineering partner.")).not.toBeNull();
    expect(detectMisaddressedAsFred("You know what that means, Fred. He's building something real.")).not.toBeNull();
    expect(detectMisaddressedAsFred('Hey Fred, thanks for calling in from Goodyear Arizona!')).not.toBeNull();
    expect(detectMisaddressedAsFred("Oh man, Gregory, that's a direct studio ping from your engineering partner.")).not.toBeNull();
    expect(detectMisaddressedAsFred("It's not just herdr anymore - it's a collaborative brain dump.")).not.toBeNull();
    expect(detectMisaddressedAsFred('You are not even being subtle about it.')).not.toBeNull();
  });

  test('allows genuine third-person mentions of Fred while addressing the real caller', () => {
    expect(detectMisaddressedAsFred('Hey Gregory, appreciate you calling in from Goodyear Arizona! Fred built NIX/FM to run 100% locally.')).toBeNull();
    expect(detectMisaddressedAsFred('Great shoutout from SledgeHammer45 on X Live! Glad you love the call-in booth.')).toBeNull();
    expect(detectMisaddressedAsFred('InTheoryTV from Fort Collins asks if we tried Inkling 2 on our network yet.')).toBeNull();
    expect(detectMisaddressedAsFred("Honestly, Fred's lab box in Atlanta handles all of this locally without cloud bills.")).toBeNull();
  });

  test('builds clear public listener identity prompt block naming the real caller', () => {
    const blk = buildPublicListenerIdentityBlock('Gregory', 'Goodyear Arizona');
    expect(blk).toContain('Gregory (Goodyear Arizona) — NOT Fred!');
    expect(blk).toContain('Address them ONLY as "Gregory"');
  });
});
