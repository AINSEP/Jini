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

test('reuses fresh data, serves stale data on failure and drops replaced or removed credentials', async () => {
  let calls = 0;
  let time = 1;
  let key: string | undefined = 'first-secret';
  const storage = new Map();
  const query = { ...request, readKey: async () => key };
  const service = harness.createModelCatalog({ storage, now: () => time, ttlMs: 5,
    loadCatalog: async () => ({}), fetchFn: async () => {
      calls++;
      if (calls === 2) throw new Error('first-secret');
      return Response.json({ data: [{ id: String(calls) }] });
    } });
  await service.list(query);
  assert.equal((await service.list(query)).old, false);
  assert.equal(calls, 1);
  time = 10;
  assert.equal((await service.list(query)).old, true);
  await new Promise(resolve => setImmediate(resolve));
  const stale = await service.list(query);
  assert.ok(stale.reason);
  assert.equal(stale.models[0]?.id, '1');
  assert.doesNotMatch(JSON.stringify([stale, ...storage]), /first-secret/u);
  key = 'second-secret';
  assert.notEqual((await service.list(query)).models[0]?.id, '1');
  key = undefined;
  assert.equal((await service.list(query)).models.length, 0);
  assert.equal(storage.size, 0);
});

test('removal wins over a response in flight', async () => {
  const storage = new Map();
  const pending = Promise.withResolvers<Response>();
  const service = harness.createModelCatalog({ storage, loadCatalog: async () => ({}), fetchFn: () => pending.promise });
  const result = service.list(request);
  await new Promise(resolve => setImmediate(resolve));
  service.invalidate(request);
  pending.resolve(Response.json({ data: [{ id: 'late' }] }));
  assert.equal((await result).models.length, 0);
  assert.equal(storage.size, 0);
});

test('lookup preserves a saved or typed id byte for byte', async () => {
  const service = harness.createModelCatalog({ loadCatalog: async () => ({}),
    fetchFn: async () => Response.json({ data: [{ id: 'listed' }] }) });
  assert.deepEqual(await service.lookup(request, 'listed'), { id: 'listed', listed: true });
  assert.deepEqual(await service.lookup(request, 'My/Older:Alias'), { id: 'My/Older:Alias', listed: false });
});

test('chat keeps unknowns and text output, excluding declared non-text outputs', async () => {
  const service = harness.createModelCatalog({
    loadCatalog: async () => ({ openai: { models: { a: { modalities: { output: ['audio'] } } } } }),
    fetchFn: async () => Response.json({ data: [
      { id: 'a' }, { id: 'b', type: 'embedding' }, { id: 'c', architecture: { output_modalities: ['image'] } },
      { id: 'd', modalities: { input: ['image'], output: ['text'] } }, { id: 'embedding-name-only' },
    ] }),
  });
  assert.deepEqual((await service.list(request)).models.map(m => m.kind), ['audio', 'embedding', 'image', 'text', 'embedding']);
  assert.deepEqual((await service.chat(request)).models.map(m => m.id), ['d']);
});

test('a credential read that finishes after removal cannot repopulate storage', async () => {
  const storage = new Map();
  const read = Promise.withResolvers<string>();
  const service = harness.createModelCatalog({ storage, loadCatalog: async () => ({}),
    fetchFn: async () => Response.json({ data: [{ id: 'old' }] }) });
  const result = service.list({ ...request, readKey: () => read.promise });
  service.invalidate(request);
  read.resolve('old-secret');
  assert.equal((await result).models.length, 0);
  assert.equal(storage.size, 0);
});

test('adapts a shared catalog for the CMS probe and execution list', async () => {
  const service = harness.createModelCatalog({ loadCatalog: async () => ({}),
    fetchFn: async () => Response.json({ data: [{ id: 'chat' }, { id: 'vectors', type: 'embedding' }] }) });
  const config = { protocol: 'openai' as const, baseUrl: request.baseUrl, apiKey: 'test-secret' };
  assert.equal((await service.probe(config)).ok, true);
  assert.deepEqual(await service.listModels(config), ['chat']);
});

