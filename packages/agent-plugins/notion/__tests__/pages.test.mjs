import assert from 'node:assert/strict';
import { test } from 'node:test';
import search from '../search.mjs';
import create from '../create-page.mjs';
import contribution from '../jini-agent-tools.json' with { type: 'json' };

const parentPageId = '10000000-0000-0000-0000-000000000001';
const signal = new AbortController().signal;
const page = { id: 'new-page', url: 'https://example.test/new-page' };

function fixture(response) {
  const calls = [];
  return {
    calls,
    capabilities: {
      connections: { async getAccessToken(input) {
        assert.deepEqual(input, { connectionRef: 'workspace-connection' });
        return 'fixture-token';
      } },
      http: { async fetch({ url }, { method, headers, body, signal: requestSignal }) {
        assert.equal(requestSignal, signal);
        assert.equal(headers.Authorization, 'Bearer fixture-token');
        assert.equal(headers['Notion-Version'], '2025-09-03');
        calls.push({ url, method, payload: JSON.parse(body) });
        return response;
      } },
    },
  };
}

test('search returns page summaries and a continuation cursor using the connection token', async () => {
  const { capabilities, calls } = fixture(Response.json({
    results: [{ ...page, properties: { Name: { type: 'title', title: [{ plain_text: 'Sprint' }] } } }],
    next_cursor: 'second',
  }));
  const result = await search.invoke({ input: { connectionRef: 'workspace-connection', query: 'Sprint', cursor: 'first' }, capabilities, signal });
  assert.deepEqual(result, { pages: [{ ...page, title: 'Sprint' }], nextCursor: 'second' });
  assert.deepEqual(calls, [{
    url: 'https://api.notion.com/v1/search', method: 'POST',
    payload: { query: 'Sprint', start_cursor: 'first', page_size: 20, filter: { property: 'object', value: 'page' } },
  }]);
});

test('the host can force confirmation and disclose the parent before creating a child page', async () => {
  const { capabilities, calls } = fixture(Response.json({ ...page, omitted: true }));
  const input = { connectionRef: 'workspace-connection', parentPageId, title: 'Sprint', text: 'Notes' };
  assert.equal(contribution.tools.find(tool => tool.name === 'create_page').effect, 'destructive');
  assert.deepEqual(create.describeAffectedResources({ input }), [`Create “Sprint” under page ${parentPageId}`]);
  assert.deepEqual(calls, []);
  assert.deepEqual(await create.invoke({ input, capabilities, signal }), page);
  assert.deepEqual(calls, [{
    url: 'https://api.notion.com/v1/pages', method: 'POST',
    payload: {
      parent: { type: 'page_id', page_id: parentPageId },
      properties: { title: { type: 'title', title: [{ type: 'text', text: { content: 'Sprint' } }] } },
      children: [{ type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'Notes' } }] } }],
    },
  }]);
});

test('a failed provider response does not expose the response body', async () => {
  const { capabilities } = fixture(new Response('fixture-token', { status: 401 }));
  await assert.rejects(search.invoke({
    input: { connectionRef: 'workspace-connection', query: 'Sprint' }, capabilities, signal,
  }), { message: 'The workspace service returned HTTP 401.' });
});
