import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEffort } from '../src/effort.js';
import { cachedCatalog, getModelInfo, type ModelCatalog } from '../src/catalog.js';

const hour = 3_600_000;
const named = (name: string): ModelCatalog => ({ openai: { name } });

test('keeps one download for an hour', async () => {
  let loads = 0;
  let time = 0;
  const read = cachedCatalog({ now: () => time, load: async () => named(String(++loads)) });
  assert.deepEqual(await Promise.all([read(), read()]), [named('1'), named('1')]);
  time = hour - 1;
  assert.deepEqual(await read(), named('1'));
  time = hour;
  assert.deepEqual(await read(), named('2'));
});

test('keeps the last good catalog when a refresh fails, and tries again five minutes later', async () => {
  let loads = 0;
  let time = 0;
  const read = cachedCatalog({ now: () => time, load: async () => {
    if (++loads === 2) throw new Error('unreachable');
    return named(String(loads));
  } });
  await read();
  time = hour;
  assert.deepEqual(await read(), named('1'));
  time = hour + 299_999;
  assert.deepEqual(await read(), named('1'));
  assert.equal(loads, 2);
  time = hour + 300_000;
  assert.deepEqual(await read(), named('3'));
});

test('a first download that fails is reported and tried again on the next read', async () => {
  let loads = 0;
  const read = cachedCatalog({ load: async () => {
    if (++loads === 1) throw new Error('unreachable');
    return named('recovered');
  } });
  await assert.rejects(read(), /unreachable/u);
  assert.deepEqual(await read(), named('recovered'));
});

// Rows as models.dev publishes them.
const catalog: ModelCatalog = {
  anthropic: { models: {
    'claude-haiku-4-5': { reasoning: true, reasoning_options: [{ type: 'toggle' }, { type: 'budget_tokens' }] },
    'claude-opus-4-6': { reasoning: true, reasoning_options: [{ type: 'toggle' },
      { type: 'effort', values: ['low', 'medium', 'high', 'max'] }, { type: 'budget_tokens' }] },
  } },
  google: { models: {
    'gemini-2.5-flash': { reasoning: true, reasoning_options: [{ type: 'toggle' }, { type: 'budget_tokens' }] },
  } },
};

test('reports no effort levels for a budget-only model, except where the levels stand for budgets', async () => {
  const loadCatalog = async () => catalog;
  const levels = async (provider: 'anthropic' | 'google', model: string) =>
    (await getModelInfo(provider, model, { loadCatalog }))?.effortLevels;
  assert.deepEqual(await levels('anthropic', 'claude-haiku-4-5'), []);
  assert.deepEqual(await levels('anthropic', 'claude-opus-4-6'), ['low', 'medium', 'high', 'max']);
  assert.deepEqual(await levels('google', 'gemini-2.5-flash'), ['low', 'medium', 'high']);
});

test('the discovered list reports the same effort levels as a single lookup', async () => {
  const { createModelCatalog } = await import('../src/index.js');
  const listed = async (provider: 'anthropic' | 'google', body: unknown) => (await createModelCatalog({
    loadCatalog: async () => catalog, fetchFn: async () => Response.json(body),
  }).list({ provider, baseUrl: 'http://127.0.0.1:8888', readKey: () => 'test-secret' })).models[0]?.effortLevels;
  assert.deepEqual(await listed('anthropic', { data: [{ type: 'model', id: 'claude-haiku-4-5' }] }), []);
  assert.deepEqual(await listed('google', { models: [{ name: 'models/gemini-2.5-flash',
    supportedGenerationMethods: ['generateContent'] }] }), ['low', 'medium', 'high']);
});

test('effort validation distinguishes budget-only, named and unknown support', async () => {
  const check = (model: string, loadCatalog = async () => catalog) => checkEffort({
    provider: 'anthropic', model, apiKey: 'test-key', reasoningEffort: 'max', loadCatalog,
  }, new AbortController().signal);
  await assert.rejects(check('claude-haiku-4-5'), /does not support reasoning effort/u);
  await check('claude-opus-4-6');
  await check('unknown', async () => ({ anthropic: { models: { unknown: { reasoning: true } } } }));
});