test('chat leaves out models that do not chat when the listing declares no kind', async () => {
  const notChat = ['text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002', 'gemini-embedding-001',
    'gemini-embedding-2', 'whisper-1', 'tts-1', 'gpt-4o-transcribe', 'omni-moderation-latest'];
  const textOnly = { modalities: { input: ['text'], output: ['text'] } };
  const service = harness.createModelCatalog({
    // The embedding rows as models.dev publishes them, and one that lists only the "text" output.
    loadCatalog: async () => ({ openai: { models: {
      'text-embedding-3-small': { ...textOnly, type: 'embedding' },
      'text-embedding-3-large': { ...textOnly, type: 'embedding' },
      'text-embedding-ada-002': textOnly,
      'gpt-5.4-mini': textOnly,
    } } }),
    fetchFn: async () => Response.json({ data: [...notChat, 'gpt-5.4-mini', 'my-local-model']
      .map(id => ({ id, object: 'model' })) }),
  });
  const listed = (await service.list(request)).models;
  assert.equal(listed.length, notChat.length + 2);
  assert.deepEqual(listed.filter(m => m.id.includes('embedding')).map(m => m.kind), Array(5).fill('embedding'));
  assert.deepEqual((await service.chat(request)).models.map(m => m.id), ['gpt-5.4-mini', 'my-local-model']);
  const config = { protocol: 'openai' as const, baseUrl: request.baseUrl, apiKey: 'test-secret' };
  assert.deepEqual(await service.listModels(config), ['gpt-5.4-mini', 'my-local-model']);
});

test('a declared kind, generation method or catalog type decides before the id', async () => {
  const service = harness.createModelCatalog({
    loadCatalog: async () => ({ google: { models: {
      'gemini-3.1-flash-live-preview': { type: 'realtime', modalities: { output: ['text', 'audio'] } },
    } } }),
    fetchFn: async () => Response.json({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/veo-3', supportedGenerationMethods: ['predictLongRunning'] },
      { name: 'models/gemini-3.1-flash-live-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/declared-speech-to-text', type: 'chat', supportedGenerationMethods: ['generateContent'] },
    ] }),
  });
  const google = { ...request, provider: 'google' as const };
  assert.equal((await service.list(google)).models.length, 4);
  assert.deepEqual((await service.chat(google)).models.map(m => m.id), ['declared-speech-to-text', 'gemini-2.5-flash']);
});

test('lists the newest models first, with their release dates', async () => {
  const service = harness.createModelCatalog({
    loadCatalog: async () => ({ anthropic: { models: {
      'claude-haiku-4-5': { release_date: '2025-10-15' }, 'claude-opus-4-6': { release_date: '2026-02-04' },
    } } }),
    fetchFn: async () => Response.json({ data: [
      { type: 'model', id: 'claude-haiku-4-5', created_at: '2026-03-01T00:00:00Z' },
      { type: 'model', id: 'claude-next', created_at: '2026-06-01T00:00:00Z' },
      { type: 'model', id: 'claude-opus-4-6' }, { type: 'model', id: 'claude-undated' },
    ] }),
  });
  const { models } = await service.list({ ...request, provider: 'anthropic' });
  assert.deepEqual(models.map(m => [m.id, m.releasedAt]), [
    ['claude-next', Date.parse('2026-06-01')], ['claude-opus-4-6', Date.parse('2026-02-04')],
    ['claude-haiku-4-5', Date.parse('2025-10-15')], ['claude-undated', null],
  ]);
});

test('reads a creation time given in seconds', async () => {
  const service = harness.createModelCatalog({ loadCatalog: async () => ({}),
    fetchFn: async () => Response.json({ data: [{ id: 'older', created: 1_700_000_000 }, { id: 'newer', created: 1_800_000_000 }] }) });
  assert.deepEqual((await service.list(request)).models.map(m => [m.id, m.releasedAt]),
    [['newer', 1_800_000_000_000], ['older', 1_700_000_000_000]]);
});

test('reloads the shared catalog after an hour', async () => {
  let loads = 0;
  let time = 1;
  const service = harness.createModelCatalog({ now: () => time, ttlMs: 0,
    loadCatalog: async () => ({ openai: { models: { priced: { cost: { input: ++loads, output: 1 } } } } }),
    fetchFn: async () => Response.json({ data: [{ id: 'priced' }] }) });
  const read = async (url: string) => (await service.list({ ...request, baseUrl: url })).models[0]?.prices?.input;
  assert.equal(await read(request.baseUrl), 1);
  time = 3_600_000;
  assert.equal(await read(`${request.baseUrl}/second`), 1);
  time = 3_600_001;
  assert.equal(await read(`${request.baseUrl}/third`), 2);
});
