import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startFakeModelServer } from '@jini-ai/agent-runtime/eval/fake-model';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import { createEffortCatalog } from '../src/effort.js';
import { fetchModelCatalog, getModelInfo, listModels, type ModelCatalog } from '../src/index.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-model-tests';

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} refuses unsupported reasoning before contacting the model`, async t => {
    const requests: ModelRequest[] = [];
    const server = await fakeOpenAI(() => ({ text: 'unexpected' }), request => requests.push(request));
    t.after(() => server.close());
    const loadCatalog = async () => ({ openai: { models: {
      plain: { reasoning: false },
      thinker: { reasoning: true, reasoning_options: [{ type: 'effort', values: ['low'] }] },
    } } });
    for (const model of ['plain', 'thinker']) {
      const options = { provider: 'openai' as const, baseUrl: server.baseUrl, model, apiKey, loadCatalog,
        reasoningEffort: 'high', loadUserConfig: false };
      const agent = create(options);
      const errors: unknown[] = [];
      try {
        const result = await agent.run({ prompt: 'Think', onEvent: ({ payload }) => {
          if (payload.type === 'error') errors.push(payload.message);
        } });
        assert.equal(result.reason, 'error');
        assert.match(String(errors[0]), /does not support reasoning effort/u);
        assert.ok(String(errors[0]).includes(model));
      } finally { await agent.dispose?.(); }
    }
    assert.equal(requests.length, 0);
  });

  test(`${engine} sends the chosen reasoning effort to the provider`, { timeout: 90_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-effort-test-'));
    const requests: ModelRequest[] = [];
    const server = await fakeOpenAI(() => ({ text: 'thought about it' }), request => requests.push(request));
    const anthropic = await startFakeModelServer({ protocol: 'anthropic' }, { turns: [{ text: 'first' }, { text: 'second' }] });
    t.after(async () => { await server.close(); await anthropic.close(); await rm(cwd, { recursive: true, force: true }); });
    for (const options of [
      { provider: 'openai-compatible' as const, baseUrl: server.baseUrl, model: 'fake-model' },
      { provider: 'anthropic' as const, baseUrl: anthropic.baseUrl, model: 'claude-fake' },
    ]) {
      const agent = create({ cwd, ...options, apiKey, reasoningEffort: 'high', loadUserConfig: false, loadCatalog: async () => ({}) });
      try { assert.equal((await agent.run({ prompt: 'Think' })).reason, 'done'); }
      finally { await agent.dispose?.(); }
    }
    const efforts = requests.filter(request => request.body.tools?.length)
      .map(request => (request.body as { reasoning_effort?: string }).reasoning_effort);
    assert.deepEqual(efforts, ['high']);
    assert.match(JSON.stringify(anthropic.generationRequests().map(request => request.body)), /"thinking":\{/u);
  });
}

test('lists models and describes one before any agent exists', async t => {
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const listed = await listModels('openai-compatible', apiKey, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
  assert.deepEqual(listed.models?.map(model => model.id), ['local-model']);

  const catalog: ModelCatalog = { anthropic: { models: {
    thinker: { reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'max'] }],
      modalities: { input: ['text', 'image'] }, cost: { input: 3, output: 15, cache_read: 0.3 } },
    plain: { reasoning: false, modalities: { input: ['text'] } },
  } } };
  const loadCatalog = async () => catalog;
  assert.deepEqual(await getModelInfo('anthropic', 'thinker', { loadCatalog }),
    { reasoning: true, effortLevels: ['low', 'max'], imageInput: true, cost: { input: 3, output: 15, cacheRead: 0.3 } });
  assert.deepEqual(await getModelInfo('anthropic', 'plain', { loadCatalog }), { reasoning: false, effortLevels: [], imageInput: false });
  assert.equal(await getModelInfo('anthropic', 'unlisted', { loadCatalog }), undefined);
});

test('Pi shares the effort catalog across turns and retries after an offline interval', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-catalog-'));
  const server = await fakeOpenAI(() => ({ text: 'done' }), () => {});
  t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  let requests = 0;
  const send: typeof fetch = async () => {
    requests++;
    if (requests === 1 || requests === 3) throw new Error('offline');
    return Response.json({ openai: { models: { 'fake-model': { reasoning: requests !== 2 } } } });
  };
  const agent = createPi({ cwd, provider: 'openai-compatible', baseUrl: server.baseUrl,
    model: 'fake-model', apiKey, reasoningEffort: 'high', loadUserConfig: false,
    loadCatalog: () => fetchModelCatalog({ fetch: send }) });
  t.after(() => agent.dispose?.());
  const turn = async () => (await agent.run({ prompt: 'Think' })).reason;
  assert.equal(await turn(), 'done');
  assert.equal(await turn(), 'done');
  assert.equal(requests, 1);
  time += 60_000;
  assert.equal(await turn(), 'error');
  time += 59 * 60_000;
  assert.equal(await turn(), 'error');
  assert.equal(requests, 2);
  time += 60_000;
  assert.equal(await turn(), 'error');
  assert.equal(await turn(), 'error');
  assert.equal(requests, 3);
  time += 60_000;
  assert.equal(await turn(), 'done');
  assert.equal(requests, 4);
});

test('concurrent effort checks share a download within one harness', async () => {
  let requests = 0;
  const load = createEffortCatalog(async () => { requests++; return {}; });
  const [first, second] = await Promise.all([load(), load()]);
  assert.equal(first, second);
  assert.equal(requests, 1);
});

test('Pi lets a compatible endpoint assign effort to an existing OpenAI model id', async t => {
  const requests: ModelRequest[] = [];
  const server = await fakeOpenAI(() => ({ text: 'done' }), request => requests.push(request));
  t.after(() => server.close());
  const agent = createPi({ provider: 'openai-compatible', baseUrl: server.baseUrl, model: 'gpt-4o',
    apiKey, reasoningEffort: 'high', loadUserConfig: false, loadCatalog: async () => ({}) });
  t.after(() => agent.dispose?.());
  assert.equal((await agent.run({ prompt: 'Think' })).reason, 'done');
  assert.equal(requests.length, 1);
  assert.equal(Reflect.get(requests[0]!.body, 'reasoning_effort'), 'high');
});
