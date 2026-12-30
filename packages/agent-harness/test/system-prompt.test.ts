import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-system-prompt-tests';

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} sends the host's system prompt to the model, without the API key`, { timeout: 90_000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-system-prompt-test-'));
    const requests: ModelRequest[] = [];
    const server = await fakeOpenAI(() => ({ text: 'done' }), request => requests.push(request));
    t.after(async () => { await server.close(); await rm(cwd, { recursive: true, force: true }); });
    const agent = create({ cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false });
    t.after(() => agent.dispose?.());
    assert.equal((await agent.run({ prompt: 'Hello', systemPrompt: `Answer as the host asks. Key: ${apiKey}` })).reason, 'done');
    const system = JSON.stringify(requests.flatMap(request => request.body.messages.filter(message => message.role !== 'user')));
    assert.match(system, /Answer as the host asks/u);
    assert.doesNotMatch(JSON.stringify(requests.map(request => request.body)), new RegExp(apiKey, 'u'));
  });
}
