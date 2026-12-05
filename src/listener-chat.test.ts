import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBlockedChatContent, ListenerChatStore } from './listener-chat.ts';

describe('ListenerChatStore (NIX/FM 2.0 Live Listener Chat)', () => {
  test('posts, persists, queries incrementally with since, deletes, and clears with monotonic IDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-chat-'));
    try {
      const store = new ListenerChatStore(dir);
      await store.load();
      expect(store.getSummary()).toEqual({ latestId: 0, count: 0, lastAt: null, lastAuthor: null });

      const t0 = 1_800_000_000_000;
      const r1 = store.post({
        author: 'OldJobobo',
        city: 'Denver, CO',
        text: 'Yo NIX/FM sounding crisp tonight!',
        verifiedFred: false,
        clientKey: '198.51.100.10',
        nowMs: t0,
      });
      expect(r1.ok).toBe(true);
      if (!r1.ok) throw new Error('expected ok');
      expect(r1.message.id).toBe(1);
      expect(r1.message.source).toBe('web');
      expect(r1.message.verifiedFred).toBe(false);

      const r2 = store.post({
        author: '',
        city: 'Atlanta, GA',
        text: 'Appreciate you tuning in!',
        verifiedFred: true,
        clientKey: '10.0.0.1',
        nowMs: t0 + 500,
      });
      expect(r2.ok).toBe(true);
      if (!r2.ok) throw new Error('expected ok');
      expect(r2.message.id).toBe(2);
      expect(r2.message.author).toBe('Fred');
      expect(r2.message.source).toBe('studio');
      expect(r2.message.verifiedFred).toBe(true);

      expect(store.list({ since: 1 }).messages.map((m) => m.id)).toEqual([2]);
      expect(store.getSummary().latestId).toBe(2);
      expect(store.getSummary().count).toBe(2);

      // Persists cleanly to disk and preserves monotonic IDs across reload
      await store.flush();
      const store2 = new ListenerChatStore(dir);
      await store2.load();
      expect(store2.list().messages.length).toBe(2);
      expect(store2.deleteMessage(1)).toBe(true);
      expect(store2.list().messages.map((m) => m.id)).toEqual([2]);

      expect(store2.clear()).toBe(1);
      expect(store2.list().messages.length).toBe(0);
      const r3 = store2.post({
        author: 'Marco',
        text: 'Back again!',
        verifiedFred: false,
        clientKey: '198.51.100.20',
        nowMs: t0 + 5000,
      });
      expect(r3.ok).toBe(true);
      if (r3.ok) expect(r3.message.id).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('enforces rate limits, duplicate cooldowns, and moderation blocks for public listeners (exempting Verified Fred)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-chat-rl-'));
    try {
      const store = new ListenerChatStore(dir);
      const t0 = 1_800_000_000_000;

      // Empty message rejected
      expect(store.post({ author: 'Bob', text: '   ', verifiedFred: false, clientKey: '1.2.3.4', nowMs: t0 }).ok).toBe(false);

      // Spam link blocked
      expect(isBlockedChatContent('Claim free crypto airdrop now at bit.ly/scam')).toBe(true);
      const blocked = store.post({
        author: 'Bot',
        text: 'free crypto airdrop claim!',
        verifiedFred: false,
        clientKey: '1.2.3.4',
        nowMs: t0,
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.status).toBe(400);

      // Cooldown (3s)
      const ok1 = store.post({ author: 'Alice', text: 'Hello!', verifiedFred: false, clientKey: '1.2.3.4', nowMs: t0 });
      expect(ok1.ok).toBe(true);
      const fast = store.post({ author: 'Alice', text: 'Too fast!', verifiedFred: false, clientKey: '1.2.3.4', nowMs: t0 + 1000 });
      expect(fast.ok).toBe(false);
      if (!fast.ok) expect(fast.status).toBe(429);

      // Duplicate text within 15s blocked
      const dup = store.post({ author: 'Alice', text: 'hello!', verifiedFred: false, clientKey: '1.2.3.4', nowMs: t0 + 5000 });
      expect(dup.ok).toBe(false);
      if (!dup.ok) expect(dup.status).toBe(429);

      // Verified Fred is never rate-limited
      const f1 = store.post({ author: 'Fred', text: 'Msg 1', verifiedFred: true, clientKey: '10.0.0.1', nowMs: t0 });
      const f2 = store.post({ author: 'Fred', text: 'Msg 2', verifiedFred: true, clientKey: '10.0.0.1', nowMs: t0 + 100 });
      expect(f1.ok && f2.ok).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('server routes gate chat moderation behind Verified Fred and UI wires flashing CHAT tab cleanly', () => {
    const serverTs = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8');
    expect(serverTs).toContain("if (path === '/api/chat' && req.method === 'GET')");
    expect(serverTs).toContain("if (path === '/api/chat' && req.method === 'POST')");
    expect(serverTs).toContain('chat: listenerChat.getSummary()');
    for (const ep of ['/api/chat/delete', '/api/chat/clear']) {
      const idx = serverTs.indexOf(`if (path === '${ep}' && req.method === 'POST')`);
      expect(idx).toBeGreaterThan(0);
      expect(serverTs.slice(idx, idx + 220)).toContain('!isDirectVerifiedFred(req, peerIp)');
      expect(serverTs.slice(idx, idx + 220)).toContain('status: 403');
    }

    const html = readFileSync(join(import.meta.dir, '../public/v2/index.html'), 'utf8');
    expect(html).toContain('data-tab="chat"');
    expect(html).toContain('id="tab-chat"');
    expect(html).toContain('id="chatFeed"');
    expect(html).toContain('id="chatMsgInput"');
    expect(html).toContain('chat-flash');
  });
});
