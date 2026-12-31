import assert from 'node:assert/strict';
import { access, constants, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeOpenAI, type ModelRequest } from '../../../scripts/fixtures/fake-openai.js';
import { bundledOpenCode, createBundledOpenCode } from '../src/index.js';

test('bundled own-key chat exposes native tools and runs an app action over MCP', { timeout: 60000 }, async t => {
  await access(bundledOpenCode(), constants.X_OK);
  const cwd = await mkdtemp(join(tmpdir(), 'bundled-chat-'));
  const apiKey = 'fake-provider-token-for-test';
  const requests: ModelRequest[] = [];
  const events: unknown[] = [];
  let calls = 0;
  const server = await fakeOpenAI((_, request) => {
    const action = request.body.tools?.find(tool => tool.function.name.endsWith('lookup'));
    if (!action || calls) return { text: 'done' };
    return { calls: [{ name: action.function.name, arguments: {} }] };
  }, request => requests.push(request));
  const options = createBundledOpenCode({ tools: [{
    name: 'lookup', description: 'Look up a record', parameters: { type: 'object' },
    async execute() { calls++; return 'found'; },
  }] });
  const agent = options.createAgent({ provider: 'openai-compatible', model: 'fake-model', baseUrl: server.baseUrl, apiKey, cwd });
  t.after(async () => {
    await agent.dispose?.();
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  const result = await agent.run({ prompt: 'Look up a record', onEvent: event => events.push(event) });
  assert.equal(JSON.stringify(events).includes(apiKey), false);
  assert.equal(result.reason, 'done', JSON.stringify(events));
  const names = requests.flatMap(r => r.body.tools?.map(tool => tool.function.name) ?? []);
  for (const name of ['read', 'bash', 'grep', 'task']) assert.ok(names.includes(name), names.join(','));
  assert.equal(calls, 1);
  assert.ok(requests.every(r => r.headers.authorization === 'Bearer ' + apiKey && !JSON.stringify(r.body).includes(apiKey)));
});
