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
import { getModelInfo, listModels, type ModelCatalog } from '../src/index.js';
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
