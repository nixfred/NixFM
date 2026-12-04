import { describe, expect, test } from 'bun:test';
import {
  isUpstreamOmarchyQuestion,
  parseOmarchyReleaseNotes,
  parseReleasesAtomXml,
  shouldInjectLarryActivityInQa,
  type OmarchyReleaseEntry,
} from './omarchy-grounding.ts';

describe('omarchy-grounding', () => {
  test('isUpstreamOmarchyQuestion catches upstream 4.6 release questions and excludes Fred personal plugins', () => {
    expect(
      isUpstreamOmarchyQuestion(
        'What feature are you most looking forward to in the new Omarchy 4.6 release? What bug fix are you most happy to see patched? When do you think final 4.6 will be released?',
      ),
    ).toBe(true);
    expect(isUpstreamOmarchyQuestion('Does Omarchy 4.6rc3 switch to systemd-boot and Secure Boot?')).toBe(true);
    expect(isUpstreamOmarchyQuestion('Tell me about OmaGuard on Omarchy')).toBe(false);
    expect(isUpstreamOmarchyQuestion('How does Blip iMessage work on Omarchy?')).toBe(false);
    expect(isUpstreamOmarchyQuestion('How does radio.omarchy.org work?')).toBe(false);
  });

  test('shouldInjectLarryActivityInQa blocks unrelated Larry commit logs from bleeding into Omarchy 4.6 Q&A', () => {
    expect(
      shouldInjectLarryActivityInQa(
        'What feature are you most looking forward to in the new Omarchy 4.6 release?',
        false,
      ),
    ).toBe(false);
    expect(shouldInjectLarryActivityInQa('What has Larry been working on lately?', false)).toBe(true);
    expect(shouldInjectLarryActivityInQa('What changed on nixnet this week?', false)).toBe(true);
  });

  test('parseOmarchyReleaseNotes extracts headline features, rc3 technical bullets, bug fixes, and RC timeline', () => {
    const sample: OmarchyReleaseEntry[] = [
      {
        tag: 'v4.6.0-rc3',
        name: 'v4.6.0-rc3',
        publishedAt: '2026-12-02T19:47:11Z',
        prerelease: true,
        url: 'https://github.com/omacom/omarchy/releases/tag/v4.6.0-rc3',
        body: `> Warning: release candidate.

Omarchy 4.6 brings open models home. Your coding agents can now run on a model that lives entirely on your own machine or tailnet.

## New in rc3
- **systemd-boot default and UEFI Secure Boot:** Ships HSM-signed linux-omarchy kernels and sudo omarchy-boot-secure enable.
- **Boot splash and dual-boot fixes:** Fixes black external monitors on NVIDIA USB-C docks by skipping NVIDIA DRM devices in omarchy-splash-hold.

## Bug Fixes
- Fix desktop apps getting silently killed by giving PipeWire realtime priority through rtkit by @emirb in #16824
- Fix a docked laptop suspending when its Thunderbolt displays reconnect by @dhh in #20325
`,
      },
      {
        tag: 'v4.6.0-rc2',
        name: 'v4.6.0-rc2',
        publishedAt: '2026-12-01T00:14:23Z',
        prerelease: true,
        url: 'https://github.com/omacom/omarchy/releases/tag/v4.6.0-rc2',
        body: '',
      },
    ];

    const parsed = parseOmarchyReleaseNotes(sample);
    expect(parsed.overview).toContain('open models home');
    expect(parsed.rcHighlights.some((h) => h.includes('systemd-boot'))).toBe(true);
    expect(parsed.bugFixes.some((f) => f.includes('rtkit') && f.includes('#16824'))).toBe(true);
    expect(parsed.timeline).toContain('v4.6.0-rc3 (2026-12-02, RC)');
    expect(parsed.timeline).toContain('v4.6.0-rc2 (2026-12-01, RC)');
  });

  test('parseReleasesAtomXml parses zero-rate-limit GitHub release Atom XML', () => {
    const xml = `<?xml version="1.0"?>
    <feed>
      <entry>
        <title>v4.6.0-rc3</title>
        <updated>2026-12-02T19:48:12Z</updated>
        <link href="https://github.com/omacom/omarchy/releases/tag/v4.6.0-rc3"/>
        <content type="html">&lt;p&gt;Omarchy 4.6 brings open models home.&lt;/p&gt;&lt;h2&gt;New in rc3&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;systemd-boot default&lt;/li&gt;&lt;/ul&gt;</content>
      </entry>
    </feed>`;
    const out = parseReleasesAtomXml(xml);
    expect(out.length).toBe(1);
    expect(out[0]!.tag).toBe('v4.6.0-rc3');
    expect(out[0]!.body).toContain('systemd-boot default');
  });
});
