/// <reference types="node" />
/**
 * Offline tests for the DuckDuckGo web-search parsers & prompt formatting.
 * Fixtures are trimmed copies of real responses from html.duckduckgo.com and
 * lite.duckduckgo.com — no network access needed.
 *
 * Run: npm run test:web
 */
import assert from 'node:assert/strict';
import {
  MAX_SNIPPET_CHARS,
  MAX_SEARCH_RESULTS,
  decodeHtmlEntities,
  resolveDdgHref,
  isBlockedPage,
  parseHtmlResults,
  parseLiteResults,
  formatWebResultsForPrompt,
} from '../src/services/webSearch';
import type { WebSearchResult } from '../src/types';

// ---------------------------------------------------------------------------
// 1. Entity decoding
// ---------------------------------------------------------------------------

assert.equal(decodeHtmlEntities('a &amp; b'), 'a & b');
assert.equal(decodeHtmlEntities('It&#x27;s FOSS &quot;quoted&quot;'), "It's FOSS \"quoted\"");
assert.equal(decodeHtmlEntities('tag &lt;div&gt; &nbsp;…'), 'tag <div>  …');
assert.equal(decodeHtmlEntities('100 &gt; 99 &#38; more'), '100 > 99 & more');
assert.equal(decodeHtmlEntities('no entities here'), 'no entities here');

// ---------------------------------------------------------------------------
// 2. DuckDuckGo redirect unwrapping
// ---------------------------------------------------------------------------

assert.equal(
  resolveDdgHref(
    '//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpath%3Fa%3D1&amp;rut=abc123',
  ),
  'https://example.com/path?a=1',
);
assert.equal(resolveDdgHref('https://direct.example.com/page'), 'https://direct.example.com/page');
assert.equal(resolveDdgHref('//cdn.example.com/file.png'), 'https://cdn.example.com/file.png');
// Malformed percent-encoding must not throw
assert.equal(
  resolveDdgHref('//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.com%ZZ'),
  'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fx.com%ZZ',
);

// ---------------------------------------------------------------------------
// 3. html.duckduckgo.com parser (real markup, trimmed)
// ---------------------------------------------------------------------------

const htmlFixture = `<!DOCTYPE html>
<html>
<head><title>local llm android at DuckDuckGo</title></head>
<body class="body--html">
  <div class="serp__results">
    <div id="links" class="results">
      <div class="result results_links results_links_deep web-result ">
        <div class="links_main links_deep result__body">
          <h2 class="result__title">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fdineshsoudagar%2Flocal%2Dllms%2Don%2Dandroid&amp;rut=000d0da8f39cef70e1ada62deb4f9bbf651065f86fb498d608f230ff554691cc">Pocket LLM for Android (Local LLM Server, Offline &amp; Private)</a>
          </h2>
          <div class="result__extras">
            <div class="result__extras__url">
              <a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fdineshsoudagar%2Flocal%2Dllms%2Don%2Dandroid&amp;rut=000d0da8f39cef70e1ada62deb4f9bbf651065f86fb498d608f230ff554691cc">
                github.com/dineshsoudagar/local-llms-on-android
              </a>
            </div>
          </div>
          <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fdineshsoudagar%2Flocal%2Dllms%2Don%2Dandroid&amp;rut=000d0da8f39cef70e1ada62deb4f9bbf651065f86fb498d608f230ff554691cc">Turn your <b>Android</b> phone into a <b>local</b> <b>LLM</b> server for your home network, or chat privately on-device with text, images, PDFs.</a>
          <div class="clear"></div>
        </div>
      </div>
      <div class="result results_links results_links_deep web-result ">
        <div class="links_main links_deep result__body">
          <h2 class="result__title">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fitsfoss.com%2Fandroid%2Don%2Ddevice%2Dai%2F&amp;rut=a2a4294db109f73c1841464ab4614b4a1e22167a3697a6bf96cebeee800a1a6f">I Ran Local LLMs on My Android Phone - It&#x27;s FOSS</a>
          </h2>
          <div class="result__extras">
            <div class="result__extras__url">
              <a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fitsfoss.com%2Fandroid%2Don%2Ddevice%2Dai%2F&amp;rut=a2a4294db109f73c1841464ab4614b4a1e22167a3697a6bf96cebeee800a1a6f">
                itsfoss.com/android-on-device-ai/
              </a>
            </div>
          </div>
          <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fitsfoss.com%2Fandroid%2Don%2Ddevice%2Dai%2F&amp;rut=a2a4294db109f73c1841464ab4614b4a1e22167a3697a6bf96cebeee800a1a6f">Google AI Edge Gallery is an experimental open-source <b>Android</b> app that brings Google&#x27;s on-device AI power to your phone.</a>
          <div class="clear"></div>
        </div>
      </div>
      <div class="nav-link">
        <form action="/html/" method="post">
          <input type="submit" class='btn btn--alt' value="Next" />
        </form>
      </div>
    </div>
  </div>
</body>
</html>`;

