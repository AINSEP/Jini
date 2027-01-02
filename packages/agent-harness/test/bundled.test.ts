import assert from 'node:assert/strict';
import { access, constants, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';
import { bundledOpenCode, createBundledOpenCode } from '../src/opencode.js';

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

test('a bundled host passes its environment and its own executable to the engine', { timeout: 15_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'bundled-env-'));
  // OpenCode's first argument is "serve", which Node runs as this script.
  await writeFile(join(cwd, 'serve'), `
    require('node:fs').writeFileSync('env.json', JSON.stringify({ seen: process.env.HOST_SETTING, path: process.execPath }));
    process.exit(1);
  `);
  const { createAgent } = createBundledOpenCode({ env: { HOST_SETTING: 'explicit' }, openCodeBinaryPath: process.execPath });
  const agent = createAgent({ provider: 'openai-compatible', model: 'fake-model', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'fake-key-for-env-test', cwd });
  t.after(async () => {
    await agent.dispose?.();
    await rm(cwd, { recursive: true, force: true });
  });
  assert.deepEqual(await agent.run({ prompt: 'Hello' }), { reason: 'error' });
  assert.deepEqual(JSON.parse(await readFile(join(cwd, 'env.json'), 'utf8')), { seen: 'explicit', path: process.execPath });
});
