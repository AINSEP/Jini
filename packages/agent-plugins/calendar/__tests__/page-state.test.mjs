import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('declares an assistant read for the open calendar page', async () => {
  const manifest = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  const tool = manifest.tools.find(({ name }) => name === 'calendar_get_page_state');
  assert.equal(tool?.effect, 'read');
});

test('reads only the page attached to the authorized workspace', async () => {
  const { default: tool } = await import('../tools/get-page-state.mjs');
  const page = {
    view: 'week', date: '2026-03-03',
    range: { start: '2026-03-02T00:00:00Z', end: '2026-03-09T00:00:00Z' },
    selection: { hostId: 'task', sourceId: 'jobs' },
    hiddenSources: ['workspace'], hiddenKinds: [],
  };
  const signal = new AbortController().signal;
  const requests = [];
  const invoke = tool.withWorkspace({ store: {}, readPageState: async request => {
    requests.push(request);
    return page;
  } }).invoke;
  assert.deepEqual(await invoke({ input: {}, signal }), { page });
  assert.deepEqual(requests, [{ signal }]);
  assert.deepEqual(await invoke({ input: { workspaceId: 'other' } }), { error: 'INVALID_INPUT' });
  assert.equal(requests.length, 1);
  assert.deepEqual(await tool.withWorkspace({ store: {} }).invoke({ input: {} }), { error: 'CALENDAR_PAGE_UNAVAILABLE' });
  assert.deepEqual(await tool.withWorkspace({ store: {}, readPageState: async () => undefined }).invoke({ input: {} }),
    { error: 'CALENDAR_PAGE_UNAVAILABLE' });
});
