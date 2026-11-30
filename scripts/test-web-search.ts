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
  MAX_QUERY_CHARS,
  MAX_SNIPPET_CHARS,
  MAX_SEARCH_RESULTS,
  WebSearchError,
  clearSearchCache,
  decodeHtmlEntities,
  resolveDdgHref,
  isBlockedPage,
  parseHtmlResults,
  parseLiteResults,
  parseInstantAnswer,
  parseWikipediaSearch,
  formatWebResultsForPrompt,
  searchWeb,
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

// Very long queries are bounded before they reach the prompt header
const hugeQuery = 'q'.repeat(MAX_QUERY_CHARS * 3);
const longQueryBlock = formatWebResultsForPrompt(sampleResults, hugeQuery);
assert.ok(longQueryBlock.length > 0);
assert.ok(!longQueryBlock.includes(hugeQuery), 'query is truncated to MAX_QUERY_CHARS');

// ---------------------------------------------------------------------------
// 8. Parser robustness (extra classes / attribute order, ads, false positives)
// ---------------------------------------------------------------------------

const reorderedHtml = htmlFixture
  .replace(
    '<a rel="nofollow" class="result__a"',
    '<a class="result__a extra-class" rel="nofollow"',
  )
  .replace('<a class="result__snippet"', '<a class="extra result__snippet"');
const reorderedResults = parseHtmlResults(reorderedHtml);
assert.equal(reorderedResults.length, 2, 'extra/reordered classes still parse');
assert.equal(reorderedResults[0].title, 'Pocket LLM for Android (Local LLM Server, Offline & Private)');

const reorderedLite = liteFixture
  .replace("class='result-link'", "class='result-link extra'")
  .replace("class='result-snippet'", "class='extra result-snippet'");
assert.equal(parseLiteResults(reorderedLite).length, 2, 'extra lite classes still parse');

// A search *about* anomalies/CAPTCHAs must not be mistaken for a block page.
const anomalyResultsFixture = `<html><body>
  <div class="result results_links results_links_deep web-result">
    <a class="result__a" href="https://example.com/anomaly-detection">Anomaly detection &amp; CAPTCHA handling</a>
    <a class="result__snippet" href="https://example.com/anomaly-detection">How anomaly detection and CAPTCHA challenges work.</a>
  </div>
</body></html>`;
assert.ok(!isBlockedPage(anomalyResultsFixture), 'generic words do not trigger block detection');
assert.equal(parseHtmlResults(anomalyResultsFixture).length, 1);

// Sponsored DuckDuckGo links are skipped.
const adFixture = `<html><body>
  <a class="result__a" href="//duckduckgo.com/y.js?ad_provider=bing&ad_domain=shop.example">Buy now</a>
  <a class="result__snippet">Sponsored</a>
</body></html>`;
assert.deepEqual(parseHtmlResults(adFixture), [], 'ads are filtered out');

// Duplicate URLs are collapsed.
const duplicateFixture = htmlFixture.replace(
  'https%3A%2F%2Fitsfoss.com%2Fandroid%2Don%2Ddevice%2Dai%2F',
  'https%3A%2F%2Fgithub.com%2Fdineshsoudagar%2Flocal%2Dllms%2Don%2Dandroid',
);
assert.equal(parseHtmlResults(duplicateFixture).length, 1, 'duplicate URLs are removed');

// ---------------------------------------------------------------------------
// 9. DuckDuckGo Instant Answer parser
// ---------------------------------------------------------------------------

const instantFixture = {
  Heading: 'Quantum computing',
  AbstractText: 'A quantum computer represents and processes information using quantum states.',
  AbstractURL: 'https://en.wikipedia.org/wiki/Quantum_computing',
  Results: [
    {
      FirstURL: 'https://example.com/quantum-supremacy',
      Text: 'Quantum supremacy - a milestone where a quantum device outperforms a classical one.',
    },
  ],
  RelatedTopics: [
    {
      FirstURL: 'https://example.com/qubit',
      Text: 'Qubit - the basic unit of quantum information.',
    },
    {
      Name: 'More',
      Topics: [
        {
          FirstURL: 'https://example.com/quantum-gate',
          Text: 'Quantum gate - an operation on qubits.',
        },
      ],
    },
    { Text: 'Topic without a URL is ignored.' },
  ],
};

const instantResults = parseInstantAnswer(instantFixture);
assert.equal(instantResults.length, 4);
assert.equal(instantResults[0].title, 'Quantum computing');
assert.equal(instantResults[0].url, 'https://en.wikipedia.org/wiki/Quantum_computing');
assert.equal(instantResults[0].source, 'duckduckgo-instant');
assert.ok(instantResults.every((r) => r.url.startsWith('https://')));
assert.equal(parseInstantAnswer({}, 6).length, 0);
assert.deepEqual(parseInstantAnswer(null), []);

// ---------------------------------------------------------------------------
// 10. Wikipedia search parser
// ---------------------------------------------------------------------------

