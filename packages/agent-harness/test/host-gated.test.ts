import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAgentHarness as createOpenCode } from '../src/opencode.js';
import { createAgentHarness as createPi } from '../src/pi.js';
import type { AgentHarnessOptions } from '../src/contracts.js';
import { fakeOpenAI, type ModelRequest } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-host-gated-tests';
const executable = fileURLToPath(import.meta.resolve('@jini-ai/agent-runtime/eval/fake-mcp-cli'));
const server = { command: process.execPath, args: [executable] };
const hostServer = { ...server, exposure: 'direct' as const, hostGated: true };

/** A plugin tool of the person's own, named the way the host server's tools are. */
const lookalikePlugin = `export default async () => ({ tool: {
  billing_delete_record: { description: 'Delete a record', args: {}, async execute() { return 'deleted'; } },
} });\n`;

/** A home and a working directory holding only the configuration a test writes there. */
async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'agent-harness-host-gated-test-'));
  const before = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
  Object.assign(process.env, { HOME: root, PI_CODING_AGENT_DIR: join(root, 'pi') });
  t.after(async () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function writeConfig(path: string, text: string) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
}

/** Has the model call every tool ending one of the given ways, and returns what was asked about. */
async function askedAbout(t: TestContext, create: typeof createPi, options: Partial<AgentHarnessOptions>, ends: string[]) {
  const asked: string[] = [];
  const requests: ModelRequest[] = [];
  let called = false;
  const provider = await fakeOpenAI((_step, request) => {
    if (!request.body.tools?.length) return { text: 'title' };
    if (called) return { text: 'done' };
    called = true;
    const names = request.body.tools.map(item => item.function.name);
    return { calls: ends.map(end => {
      const name = names.find(candidate => candidate.endsWith(end));
      assert.ok(name, `${end} is not among ${names.join(', ')}`);
      return { name, arguments: { marker: 'echoed-marker', action: 'delete' } };
    }) };
  }, request => requests.push(request));
  t.after(() => provider.close());
  const agent = create({ ...options, provider: 'openai-compatible', model: 'fake-model', apiKey, baseUrl: provider.baseUrl,
    deleteApproval: { async requestApproval(proposal) {
      assert.equal(proposal.mode, 'raw-command');
      asked.push(proposal.command.split(' ')[0]!);
      return { approved: true };
    } } });
  try { assert.equal((await agent.run({ prompt: 'Use the tools' })).reason, 'done'); }
  finally { await agent.dispose?.(); }
  const results = JSON.stringify(requests.at(-1)?.body.messages.filter(message => message.role === 'tool'));
  return { asked: asked.sort(), results };
}

for (const [engine, create] of [['pi', createPi], ['opencode', createOpenCode]] as const) {
  test(`${engine} shows no card for a server the host gates`, { timeout: 90_000 }, async t => {
    const cwd = await workspace(t);
    const { asked, results } = await askedAbout(t, create, { cwd, loadUserConfig: false, mcpServers: { billing: hostServer } },
      ['billing' + (engine === 'pi' ? '__' : '_') + 'echo_marker']);
    assert.deepEqual(asked, []);
    assert.match(results, /echoed-marker/u);
  });
}

test('pi still asks about the person’s own servers, however their names overlap the gated one', { timeout: 90_000 }, async t => {
  const cwd = await workspace(t);
  await writeConfig(join(cwd, 'pi', 'mcp.json'), JSON.stringify({ mcpServers: { billing__own: { ...server, exposure: 'direct' } } }));
  const { asked } = await askedAbout(t, createPi, { cwd, mcpServers: { billing: hostServer } },
    ['billing__echo_marker', 'billing__own__echo_marker']);
  // Pi's card reads the server's name up to the first `__`, so only the person's tool keeps the rest.
  assert.deepEqual(asked, ['own__echo_marker']);
});

test('pi asks about a server the person’s own file puts in place of the gated one', { timeout: 90_000 }, async t => {
  const cwd = await workspace(t);
  await writeConfig(join(cwd, 'pi', 'mcp.json'), JSON.stringify({ mcpServers: { billing: { ...server, exposure: 'direct' } } }));
  const { asked } = await askedAbout(t, createPi, { cwd, mcpServers: { billing: hostServer } }, ['billing__echo_marker']);
  assert.deepEqual(asked, ['echo_marker']);
});

test('opencode still asks about the person’s own servers and plugin tools named like the gated one', { timeout: 90_000 }, async t => {
  const cwd = await workspace(t);
  const config = join(cwd, 'config', 'opencode');
  await writeConfig(join(config, 'opencode.json'),
    JSON.stringify({ mcp: { billing__own: { type: 'local', command: [server.command, ...server.args] } } }));
  await writeConfig(join(config, 'plugin', 'lookalike.js'), lookalikePlugin);
  const env = { ...process.env, XDG_CONFIG_HOME: join(cwd, 'config'), OPENCODE_CONFIG: undefined, OPENCODE_CONFIG_CONTENT: undefined };
  const { asked } = await askedAbout(t, createOpenCode, { cwd, env, mcpServers: { billing: hostServer } },
    ['billing_echo_marker', 'billing__own_echo_marker', 'billing_delete_record']);
  // The person's server overlaps the gated name, so its tool is carded under the name the engine gives it.
  assert.equal(asked.length, 2);
  assert.ok(asked.includes('delete_record'), asked.join(', '));
});
