import { describe, expect, test } from 'bun:test';
import {
  extractReadmeImageCandidates,
  extractSharesheetImageCandidates,
  isBadgeOrUnusableImageUrl,
  isSafePublicHttpUrl,
  parseGitHubRepoUrl,
  shouldTrySourceArt,
} from './source-art.ts';

describe('source-first artwork extraction (README hero + article sharesheet)', () => {
  test('isSafePublicHttpUrl blocks SSRF private/loopback/tailnet targets and allows public HTTPS', () => {
    expect(isSafePublicHttpUrl('https://github.com/nixfred/NixFM')).not.toBeNull();
    expect(isSafePublicHttpUrl('https://arstechnica.com/ai/2026/12/test/')).not.toBeNull();
    expect(isSafePublicHttpUrl('http://127.0.0.1:8080/a.png')).toBeNull();
    expect(isSafePublicHttpUrl('http://10.0.0.46/art.jpg')).toBeNull();
    expect(isSafePublicHttpUrl('http://100.88.12.5/art.jpg')).toBeNull();
    expect(isSafePublicHttpUrl('https://whi.tail0940f.ts.net/a.png')).toBeNull();
    expect(isSafePublicHttpUrl('http://localhost/x.png')).toBeNull();
    expect(isSafePublicHttpUrl('http://[::ffff:127.0.0.1]/x.png')).toBeNull();
    expect(isSafePublicHttpUrl('http://[::ffff:10.0.0.46]/x.png')).toBeNull();
    expect(isSafePublicHttpUrl('https://example.com:7700/internal/next')).toBeNull();
    expect(isSafePublicHttpUrl('file:///etc/passwd')).toBeNull();
    expect(isSafePublicHttpUrl('https://user:pass@example.com/a.png')).toBeNull();
  });

  test('parseGitHubRepoUrl parses repo URLs and rejects non-repo GitHub sections', () => {
    expect(parseGitHubRepoUrl('https://github.com/nixfred/NixFM')).toEqual({ owner: 'nixfred', repo: 'NixFM' });
    expect(parseGitHubRepoUrl('https://github.com/basecamp/omarchy/releases/tag/v2.0')).toEqual({
      owner: 'basecamp',
      repo: 'omarchy',
    });
    expect(parseGitHubRepoUrl('https://github.com/topics/omarchy')).toBeNull();
    expect(parseGitHubRepoUrl('https://github.com/trending')).toBeNull();
    expect(parseGitHubRepoUrl('https://example.com/foo/bar')).toBeNull();
  });

  test('extractReadmeImageCandidates skips badges, tiny icons, SVGs, and code blocks while resolving hero graphics', () => {
    const md = [
      '[![Build](https://img.shields.io/github/actions/workflow/status/nixfred/NixFM/ci.yml)](https://github.com/nixfred/NixFM)',
      '<img src="assets/tiny-logo.png" width="24" height="24">',
      '![Logo](assets/logo.svg)',
      '```markdown',
      '![Example Inside Code Block](docs/fake-example.png)',
      '```',
      '<p align="center"><img src="docs/screenshots/studio-desktop.png" width="100%" alt="Hero"></p>',
      '![Blob Image](https://github.com/nixfred/NixFM/blob/main/docs/screenshots/tv-mode-16x9.png)',
      '![Relative](./docs/screenshots/crew-desktop.png)',
    ].join('\n');

    const candidates = extractReadmeImageCandidates(md, 'nixfred', 'NixFM', 'HEAD');
    expect(candidates).toEqual([
      'https://raw.githubusercontent.com/nixfred/NixFM/HEAD/docs/screenshots/studio-desktop.png',
      'https://raw.githubusercontent.com/nixfred/NixFM/main/docs/screenshots/tv-mode-16x9.png',
      'https://raw.githubusercontent.com/nixfred/NixFM/HEAD/docs/screenshots/crew-desktop.png',
    ]);
  });

  test('extractSharesheetImageCandidates parses og:image and twitter:image in priority order regardless of attr order', () => {
    const html = `<!doctype html><html><head>
      <meta name="twitter:image" content="https://cdn.example.com/tw-card.jpg">
      <meta content="/images/hero.jpg?w=1200&amp;q=85" property="og:image">
      <meta property="og:image:secure_url" content="https://cdn.example.com/og-hero-secure.jpg">
      <meta property="og:image" content="https://opengraph.githubassets.com/abc123/owner/repo">
      <link rel="image_src" href="https://cdn.example.com/fallback.png">
    </head><body></body></html>`;

    const candidates = extractSharesheetImageCandidates(html, 'https://news.example.com/2026/story');
    expect(candidates).toEqual([
      'https://cdn.example.com/og-hero-secure.jpg',
      'https://news.example.com/images/hero.jpg?w=1200&q=85',
      'https://cdn.example.com/tw-card.jpg',
      'https://cdn.example.com/fallback.png',
    ]);
    expect(isBadgeOrUnusableImageUrl('https://opengraph.githubassets.com/abc/o/r')).toBe(true);
    expect(isBadgeOrUnusableImageUrl('https://repository-images.githubusercontent.com/123/abc')).toBe(false);
  });

  test('shouldTrySourceArt targets external articles and GitHub repos while skipping station domains and custom street/larry shows', () => {
    expect(shouldTrySourceArt('https://github.com/nixfred/NixFM', 'talk')).toBe(true);
    expect(shouldTrySourceArt('https://techcrunch.com/2026/12/01/ai-story/', 'talk')).toBe(true);
    expect(shouldTrySourceArt('https://nixfred.com', 'talk')).toBe(false);
    expect(shouldTrySourceArt('https://radio.nixfred.com', 'talk')).toBe(false);
    expect(shouldTrySourceArt('https://radio.omarchy.org/', 'talk')).toBe(false);
    expect(shouldTrySourceArt('https://techcrunch.com/', 'talk')).toBe(false);
    expect(shouldTrySourceArt('https://techcrunch.com/2026/12/01/ai-story/', 'street')).toBe(false);
    expect(shouldTrySourceArt('https://github.com/nixfred/NixFM', 'larry')).toBe(false);
  });
});
