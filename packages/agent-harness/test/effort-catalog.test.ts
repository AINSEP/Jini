import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEffortCatalog } from '../src/effort.ts';
import { getModelInfo, type ModelCatalog } from '../src/catalog.ts';

const catalog: ModelCatalog = { openai: { models: { 'model-a': { reasoning: true } } } };

// REGRESSION: effort checks downloaded the catalog again although model details had just read it.
test('effort checks and model details share one download, and a run continues without the catalog', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  let online = false;
  const download = t.mock.method(globalThis, 'fetch', async () => {
    if (!online) throw new Error('offline');
    return Response.json(catalog);
  });
  const turn = createEffortCatalog(undefined, 'openai');
  assert.deepEqual(await turn(), {});
  assert.deepEqual(await turn(), {});
  assert.equal(download.mock.callCount(), 1, 'a failed download is not repeated at once');
  online = true;
  t.mock.timers.tick(30_000);
  assert.deepEqual(await turn(), catalog);
  assert.equal((await getModelInfo('openai', 'model-a'))?.reasoning, true);
  assert.deepEqual(await createEffortCatalog(undefined, 'openai')(), catalog);
  assert.equal(download.mock.callCount(), 2);
});

test('a host loader is cached for an hour and keeps its last good answer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  let calls = 0;
  const turn = createEffortCatalog(async () => {
    if (++calls > 1) throw new Error('offline');
    return catalog;
  }, 'openai');
  await Promise.all([turn(), turn()]);
  assert.equal(calls, 1);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(await turn(), catalog);
  assert.equal(calls, 2);
});
