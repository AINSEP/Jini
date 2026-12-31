import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as harness from '../src/index.js';

const request = { provider: 'openai' as const, baseUrl: 'http://127.0.0.1:8888/v1', readKey: async () => 'test-secret' };
test('reads every page, preserving vendor facts, unknowns and zero prices', async () => {
  let loads = 0;
  const service = harness.createModelCatalog({
    loadCatalog: async () => {
      loads++;
      return { openai: { models: { other: { cost: { input: 0, output: 2 } } } } };
    },
    fetchFn: async url => Response.json(String(url).includes('cursor=second')
      ? { data: [{ id: 'other' }, { id: 'new' }] }
      : { data: [{ id: 'first', name: 'First', supported_reasoning_efforts: ['max'],
        pricing: { prompt: '0.000001', completion: '0.000002' } }], next_cursor: 'second' }),
  });
  const { models, fetchedAt } = await service.list(request);
  assert.ok(fetchedAt);
  assert.deepEqual(models.map(m => m.id), ['first', 'new', 'other']);
  assert.equal(models[0]?.label, 'First');
  assert.deepEqual(models[0]?.effortLevels, ['max']);
  assert.deepEqual(models[0]?.prices, { input: 1, output: 2 });
  assert.equal(models[1]?.effortLevels, null);
  assert.equal(models[1]?.prices, null);
  assert.deepEqual(models[2]?.prices, { input: 0, output: 2 });
  await service.list({ ...request, baseUrl: request.baseUrl + '/alternate' });
  assert.equal(loads, 1);
});