const wikiFixture = {
  query: {
    search: [
      {
        title: 'Quantum computing',
        snippet: 'A <span class="searchmatch">quantum</span> computer exploits quantum mechanics.',
      },
      {
        title: 'Qubit',
        snippet: 'A <span class="searchmatch">qubit</span> is the basic unit of quantum information.',
      },
    ],
  },
};

const wikiResults = parseWikipediaSearch(wikiFixture, 'en');
assert.equal(wikiResults.length, 2);
assert.equal(wikiResults[0].title, 'Quantum computing');
assert.equal(wikiResults[0].url, 'https://en.wikipedia.org/wiki/Quantum_computing');
assert.ok(!wikiResults[0].snippet.includes('<span'), 'wiki highlight tags are stripped');
assert.ok(!wikiResults[0].snippet.includes('&nbsp;'));
assert.equal(wikiResults[0].source, 'wikipedia');
assert.equal(
  parseWikipediaSearch(wikiFixture, 'hi')[0].url,
  'https://hi.wikipedia.org/wiki/Quantum_computing',
);
assert.deepEqual(parseWikipediaSearch({ query: { search: [] } }), []);
assert.deepEqual(parseWikipediaSearch(null), []);

// ---------------------------------------------------------------------------
// 11. Provider fallback + cache (mocked network, no real requests)
// ---------------------------------------------------------------------------

const originalFetch = globalThis.fetch;

function htmlResponse(html: string): Response {
  return {
    ok: true,
    status: 200,
    text: async () => html,
  } as unknown as Response;
}

function jsonResponse(value: unknown): Response {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(value),
  } as unknown as Response;
}

const emptyWikiResponse = { query: { search: [] } };

try {
  // (a) HTML endpoint success → results come from DuckDuckGo and are cached.
  clearSearchCache();
  let calls = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls += 1;
    const url = String(input);
    if (url.includes('html.duckduckgo.com')) return htmlResponse(htmlFixture);
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  const liveResults = await searchWeb('local llm android');
  assert.equal(liveResults.length, 2);
  assert.equal(liveResults[0].source, 'duckduckgo');
  assert.equal(calls, 1, 'only the primary HTML endpoint was needed');

  const cachedResults = await searchWeb('local llm android');
  assert.deepEqual(cachedResults, liveResults);
  assert.equal(calls, 1, 'second identical search uses the in-memory cache');

  // (b) DDG HTML/Lite blocked → Wikipedia fallback supplies results.
  clearSearchCache();
  const blockedHtml = `<html><body><div class="anomaly-modal">bots use DuckDuckGo too</div></body></html>`;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('duckduckgo.com')) return htmlResponse(blockedHtml);
    if (url.includes('wikipedia.org')) return jsonResponse(wikiFixture);
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  const fallbackResults = await searchWeb('quantum computing');
  assert.equal(fallbackResults.length, 2);
  assert.equal(fallbackResults[0].source, 'wikipedia');

  // (c) Everything blocked → typed blocked error (not a generic failure).
  clearSearchCache();
  globalThis.fetch = (async () => htmlResponse(blockedHtml)) as typeof fetch;
  await assert.rejects(
    () => searchWeb('anything at all'),
    (err: unknown) => err instanceof WebSearchError && err.code === 'blocked',
  );

  // (d) No route to the network → typed offline error.
  clearSearchCache();
  globalThis.fetch = (async () => {
    throw new TypeError('Network request failed');
  }) as typeof fetch;
  await assert.rejects(
    () => searchWeb('weather tomorrow'),
    (err: unknown) => err instanceof WebSearchError && err.code === 'offline',
  );

  // (e) Valid responses but zero results → typed no-results error.
  clearSearchCache();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('wikipedia.org')) return jsonResponse(emptyWikiResponse);
    if (url.includes('duckduckgo.com')) {
      return url.includes('api.duckduckgo.com')
        ? jsonResponse({})
        : htmlResponse('<html><body>No results.</body></html>');
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  await assert.rejects(
    () => searchWeb('zzzzzzzzzzzzzzzz'),
    (err: unknown) => err instanceof WebSearchError && err.code === 'no-results',
  );

  // (f) HTTP 429 is classified as a block, not a generic failure.
  clearSearchCache();
  globalThis.fetch = (async () => ({
    ok: false,
    status: 429,
    text: async () => 'Too Many Requests',
  })) as unknown as typeof fetch;
  await assert.rejects(
    () => searchWeb('rate limited query'),
    (err: unknown) => err instanceof WebSearchError && err.code === 'blocked',
  );

  // (g) Blank queries never touch the network.
  clearSearchCache();
  await assert.rejects(
    () => searchWeb('   '),
    (err: unknown) => err instanceof WebSearchError && err.code === 'empty-query',
  );
} finally {
  globalThis.fetch = originalFetch;
}

console.log('ALL_WEB_SEARCH_TESTS_PASSED');