const htmlResults = parseHtmlResults(htmlFixture);
assert.equal(htmlResults.length, 2, 'expected exactly 2 parsed results (nav links skipped)');

assert.equal(htmlResults[0].title, 'Pocket LLM for Android (Local LLM Server, Offline & Private)');
assert.equal(htmlResults[0].url, 'https://github.com/dineshsoudagar/local-llms-on-android');
assert.match(htmlResults[0].snippet, /^Turn your Android phone into a local LLM server/);
assert.ok(!htmlResults[0].snippet.includes('<b>'), 'tags stripped from snippet');
assert.ok(!htmlResults[0].snippet.includes('&amp;'), 'entities decoded in snippet');

assert.equal(htmlResults[1].title, "I Ran Local LLMs on My Android Phone - It's FOSS");
assert.equal(htmlResults[1].url, 'https://itsfoss.com/android-on-device-ai/');

// maxResults cap
assert.equal(parseHtmlResults(htmlFixture, 1).length, 1);

// No-results page parses to empty (not an error)
const noResultsFixture = `<html><body><div class="no-results">No results.</div></body></html>`;
assert.deepEqual(parseHtmlResults(noResultsFixture), []);
assert.ok(!isBlockedPage(noResultsFixture), 'no-results page is not a block page');

// ---------------------------------------------------------------------------
// 4. lite.duckduckgo.com parser (real markup, trimmed — note single quotes)
// ---------------------------------------------------------------------------

const liteFixture = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">
<html>
<head><meta http-equiv="content-type" content="text/html; charset=UTF-8"><title>expo sdk 57 at DuckDuckGo</title></head>
<body>
  <p class='extra'>&nbsp;</p>
  <div class="header">DuckDuckGo</div>
  <table border="0">
    <!-- Web results are present -->
    <tr>
      <td valign="top">1.&nbsp;</td>
      <td>
        <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexpo.dev%2Fchangelog%2Fsdk%2D57&amp;rut=b6275083679c69210c392d6ca3ba1c291e8c78451afcb444f5fdcd5be345c663" class='result-link'>Expo SDK 57</a>
      </td>
    </tr>
    <tr>
      <td>&nbsp;&nbsp;&nbsp;</td>
      <td class='result-snippet'>
        <b>SDK</b> 58 uses the scene-based life cycle by default. On <b>SDK</b> <b>57</b>, expo@57.0.23 adds opt-in scene support, enabled with the ios.enableSceneSupport property.
      </td>
    </tr>
    <tr>
      <td>&nbsp;&nbsp;&nbsp;</td>
      <td><span class='link-text'>expo.dev/changelog/sdk-57</span></td>
    </tr>
    <tr>
      <td valign="top">2.&nbsp;</td>
      <td>
        <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexpo.dev%2Fsdk%2F57&amp;rut=6a06509a5fd7cbf2df0760e911426e5a57dcc2b317a47703545cda1024caeabf" class='result-link'>Expo SDK — Expo</a>
      </td>
    </tr>
    <tr>
      <td>&nbsp;&nbsp;&nbsp;</td>
      <td class='result-snippet'>Features React Native 0.86 upgrade and a new SDK cadence.</td>
    </tr>
    <tr>
      <td>&nbsp;&nbsp;&nbsp;</td>
      <td><span class='link-text'>expo.dev/sdk/57</span></td>
    </tr>
  </table>
