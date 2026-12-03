import { describe, expect, test } from 'bun:test';
import { parseGithubTrendingHtml } from './github-trending.ts';

const SAMPLE_HTML = `
<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="/elementalsouls/Claude-BugHunter">elementalsouls / Claude-BugHunter</a></h2>
  <p class="col-9 color-fg-muted my-1 pr-4">A Claude Code skill bundle for bug hunting and external red-team work</p>
  <span itemprop="programmingLanguage">Python</span>
  <a href="/elementalsouls/Claude-BugHunter/stargazers"> 4,210 </a>
  <span>1,595 stars today</span>
</article>
<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="/obra/superpowers">obra / superpowers</a></h2>
  <p class="col-9 color-fg-muted my-1 pr-4">An agentic skills framework &amp; software development methodology</p>
  <span itemprop="programmingLanguage">Shell</span>
  <a href="/obra/superpowers/stargazers"> 9,102 </a>
  <span>973 stars today</span>
</article>
<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="/HKUDS/CLI-Anything">HKUDS / CLI-Anything</a></h2>
  <p class="col-9 color-fg-muted my-1 pr-4">CLI-Anything: Making ALL Software Agent-Native</p>
  <span itemprop="programmingLanguage">Python</span>
  <a href="/HKUDS/CLI-Anything/stargazers"> 2,340 </a>
  <span>577 stars today</span>
</article>
<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="/fourth/ignored">fourth / ignored</a></h2>
</article>
`;

describe('GitHub Trending Top 3 Daily Harvester', () => {
  test('parses top 3 trending repos with rank, language, description, and daily star velocity', () => {
    const top3 = parseGithubTrendingHtml(SAMPLE_HTML, 3);
    expect(top3.length).toBe(3);
    expect(top3[0]!.rank).toBe(1);
    expect(top3[0]!.repo).toBe('elementalsouls/Claude-BugHunter');
    expect(top3[0]!.language).toBe('Python');
    expect(top3[0]!.starsToday).toBe('1,595');
    expect(top3[0]!.totalStars).toBe('4,210');
    expect(top3[1]!.repo).toBe('obra/superpowers');
    expect(top3[1]!.description).toContain('& software development');
    expect(top3[2]!.rank).toBe(3);
    expect(top3[2]!.repo).toBe('HKUDS/CLI-Anything');
  });
});
