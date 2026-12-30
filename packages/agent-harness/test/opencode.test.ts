import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createHttpClient, createNodeGuardedHttpPorts } from '@jini-ai/platform/http/guarded';
import { relayProvider, startRelay } from '../src/adapters/opencode/relay.js';
import { createAgentHarness, type AgentHarnessEvent } from '../src/opencode.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-agent-harness-opencode-key-in-memory';

test('host tool errors leave dependency details out of relay replies', async t => {
  const options = {
    provider: 'openai-compatible' as const, model: 'fake-model', apiKey, baseUrl: 'https://provider.example/v1',
    tools: [{
      name: 'lookup', description: 'Look up a document', parameters: { type: 'object' },
      async execute() { throw new Error('The signed download URL is https://provider.example/file?signature=fixture'); },
    }],
  };
  const relay = await startRelay(options, process.cwd(), relayProvider(options));
  t.after(relay.close);
  const { hostToolsUrl } = relay.config;
  assert.ok(hostToolsUrl);
  const client = createHttpClient({
    ...createNodeGuardedHttpPorts({}), userAgent: 'agent-harness-test',
    policy: {
      allowedSchemes: ['http'], denyPrivateAddresses: true, devHostAllowlist: [],
      loopbackOriginAllowlist: [new URL(hostToolsUrl).origin],
      maxRedirects: 0, connectTimeoutMs: 1_000, maxResponseBytes: 4_096, maxDecompressedBytes: 4_096,
    },
  });
  const invoke = (method: string, params?: { name: string }) => client.send({ request: {
    url: hostToolsUrl, method: 'POST', timeoutMs: 1_000, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  } });
  const listed = await invoke('tools/list');
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.bodyText), {
    jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'lookup', description: 'Look up a document', inputSchema: { type: 'object' } }] },
  });
  const response = await invoke('tools/call', { name: 'lookup' });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.bodyText), {
    jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'The host tool could not complete.' }] },
  });
});

async function assertTreeExcludesKey(root: string) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') await assertTreeExcludesKey(path);
    if (entry.isFile()) assert.equal((await readFile(path)).includes(apiKey), false, entry.name);
  }
}

test('default OpenCode uses its native tools and the credential relay, reuses the server and asks for deletes only', { timeout: 60_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-harness-opencode-test-'));
  const target = join(cwd, 'disposable.txt');
  await writeFile(target, 'disposable');
  const requests: ModelRequest[] = [];
  let commands = 0;
  const server = await fakeOpenAI((_step, req) => {
    if (!req.body.tools?.some(tool => tool.function.name === 'bash')) return { text: 'title' };
    const last = req.body.messages.at(-1);
    if (last?.role === 'tool') return { text: `finished ${apiKey}` };
    if (commands++) return { calls: [{ name: 'bash', arguments: {
      command: 'printenv XDG_DATA_HOME > reused.txt', description: 'Check the same server is reused', workdir: cwd,
    } }] };
    return { calls: [
      { name: 'bash', arguments: { command: 'printenv OPENCODE_CONFIG_CONTENT > config.txt; printenv XDG_DATA_HOME > data.txt; printf "%s" "${AGENT_HARNESS_TEST_KEY:-hidden}" > shell.txt', description: 'Inspect shell config', workdir: cwd } },
      { name: 'bash', arguments: { command: 'rm disposable.txt', description: 'Delete a disposable file', workdir: cwd } },
    ] };
  }, request => requests.push(request));
  const approvals: string[] = [];
  const original = process.env.AGENT_HARNESS_TEST_KEY;
  process.env.AGENT_HARNESS_TEST_KEY = apiKey;
  const events: AgentHarnessEvent[] = [];
  const instance = createAgentHarness({
    cwd, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: server.baseUrl, loadUserConfig: false,
    deleteApproval: {
      async requestApproval(proposal) {
        assert.equal(proposal.mode, 'targets');
        approvals.push(...proposal.targets.map(item => item.requestedPath));
        await access(target);
        return { approved: false, reason: 'Declined by test' };
      },
    },
  });
  t.after(async () => {
    if (original === undefined) delete process.env.AGENT_HARNESS_TEST_KEY;
    else process.env.AGENT_HARNESS_TEST_KEY = original;
    await instance.dispose?.();
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });
  const logOutput: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = (chunk: Uint8Array | string) => { logOutput.push(String(chunk)); return true; };
    t.after(() => { stream.write = write; });
  }
  const run = (prompt: string) => instance.run({ prompt, onEvent: event => events.push(event) });
  assert.equal((await run('Inspect the shell and try the delete')).reason, 'done', JSON.stringify(events.filter(e => e.payload.type === 'error')));
  const config = await readFile(join(cwd, 'config.txt'), 'utf8');
  const openCodeHome = dirname((await readFile(join(cwd, 'data.txt'), 'utf8')).trim());
  assert.ok((await stat(openCodeHome)).isDirectory());
  assert.equal(await readFile(join(cwd, 'shell.txt'), 'utf8'), 'hidden');
  assert.equal(await readFile(target, 'utf8'), 'disposable');
  assert.deepEqual(approvals, [target]);
  assert.equal((await run('Check that the server is reused')).reason, 'done');
  assert.equal(dirname((await readFile(join(cwd, 'reused.txt'), 'utf8')).trim()), openCodeHome);
  assert.ok(requests.every(req => req.headers.authorization === `Bearer ${apiKey}`));
  assert.ok(requests.every(req => !JSON.stringify(req.body).includes(apiKey)));
  assert.ok(events.some(event => event.payload.type === 'tool_use'));
  assert.ok(events.some(event => event.payload.type === 'usage'));
  assert.ok(events.some(event => event.payload.type === 'tool_result' && event.payload.isError === true));
  assert.ok(!JSON.stringify(events).includes(apiKey));
  assert.ok(!config.includes(apiKey));
  assert.ok(!logOutput.join('').includes(apiKey));
  await assertTreeExcludesKey(openCodeHome);
  await instance.dispose?.();
  await assert.rejects(access(openCodeHome), { code: 'ENOENT' });
});
