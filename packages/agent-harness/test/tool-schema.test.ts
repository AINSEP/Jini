import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHttpClient, createNodeGuardedHttpPorts } from '@jini-ai/platform/http/guarded';
import { relayProvider, startRelay } from '../src/adapters/opencode/relay.js';
import { createAgentHarness } from '../src/pi.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-agent-harness-schema-key-in-memory';
const tool = {
  name: 'lookup', description: 'Look up a record',
  parameters: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } }, anyOf: [{ required: ['id'] }, { required: ['name'] }] },
  execute: async () => 'found',
};
const safeParameters = { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } };
const described = 'Look up a record\nGive one of: id, name.';

test('the OpenCode relay publishes host tools with a plain object root', async t => {
  const options = { provider: 'openai-compatible' as const, model: 'fake-model', apiKey, baseUrl: 'https://provider.example/v1', tools: [tool] };
  const relay = await startRelay(options, process.cwd(), relayProvider(options));
  t.after(relay.close);
  const url = relay.config.hostToolsUrl!;
  const client = createHttpClient({
    ...createNodeGuardedHttpPorts({}), userAgent: 'agent-harness-test',
    policy: {
      allowedSchemes: ['http'], denyPrivateAddresses: true, devHostAllowlist: [], loopbackOriginAllowlist: [new URL(url).origin],
      maxRedirects: 0, connectTimeoutMs: 1_000, maxResponseBytes: 4_096, maxDecompressedBytes: 4_096,
    },
  });
  const listed = await client.send({ request: {
    url, method: 'POST', timeoutMs: 1_000, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  } });
  assert.deepEqual(JSON.parse(listed.bodyText).result.tools, [{ name: 'lookup', description: described, inputSchema: safeParameters }]);
});

test('Pi sends host tools to the model with a plain object root', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-schema-'));
  const requests: ModelRequest[] = [];
  const server = await fakeOpenAI(() => ({ text: ['done'] }), request => requests.push(request));
  t.after(async () => {
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  await createAgentHarness({
    cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false, tools: [tool],
  }).run({ prompt: 'List tools' });
  const sent = (requests[0]!.body.tools as { function: { name: string; description: string; parameters: unknown } }[])
    .find(entry => entry.function.name === 'lookup')!.function;
  assert.deepEqual(sent.parameters, safeParameters);
  assert.equal(sent.description, described);
});
