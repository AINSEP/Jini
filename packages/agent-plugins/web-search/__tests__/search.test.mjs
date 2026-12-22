import assert from 'node:assert/strict';
import { test } from 'node:test';
import tool from '../search.mjs';

function fixture(response) {
  const calls = [];
  return {
    calls,
    capabilities: {
      connections: { async getAccessToken(input) {
        assert.deepEqual(input, { connectionRef: 'search-account' });
        return 'fixture-key';
      } },
      http: { async fetch({ url }, { headers }) {
        calls.push({ url: new URL(url), headers });
        return response;
      } },
    },
  };
}

test('extracts canonical HTML results, removes duplicates and tracking, and marks expiry', async () => {
  const target = 'https://www.indeed.com/jobs?id=9';
  const response = new Response(`
    <a class="result__a" href="/l/?uddg=${encodeURIComponent(target + '&utm_source=feed#top')}">A &amp; B</a>
    <a class="result__snippet">Applications have closed.</a>
    <a class="result__a" href="${target}">Duplicate</a>
    <a class="result__a" href="https://careers.indeed.com/abc">Denied</a>
    <a class="result__a" href="https://badindeed.com/abc">Different domain</a>
  `);
  const { capabilities, calls } = fixture(response);
  const { results } = await tool.invoke({
    input: { query: ' position ', allowDomains: ['indeed.com'], denyDomains: ['careers.indeed.com'] }, capabilities,
  });
  assert.equal(calls[0].url.href, 'https://html.duckduckgo.com/html/?q=position');
  assert.equal(results.length, 1);
  const [result] = results;
  assert.equal(new Date(result.observedAt).toISOString(), result.observedAt);
  assert.deepEqual(result, {
    title: 'A & B', url: target, canonicalUrl: target, snippet: 'Applications have closed.',
    expiryStatus: 'expired-in-snippet', sourceKind: 'aggregator', retrievedAt: result.observedAt, observedAt: result.observedAt,
  });
});

test('uses a scoped token for the API provider and no credential in the URL', async () => {
  const { capabilities, calls } = fixture(Response.json({
    type: 'search', web: { results: [{ title: '<strong>Docs</strong>', url: 'https://project.org/start', description: 'Start here' }] },
  }));
  const { results } = await tool.invoke({ input: { query: 'docs', provider: 'brave', limit: 1, connectionRef: 'search-account' }, capabilities });
  assert.equal(calls[0].url.origin, 'https://api.search.brave.com');
  assert.equal(calls[0].url.searchParams.get('count'), '1');
  assert.equal(calls[0].url.search.includes('fixture-key'), false);
  assert.equal(calls[0].headers['X-Subscription-Token'], 'fixture-key');
  assert.deepEqual(results.map(({ title, url }) => ({ title, url })), [{ title: 'Docs', url: 'https://project.org/start' }]);
});

test('distinguishes empty results and upstream challenge pages', async () => {
  const empty = fixture(new Response('<div class="no-results"></div>'));
  assert.deepEqual(await tool.invoke({ input: { query: 'none' }, capabilities: empty.capabilities }), { results: [] });
  const challenge = fixture(new Response('<div>Challenge</div>'));
  await assert.rejects(tool.invoke({ input: { query: 'none' }, capabilities: challenge.capabilities }), /unrecognized results/);
});

test('rejects private and wildcard domain filters before making a network call', async () => {
  const { capabilities, calls } = fixture(new Response(''));
  for (const value of ['router.local', '*.project.org']) {
    await assert.rejects(tool.invoke({ input: { query: 'test', allowDomains: [value] }, capabilities }), /public domain names/);
  }
  assert.deepEqual(calls, []);
});

const humanCheck = { name: 'SearchHumanCheckError', code: 'SEARCH_HUMAN_CHECK', message: /asked for a human check/ };

test('reports a human check by its 202 status or by the markers in the page', async () => {
  const pages = [
    new Response('<html><body>Select all squares containing a duck</body></html>', { status: 202 }),
    new Response('<form id="challenge-form" action="//duckduckgo.com/anomaly.js?sv=html" method="POST"></form>'),
    new Response('<div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>'),
  ];
  for (const response of pages) {
    const { capabilities } = fixture(response);
    await assert.rejects(tool.invoke({ input: { query: 'ducks' }, capabilities }), humanCheck);
  }
});

test('keeps results that only mention captchas or the challenge markup', async () => {
  const { capabilities } = fixture(new Response(`
    <a class="result__a" href="https://project.org/captcha">How a challenge-form and anomaly-modal work</a>
    <a class="result__snippet">Select all squares containing a duck: a captcha explained.</a>
  `));
  const { results } = await tool.invoke({ input: { query: 'captcha' }, capabilities });
  assert.equal(results.length, 1);
});