</body>
</html>`;

const liteResults = parseLiteResults(liteFixture);
assert.equal(liteResults.length, 2, 'expected 2 lite results (link-text spans ignored)');
assert.equal(liteResults[0].title, 'Expo SDK 57');
assert.equal(liteResults[0].url, 'https://expo.dev/changelog/sdk-57');
assert.match(liteResults[0].snippet, /scene-based life cycle by default/);
assert.ok(!liteResults[0].snippet.includes('<b>'));
assert.equal(liteResults[1].title, 'Expo SDK — Expo');
assert.equal(liteResults[1].url, 'https://expo.dev/sdk/57');
assert.match(liteResults[1].snippet, /React Native 0.86/);
assert.equal(parseLiteResults(liteFixture, 1).length, 1);
assert.deepEqual(parseLiteResults('<html><body>nothing here</body></html>'), []);

// ---------------------------------------------------------------------------
// 5. Bot-challenge detection
// ---------------------------------------------------------------------------

const blockedFixture = `<html><head><title>DuckDuckGo</title></head>
<body><div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm you're not a robot.</div></body></html>`;
assert.ok(isBlockedPage(blockedFixture));
assert.ok(!isBlockedPage(htmlFixture), 'normal results page is not a block page');
assert.deepEqual(parseHtmlResults(blockedFixture), [], 'blocked page yields no results');

// ---------------------------------------------------------------------------
// 6. Snippet trimming & search cap constants
// ---------------------------------------------------------------------------

assert.ok(MAX_SNIPPET_CHARS >= 200 && MAX_SNIPPET_CHARS <= 1000);
assert.ok(MAX_SEARCH_RESULTS >= 3 && MAX_SEARCH_RESULTS <= 10);

const longSnip = parseHtmlResults(
  htmlFixture.replace(
    'Turn your <b>Android</b> phone into a <b>local</b> <b>LLM</b> server for your home network, or chat privately on-device with text, images, PDFs.',
    'x'.repeat(MAX_SNIPPET_CHARS * 2),
  ),
);
assert.ok(longSnip.length > 0);
assert.ok(
  longSnip[0].snippet.length <= MAX_SNIPPET_CHARS + 1,
  `snippet capped at ${MAX_SNIPPET_CHARS} chars`,
);
assert.ok(longSnip[0].snippet.endsWith('…'));

// ---------------------------------------------------------------------------
// 7. Prompt formatting
// ---------------------------------------------------------------------------

const sampleResults: WebSearchResult[] = [
  {
    title: 'Expo SDK 57 changelog',
    url: 'https://expo.dev/changelog/sdk-57',
    snippet: 'SDK 57 uses the scene-based life cycle by default.',
  },
  {
    title: 'Upgrade Expo SDK',
    url: 'https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/',
    snippet: 'Learn how to incrementally upgrade your Expo SDK version.',
  },
  {
    title: 'Expo SDK reference',
    url: 'https://docs.expo.dev/versions/latest/',
    snippet: 'Access device and system functionality using Expo SDK packages.',
  },
];

assert.equal(formatWebResultsForPrompt([], 'anything'), '', 'empty results produce no block');

const formatted = formatWebResultsForPrompt(sampleResults, 'expo sdk 57');
assert.match(formatted, /\[Web search results for "expo sdk 57"/);
assert.match(formatted, /cite the source URL/);
assert.match(formatted, /1\. Expo SDK 57 changelog/);
assert.match(formatted, /https:\/\/expo\.dev\/changelog\/sdk-57/);
assert.match(formatted, /3\. Expo SDK reference/);
assert.ok(!formatted.includes('undefined'));

// Budget must always be respected, even with huge snippets
const greedy: WebSearchResult[] = Array.from({ length: 6 }, (_, i) => ({
  title: `Result ${i + 1} with a reasonably long descriptive title for testing budgets`,
  url: `https://example.com/deep/path/number/${i + 1}?with=query&and=more`,
  snippet: 'Lorem ipsum dolor sit amet. '.repeat(400),
}));
for (const budget of [400, 900, 1500, 2600]) {
  const out = formatWebResultsForPrompt(greedy, 'budget test', budget);
  assert.ok(out.length <= budget, `output ${out.length} exceeds budget ${budget}`);
  assert.ok(out.length > 0, `budget ${budget} should still include the header`);
}
// Budget smaller than the header → empty string rather than overflow
assert.equal(formatWebResultsForPrompt(greedy, 'q', 50), '');

console.log('ALL_WEB_SEARCH_TESTS_PASSED');
