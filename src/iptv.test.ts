import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIptvPlaylist, buildXmltvEpg, escapeXml, formatXmltvUtc } from './iptv.ts';

describe('NIX/FM IPTV M3U8 Playlist & XMLTV EPG (Uber TV / IPTV Players)', () => {
  test('generates valid M3U8 playlist with url-tvg EPG and both CH 1 and CH 2 HLS streams', () => {
    const m3u = buildIptvPlaylist('https://radio.nixfred.com/');
    expect(m3u).toStartWith('#EXTM3U url-tvg="https://radio.nixfred.com/iptv/epg.xml"\n');
    expect(m3u).toContain('tvg-id="nixfm.ch1"');
    expect(m3u).toContain('group-title="NIX/FM"');
    expect(m3u).toContain('https://radio.nixfred.com/iptv/ch1/stream.m3u8');
    expect(m3u).toContain('tvg-id="nixfm.ch2"');
    expect(m3u).toContain('https://radio.nixfred.com/iptv/ch2/stream.m3u8');
  });

  test('generates well-formed XMLTV EPG with live now-playing slots and 24h schedule for CH 1 & CH 2', () => {
    const nowMs = Date.UTC(2026, 11, 5, 4, 15, 0);
    const xml = buildXmltvEpg({
      publicOrigin: 'https://radio.nixfred.com',
      nowMs,
      ch1Now: {
        title: 'Larry & Marcus: Omarchy <v2> "Live"',
        subtitle: 'Atlanta Studio & Friends',
        elapsedSec: 45,
        durationSec: 240,
      },
      ch1Upcoming: [{ title: 'Dev Bait: cool/repo', subtitle: 'GitHub Review', durationSec: 210 }],
      ch2Now: {
        title: 'Oh-Mah-Chee',
        artist: 'tommyent',
        track: 21,
        backstory: 'How to pronounce Omarchy with a silent R.',
        elapsedSec: 120,
        durationSec: 330,
      },
      ch2Next: { title: 'Boot Up Your New Digital World', artist: 'Suvikyi', track: 20 },
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<channel id="nixfm.ch1">');
    expect(xml).toContain('<channel id="nixfm.ch2">');
    expect(xml).toContain('Larry &amp; Marcus: Omarchy &lt;v2&gt; &quot;Live&quot;');
    expect(xml).toContain('#21 Oh-Mah-Chee by tommyent');
    expect(xml).toContain('#20 Boot Up Your New Digital World by Suvikyi');
    expect(xml).toContain(formatXmltvUtc(nowMs - 45_000));
    expect(xml).toContain('generator-info-url="https://radio.nixfred.com"');
    expect(buildXmltvEpg({ publicOrigin: 'https://nixfm.com', nowMs })).toContain('generator-info-url="https://nixfm.com"');
    expect(xml.endsWith('</tv>\n')).toBe(true);
    expect(escapeXml('a&b<c>d"e\'f')).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');
  });

  test('wires /iptv/nixfm.m3u8, /iptv/epg.xml, and Edge nginx /iptv/ch1 + /iptv/ch2 proxies', () => {
    const serverTs = readFileSync(join(import.meta.dir, 'server.ts'), 'utf8');
    expect(serverTs).toContain("path === '/iptv/nixfm.m3u8'");
    expect(serverTs).toContain("path === '/iptv/epg.xml'");

    const edgeNginx = readFileSync(join(import.meta.dir, '../deploy/edge/nginx-nixfm-edge.conf'), 'utf8');
    expect(edgeNginx).toContain('location ^~ /iptv/ch1/');
    expect(edgeNginx).toContain('location ^~ /iptv/ch2/');
  });
});
