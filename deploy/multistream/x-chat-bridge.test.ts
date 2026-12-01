import { describe, expect, test } from 'bun:test';
import {
  cleanXCommentText,
  computeNextPollDelayMs,
  estimateCallCostUsd,
  extractGitHubRepoFromComment,
} from './x-chat-bridge.ts';

describe('X Live Comment Bridge spend controls & parsing', () => {
  test('cleans leading @mentions, entities, and t.co links from X replies', () => {
    expect(cleanXCommentText('@NixFred @Sledge_Hammer45 this is pretty sweet &amp; wild https://t.co/abc123XYZ')).toBe(
      'this is pretty sweet & wild',
    );
    expect(cleanXCommentText('@NixFred Larry, how fast is hex running right now?')).toBe(
      'Larry, how fast is hex running right now?',
    );
  });

  test('detects GitHub repo URLs for automatic Dev Bait triggering', () => {
    expect(extractGitHubRepoFromComment('@NixFred check out https://github.com/nixfred/NixFM.git!')).toBe(
      'https://github.com/nixfred/NixFM',
    );
    expect(extractGitHubRepoFromComment('@NixFred love the show!')).toBeNull();
  });

  test('backs off polling interval as chat goes quiet and estimates spend accurately', () => {
    const now = Date.now();
    expect(computeNextPollDelayMs(now - 2 * 60_000, now)).toBe(45_000);
    expect(computeNextPollDelayMs(now - 25 * 60_000, now)).toBe(120_000);
    expect(computeNextPollDelayMs(now - 90 * 60_000, now)).toBe(300_000);
    expect(estimateCallCostUsd(0, 0)).toBe(0);
    expect(estimateCallCostUsd(2, 1)).toBe(0.015);
  });
});
