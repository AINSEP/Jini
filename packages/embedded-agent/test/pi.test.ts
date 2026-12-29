import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createReadToolDefinition } from '@earendil-works/pi-coding-agent';
import { startFakeModelServer } from '@jini-ai/agent-runtime/eval/fake-model';
import { createEmbeddedAgent, type EmbeddedAgentEvent } from '../src/index.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-embedded-provider-tests';
const fileToDelete = 'disposable.txt';

async function fixture(t: TestContext, answer: Parameters<typeof fakeOpenAI>[0]) {
  const cwd = await mkdtemp(join(tmpdir(), 'embedded-agent-test-'));
  await writeFile(join(cwd, fileToDelete), 'disposable');
  const requests: ModelRequest[] = [];
  const server = await fakeOpenAI(answer, request => requests.push(request));
  t.after(async () => {
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  return { cwd, requests, options: { cwd, provider: 'openai-compatible' as const, model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false } };
}

test('runs shell and tracks usage, asks only about deletion and keeps the injected key out of shell output and events', async t => {
  const fixtureResult = await fixture(t, step => step === 0 ? {
    commands: ['printf "%s\n" "${EMBEDDED_TEST_SECRET:-no-key-in-shell}" > env.txt && cat env.txt', `rm ${fileToDelete}`],
  } : { text: ['completed: ', apiKey.slice(0, 16), apiKey.slice(16)] });
  const { cwd, options, requests } = fixtureResult;
  const events: EmbeddedAgentEvent[] = [];
  const original = process.env.EMBEDDED_TEST_SECRET;
  process.env.EMBEDDED_TEST_SECRET = apiKey;
  t.after(() => {
    if (original === undefined) delete process.env.EMBEDDED_TEST_SECRET;
    else process.env.EMBEDDED_TEST_SECRET = original;
  });
  const proposals: string[] = [];
  const result = await createEmbeddedAgent({
    ...options,
    deleteApproval: {
      async requestApproval(proposal, context) {
        assert.equal(context.turnId, 'run-test');
        assert.equal(proposal.mode, 'targets');
        proposals.push(...proposal.targets.map(target => target.realPath));
        await access(join(cwd, fileToDelete));
        return { approved: true };
      },
    },
  }).run({ prompt: 'Inspect and clean up the workspace', runId: 'run-test', onEvent: event => events.push(event) });

  assert.equal(result.reason, 'done', JSON.stringify(events.filter(event => event.payload.type === 'error')));
  assert.equal(requests.length, 2);
  for (const { headers, body, path } of requests) {
    assert.equal(headers.authorization, `Bearer ${apiKey}`);
    assert.equal(path, '/v1/chat/completions');
    assert.equal(body.model, 'fake-model');
    assert.ok(!JSON.stringify(body).includes(apiKey));
  }
  assert.equal(proposals.length, 1);
  assert.ok(proposals[0]?.endsWith(fileToDelete));
  assert.ok(!(await readdir(cwd)).includes(fileToDelete));
  assert.equal(await readFile(join(cwd, 'env.txt'), 'utf8'), 'no-key-in-shell\n');
  assert.deepEqual(events.filter(event => event.payload.type === 'tool_use').map(event => event.payload.name), ['bash', 'bash']);
  assert.equal(events.filter(event => event.payload.type === 'tool_result').length, 2);
  assert.ok(events.some(event => event.payload.type === 'usage' &&
    (event.payload.usage as { total_tokens: number }).total_tokens === 10));
  assert.match(events.filter(event => event.payload.type === 'text_delta').map(event => event.payload.delta).join(''), /completed:/u);
  assert.ok(!JSON.stringify(events).includes(apiKey));
});

test('refuses an unattended delete, while other commands still run', async t => {
  const { cwd, options } = await fixture(t, step => step === 0 ? {
    commands: [`rm ${fileToDelete}`, 'echo ok > ordinary.txt'],
  } : { text: 'done' });
  const events: EmbeddedAgentEvent[] = [];
  const result = await createEmbeddedAgent(options).run({ prompt: 'Try these operations', onEvent: event => events.push(event) });
  assert.equal(result.reason, 'done', JSON.stringify(events.filter(event => event.payload.type === 'error')));
  assert.equal(await readFile(join(cwd, fileToDelete), 'utf8'), 'disposable');
  assert.equal(await readFile(join(cwd, 'ordinary.txt'), 'utf8'), 'ok\n');
  assert.ok(events.some(event => event.payload.type === 'tool_result' && event.payload.isError === true &&
    String(event.payload.content).includes('Nobody is watching')));
});

test('redacts credentials echoed by a failing provider from events and SDK diagnostic output', async t => {
  const { options, requests } = await fixture(t, () => ({ error: `An upstream failure echoed ${apiKey}` }));
  const events: EmbeddedAgentEvent[] = [];
  const logs: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk: Uint8Array | string) => { logs.push(String(chunk)); return true; };
    t.after(() => { stream.write = write; });
  }
  const result = await createEmbeddedAgent(options).run({ prompt: 'Diagnose this turn', onEvent: event => events.push(event) });
  assert.equal(result.reason, 'error');
  assert.equal(requests[0]?.headers.authorization, `Bearer ${apiKey}`);
  assert.ok(events.some(event => event.payload.type === 'error'));
  assert.ok(!JSON.stringify(events).includes(apiKey));
  assert.ok(!logs.join('').includes(apiKey));
});

