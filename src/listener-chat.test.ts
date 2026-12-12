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
    expect(html).toContain('/api/chat/react');
    expect(html).toContain('/api/chat/edit');
    expect(html).toContain('/api/chat/unsend');
    expect(html).toContain('/api/chat/pin');
    expect(html).toContain('data-chat-reply');
    expect(html).toContain('data-chat-tapback');

    // Pin endpoint MUST also stay gated behind Verified Fred
    const pinIdx = serverTs.indexOf("if (path === '/api/chat/pin' && req.method === 'POST')");
    expect(pinIdx).toBeGreaterThan(0);
    expect(serverTs.slice(pinIdx, pinIdx + 220)).toContain('!isDirectVerifiedFred(req, peerIp)');
    expect(serverTs.slice(pinIdx, pinIdx + 220)).toContain('status: 403');
  });

  test('supports emoji tapbacks, threaded replies, own-message edit/unsend, host pinning, typing TTL, and disk persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nixfm-chat-full-'));
    try {
      const store = new ListenerChatStore(dir);
      const t0 = 1_800_000_000_000;

      const p1 = store.post({
        author: 'Alice',
        city: 'Atlanta, GA',
        text: 'Streets of ATL just cracked me up!',
        verifiedFred: false,
        clientKey: '203.0.113.10',
        clientId: 'client_alice_001',
        nowMs: t0,
      });
      expect(p1.ok).toBe(true);
      if (!p1.ok) throw new Error('expected ok');
      expect(p1.message.isMine).toBe(true);

      // Threaded reply referencing message #1
      const p2 = store.post({
        author: 'Bob',
        city: 'Austin, TX',
        text: 'That bucket of water kill-switch was wild!',
        verifiedFred: false,
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        replyToId: p1.message.id,
        nowMs: t0 + 4000,
      });
      expect(p2.ok).toBe(true);
      if (!p2.ok) throw new Error('expected ok');
      expect(p2.message.replyTo).toEqual({
        id: p1.message.id,
        author: 'Alice',
        text: 'Streets of ATL just cracked me up!',
      });

      // Emoji tapback add + second user +1 + toggle off + unsupported emoji rejection
      const rxBad = store.toggleReaction({
        id: p1.message.id,
        emoji: '<script>alert(1)</script>',
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        verifiedFred: false,
        nowMs: t0 + 5000,
      });
      expect(rxBad.ok).toBe(false);

      const rx1 = store.toggleReaction({
        id: p1.message.id,
        emoji: '🔥',
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        verifiedFred: false,
        nowMs: t0 + 5000,
      });
      expect(rx1.ok && rx1.added).toBe(true);

      const rx2 = store.toggleReaction({
        id: p1.message.id,
        emoji: '🔥',
        clientKey: '203.0.113.10',
        clientId: 'client_alice_001',
        verifiedFred: false,
        nowMs: t0 + 6000,
      });
      expect(rx2.ok && rx2.added).toBe(true);
      if (rx2.ok) {
        expect(rx2.message.reactions).toEqual([{ emoji: '🔥', count: 2, mine: true }]);
      }

      // Toggle off for Bob -> count drops to 1, mine=false for Bob
      const rx3 = store.toggleReaction({
        id: p1.message.id,
        emoji: '🔥',
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        verifiedFred: false,
        nowMs: t0 + 7000,
      });
      expect(rx3.ok && !rx3.added).toBe(true);
      if (rx3.ok) {
        expect(rx3.message.reactions).toEqual([{ emoji: '🔥', count: 1, mine: false }]);
      }

      // Non-owner cannot edit Alice's message; Alice CAN edit within 5 minutes and reply quote updates
      const badEdit = store.editMessage({
        id: p1.message.id,
        text: 'Hacked',
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        verifiedFred: false,
        nowMs: t0 + 8000,
      });
      expect(badEdit.ok).toBe(false);
      if (!badEdit.ok) expect(badEdit.status).toBe(403);

      const goodEdit = store.editMessage({
        id: p1.message.id,
        text: 'Streets of ATL just cracked me up so hard!',
        clientKey: '203.0.113.10',
        clientId: 'client_alice_001',
        verifiedFred: false,
        nowMs: t0 + 9000,
      });
      expect(goodEdit.ok).toBe(true);
      if (goodEdit.ok) {
        expect(goodEdit.message.editedAt).toBeTruthy();
      }

      // Pin + typing + disk persistence round-trip
      const pinRes = store.togglePin(p1.message.id);
      expect(pinRes.ok && pinRes.pinned?.id === p1.message.id).toBe(true);

      store.recordTyping({ author: 'Charlie', clientKey: '203.0.113.30', clientId: 'client_charlie', nowMs: t0 + 10_000 });
      expect(store.getActiveTypers('', t0 + 11_000)).toEqual(['Charlie']);
      expect(store.getActiveTypers('', t0 + 16_000)).toEqual([]); // TTL expired

      await store.flush();
      const reloaded = new ListenerChatStore(dir);
      await reloaded.load();
      const listed = reloaded.list();
      expect(listed.pinned?.id).toBe(p1.message.id);
      expect(listed.messages[0]!.reactions).toEqual([{ emoji: '🔥', count: 1, mine: false }]);
      expect(listed.messages[1]!.replyTo?.text).toContain('so hard!');

      // Non-owner cannot unsend; Bob can unsend his own message
      const badUnsend = reloaded.unsendOwnMessage({
        id: p2.message.id,
        clientKey: '203.0.113.10',
        clientId: 'client_alice_001',
        verifiedFred: false,
      });
      expect(badUnsend.ok).toBe(false);
      const goodUnsend = reloaded.unsendOwnMessage({
        id: p2.message.id,
        clientKey: '203.0.113.20',
        clientId: 'client_bob_002',
        verifiedFred: false,
      });
      expect(goodUnsend.ok && goodUnsend.deleted).toBe(true);
      expect(reloaded.list().messages.length).toBe(1);

      // On-Air Receipt stamping + persistence across reload
      const stamped = reloaded.markOnAir([p1.message.id], {
        segmentId: '016100-talk-test',
        title: 'Local AI Benchmarks',
        clipUrl: 'https://radio.nixfred.com/clip/clip-16100',
      });
      expect(stamped.updated).toBe(1);
      await reloaded.flush();
      const reloaded2 = new ListenerChatStore(dir);
      await reloaded2.load();
      expect(reloaded2.list().messages[0]!.onAir?.clipUrl).toBe('https://radio.nixfred.com/clip/clip-16100');
      expect(reloaded2.list().messages[0]!.onAir?.title).toBe('Local AI Benchmarks');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