test('uses the native Anthropic and Google protocols against local providers', async t => {
  for (const [provider, header] of [['anthropic', 'x-api-key'], ['google', 'x-goog-api-key']] as const) {
    await t.test(provider, async subtest => {
      const server = await startFakeModelServer({ protocol: provider }, { turns: [{ text: `hello from ${provider}` }] });
      subtest.after(() => server.close());
      const events: EmbeddedAgentEvent[] = [];
      const baseUrl = provider === 'google' ? `${server.baseUrl}/v1beta` : server.baseUrl;
      const result = await createEmbeddedAgent({
        provider, apiKey, baseUrl, model: 'fake-model', loadUserConfig: false,
      }).run({ prompt: 'Say hello', onEvent: event => events.push(event) });
      assert.equal(result.reason, 'done', JSON.stringify(events.filter(event => event.payload.type === 'error')));
      assert.equal(server.generationRequests().length, 1);
      assert.equal(server.generationRequests()[0]?.headers[header], apiKey);
      assert.ok(events.some(event => event.payload.type === 'text_delta' && event.payload.delta === `hello from ${provider}`));
      assert.ok(!JSON.stringify(events).includes(apiKey));
    });
  }
});

test('runs OpenRouter on its Chat Completions API with an explicit model and endpoint', async t => {
  const { options, requests } = await fixture(t, () => ({ text: 'routed reply' }));
  const result = await createEmbeddedAgent({ ...options, provider: 'openrouter', model: 'vendor/fake-model' }).run({ prompt: 'Say hello' });
  assert.equal(result.reason, 'done');
  assert.equal(requests[0]?.path, '/v1/chat/completions');
  assert.equal(requests[0]?.body.model, 'vendor/fake-model');
  assert.equal(requests[0]?.headers.authorization, `Bearer ${apiKey}`);
});

test('loads user Pi extensions and MCP by default, and keeps host tools and MCP when discovery is disabled', async t => {
  const { cwd, options, requests } = await fixture(t, step => step === 0 ? {
    calls: [
      { name: 'host_read', arguments: { path: fileToDelete } },
      { name: 'mcp__host__echo_marker', arguments: { marker: 'round trip' } },
    ],
  } : { text: 'finished' });
  const agentDir = join(cwd, 'agent-config');
  await mkdir(join(agentDir, 'extensions'), { recursive: true });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  await writeFile(join(agentDir, 'extensions', 'test.ts'), `
export default function (pi) {
  pi.registerTool({
    name: 'user_fixture', label: 'User fixture', description: 'A fixture extension tool',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'user extension' }] }),
  })
}
`);
  const executable = fileURLToPath(import.meta.resolve('@jini-ai/agent-runtime/eval/fake-mcp-cli'));
  const server = { command: process.execPath, args: [executable], exposure: 'direct' as const };
  await writeFile(join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { user: server } }));
  const originalFiles = await readdir(agentDir);
  const events: EmbeddedAgentEvent[] = [];
  const { loadUserConfig: _disabled, ...defaultOptions } = options;
  const hostOptions = {
    ...defaultOptions,
    tools: [{ ...createReadToolDefinition(cwd), name: 'host_read' }],
    mcpServers: { host: server },
  };
  assert.equal((await createEmbeddedAgent(hostOptions).run({ prompt: 'Use the host tools', onEvent: event => events.push(event) })).reason, 'done');
  assert.equal((await createEmbeddedAgent({ ...hostOptions, loadUserConfig: false }).run({ prompt: 'List tools' })).reason, 'done');

  const tools = (step: number) => requests[step]?.body.tools.map(tool => tool.function.name) ?? [];
  assert.ok(tools(0).includes('user_fixture'));
  assert.ok(tools(0).includes('mcp__user__echo_marker'));
  assert.ok(tools(0).includes('mcp__host__echo_marker'));
  assert.ok(tools(2).includes('mcp__host__echo_marker'));
  assert.ok(tools(2).includes('host_read'));
  assert.ok(!tools(2).includes('user_fixture'));
  assert.ok(!tools(2).includes('mcp__user__echo_marker'));
  assert.ok(events.some(event => event.payload.type === 'tool_result' && String(event.payload.content).includes('round trip')));
  assert.ok(events.some(event => event.payload.type === 'tool_result' && String(event.payload.content).includes('disposable')));
  assert.deepEqual(await readdir(agentDir), originalFiles);
});

test('reports the OpenCode SDK limitation without loading an OpenCode binary', () => {
  assert.throws(() => createEmbeddedAgent({ engine: 'opencode', provider: 'openai', model: 'fake-model', apiKey }), /OpenCode is unavailable/u);
});
