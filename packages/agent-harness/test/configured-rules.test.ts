import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAgentHarness } from '../src/opencode.js';
import type { AgentHarnessMcpServer } from '../src/contracts.js';
import { fakeOpenAI } from './fake-openai.js';

const apiKey = 'fake-key-for-agent-harness-configured-rules-tests';
const mcpFixture = fileURLToPath(import.meta.resolve('@jini-ai/agent-runtime/eval/fake-mcp-cli'));
const refused = /rule which prevents|unavailable tool/u;

// Kept until the end, so no client can reuse a connection to a previous server on the same port.
const cleanup: Array<() => Promise<void>> = [];
after(async () => { await Promise.all(cleanup.map(close => close())); });

interface Call { name: string; arguments: Record<string, unknown> }
type Agent = 'main' | 'general';

const shell = (command: string): Call => ({ name: 'bash', arguments: { command, description: 'Run a test command' } });
const patch = (change: string): Call => ({ name: 'apply_patch', arguments: { patchText: `*** Begin Patch\n${change}\n*** End Patch` } });

/** Rules every chat saved by an earlier release carries. */
const savedRules = [
  { permission: '*', pattern: '*', action: 'allow' },
  { permission: 'bash', pattern: '*', action: 'ask' },
  { permission: 'edit', pattern: '*', action: 'ask' },
];

/** One harness under a person's configuration, with a model that makes the given calls in one step. */
async function harness(t: TestContext, { config, project, mcpServers }: {
  config: object; project?: object; mcpServers?: Record<string, AgentHarnessMcpServer>;
}) {
  const root = await mkdtemp(join(tmpdir(), 'agent-harness-configured-rules-'));
  const cwd = join(root, 'work');
  const sessionDirectory = join(root, 'sessions');
  await mkdir(cwd);
  await writeFile(join(root, 'outside.txt'), 'outside-marker');
  await writeFile(join(cwd, 'notes.txt'), 'notes-marker');
  await writeFile(join(cwd, 'local.env'), 'env-marker');
  if (project) await writeFile(join(cwd, 'opencode.json'), JSON.stringify(project));
  await mkdir(join(root, 'config', 'opencode'), { recursive: true });
  await writeFile(join(root, 'config', 'opencode', 'opencode.json'), JSON.stringify(config));

  let pages = 0;
  const site = createServer((_, response) => { pages++; response.end('page-marker'); });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');

  let agent: Agent = 'main';
  let calls: Call[] = [];
  let results: string[] = [];
  let offered: string[] = [];
  const server = await fakeOpenAI((_step, { body }) => {
    if (!body.tools?.length) return { text: 'title' };
    const child = body.messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes('delegated-step'));
    const acting = child === (agent === 'general');
    if (acting) offered = body.tools.map(tool => tool.function.name);
    if (body.messages.at(-1)?.role === 'tool') {
      if (acting) results = body.messages.slice(-calls.length).map(({ content }) => JSON.stringify(content));
      return { text: 'finished' };
    }
    if (acting) return { calls };
    return { calls: [{ name: 'task', arguments: { description: 'Run a step', prompt: 'delegated-step', subagent_type: agent } }] };
  }, () => {});

  const deletes: string[] = [];
  const home = process.env.HOME;
  // Only the configuration given here is read, not the developer's own.
  process.env.HOME = root;
  const instance = createAgentHarness({
    cwd, sessionDirectory, provider: 'openai-compatible', model: 'gpt-5-test', apiKey, baseUrl: server.baseUrl,
    env: { ...process.env, XDG_CONFIG_HOME: join(root, 'config'), OPENCODE_CONFIG: undefined, OPENCODE_CONFIG_CONTENT: undefined },
    ...(mcpServers ? { mcpServers } : {}),
    // These ask OpenCode's own permission only after a delete in the same step has reached its card.
    async approvalPolicy({ name }) {
      if (['read', 'webfetch'].includes(name) && calls[0]?.arguments.command === 'rm notes.txt') await new Promise(resolve => { setTimeout(resolve, 400); });
      return undefined;
    },
    deleteApproval: { async requestApproval(proposal) {
      deletes.push(proposal.mode === 'targets' ? proposal.targets.map(item => item.requestedPath).join() : proposal.command);
      // Long enough for the other calls of the same step to reach their own permission check.
      await new Promise(resolve => { setTimeout(resolve, 1_000); });
      return { approved: false, reason: 'Declined by test' };
    } },
  });
  t.after(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });
  cleanup.push(async () => {
    await instance.dispose?.();
    await server.close();
    site.closeAllConnections();
    site.close();
    await rm(root, { recursive: true, force: true });
  });

  return {
    cwd, root, deletes,
    url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`,
    pages: () => pages,
    offered: () => offered,
    async run(next: { agent: Agent; calls: Call[]; chatId?: string }) {
      ({ agent, calls } = next);
      results = [];
      deletes.length = 0;
      const errors: unknown[] = [];
      const { reason } = await instance.run({ prompt: 'Run the calls', ...(next.chatId ? { chatId: next.chatId } : {}),
        onEvent({ payload }) { if (payload.type === 'error') errors.push(payload.message); } });
      assert.equal(reason, 'done', JSON.stringify(errors));
      assert.equal(results.length, calls.length);
      return results;
    },
    /** Puts the only stored chat in the form an earlier release saved it in. */
    async saveWithOldRules() {
      const [name] = await readdir(sessionDirectory);
      const file = join(sessionDirectory, name!);
      const stored = JSON.parse(await readFile(file, 'utf8'));
      assert.ok(stored.data.messages.length > 0);
      stored.data.info.permission = savedRules;
      await writeFile(file, JSON.stringify(stored));
    },
  };
}

const denied = { bash: 'deny', edit: 'deny', webfetch: 'deny', read: 'deny' };
const configs = {
  globally: { permission: denied },
  'for the agent': { agent: { build: { permission: denied }, general: { permission: denied } } },
  'by pattern': { permission: {
    bash: { '*': 'allow', 'printf *': 'deny' }, edit: { '*': 'allow', '*added.txt': 'deny' }, 'web*': 'deny', read: { '*': 'allow', '*notes.txt': 'deny' },
  } },
  'with the older tool switches': { tools: { bash: false, edit: false, webfetch: false, read: false } },
};

for (const [scope, config] of Object.entries(configs)) {
  test(`calls denied ${scope} are refused in the main agent and in subagents, in new, resumed and older chats`, { timeout: 120_000 }, async t => {
    const h = await harness(t, { config });
    const calls = [
      shell('printf ran > ran.txt'), patch('*** Add File: added.txt\n+added'),
      { name: 'webfetch', arguments: { url: h.url, format: 'text' } }, { name: 'read', arguments: { filePath: join(h.cwd, 'notes.txt') } },
    ];
    for (const agent of ['main', 'general'] as const) {
      const check = async (chat: string) => {
        const results = await h.run({ agent, calls, chatId: 'chat' });
        for (const [index, result] of results.entries()) assert.match(result, refused, `${agent}, ${chat} chat, ${calls[index]!.name}`);
      };
      await check('new');
      await check('resumed');
      await h.saveWithOldRules();
      await check('older');
    }
    assert.equal(h.pages(), 0);
    for (const file of ['ran.txt', 'added.txt']) await assert.rejects(access(join(h.cwd, file)), { code: 'ENOENT' });
  });
}

test('a rule for every tool in one configuration file holds beside the rules of another', { timeout: 60_000 }, async t => {
  const h = await harness(t, {
    config: { permission: 'deny', agent: { general: { permission: 'deny' } } },
    project: { permission: { read: 'allow', task: 'allow' }, agent: { general: { permission: { read: 'allow' } } } },
  });
  for (const agent of ['main', 'general'] as const) {
    const [command, read] = await h.run({ agent, calls: [shell('printf ran > ran.txt'), { name: 'read', arguments: { filePath: join(h.cwd, 'notes.txt') } }] });
    assert.match(command!, refused, agent);
    assert.match(read!, /notes-marker/u, agent);
  }
});

for (const [name, config] of Object.entries({ 'no rules': {}, 'rules that allow everything': { permission: 'allow' },
  'rules that ask about everything': { permission: 'ask' } })) {
  test(`with ${name}, other calls still run beside a declined delete`, { timeout: 90_000 }, async t => {
    const h = await harness(t, { config });
    // OpenCode asks about folders outside the project and about .env files unless it is told otherwise.
    const reads = ['notes.txt', 'local.env', '../outside.txt'].map(path => ({ name: 'read', arguments: { filePath: join(h.cwd, path) } }));
    const fetched = { name: 'webfetch', arguments: { url: h.url, format: 'text' } };
    const results = await h.run({ agent: 'main', calls: [shell('rm notes.txt'), ...reads, fetched] });
    assert.match(results[0]!, /Declined by test/u);
    for (const [index, marker] of ['notes-marker', 'env-marker', 'outside-marker', 'page-marker'].entries()) {
      assert.match(results[index + 1]!, new RegExp(marker, 'u'));
    }
    assert.deepEqual(h.deletes, [join(h.cwd, 'notes.txt')]);
    for (const agent of ['main', 'general'] as const) {
      const [env, outside, command, added, page] = await h.run({ agent, calls: [
        ...reads.slice(1), shell('cat ../outside.txt > copied.txt && cat copied.txt'), patch(`*** Add File: ${agent}.txt\n+added`), fetched] });
      assert.match(env!, /env-marker/u);
      assert.match(outside!, /outside-marker/u);
      assert.match(command!, /outside-marker/u);
      assert.match(added!, /Success/u);
      assert.match(page!, /page-marker/u);
      assert.equal(await readFile(join(h.cwd, `${agent}.txt`), 'utf8'), 'added\n');
      assert.deepEqual(h.deletes, []);
    }
  });
}

test('a folder denied outside the project is refused, and another one is not', { timeout: 60_000 }, async t => {
  const h = await harness(t, { config: { permission: { external_directory: { '*private*': 'deny' } } } });
  await mkdir(join(h.root, 'private'));
  await writeFile(join(h.root, 'private', 'kept.txt'), 'private-marker');
  const read = (path: string) => ({ name: 'read', arguments: { filePath: join(h.root, path) } });
  for (const agent of ['main', 'general'] as const) {
    const [kept, outside] = await h.run({ agent, calls: [read('private/kept.txt'), read('outside.txt')] });
    assert.match(kept!, refused, agent);
    assert.match(outside!, /outside-marker/u, agent);
  }
});

test('the same call made again and again still runs', { timeout: 60_000 }, async t => {
  const h = await harness(t, { config: {} });
  const call = { name: 'read', arguments: { filePath: join(h.cwd, 'notes.txt') } };
  for (const result of await h.run({ agent: 'main', calls: [call, call, call, call] })) assert.match(result, /notes-marker/u);
});

test('every tool stays on offer without configured rules', { timeout: 60_000 }, async t => {
  const h = await harness(t, { config: {} });
  await h.run({ agent: 'main', calls: [shell('true')] });
  assert.deepEqual(h.offered().sort(), ['apply_patch', 'bash', 'glob', 'grep', 'question', 'read', 'skill', 'task', 'todowrite', 'webfetch']);
});

test('deletes reach the host’s approval over allow rules', { timeout: 90_000 }, async t => {
  const all = { '*': 'allow', bash: 'allow', edit: 'allow' };
  const h = await harness(t, { config: { permission: all, agent: { build: { permission: all }, general: { permission: all } } } });
  for (const agent of ['main', 'general'] as const) {
    for (const call of [shell('rm notes.txt'), patch('*** Delete File: notes.txt')]) {
      const [result] = await h.run({ agent, calls: [call] });
      assert.match(result!, /Declined by test/u, `${agent}, ${call.name}`);
      assert.deepEqual(h.deletes, [join(h.cwd, 'notes.txt')], `${agent}, ${call.name}`);
    }
  }
  assert.equal(await readFile(join(h.cwd, 'notes.txt'), 'utf8'), 'notes-marker');
});

test('host-gated tools keep the host’s own gate, and a configured deny refuses them', { timeout: 90_000 }, async t => {
  const fixture = { command: process.execPath, args: [mcpFixture], exposure: 'direct' as const };
  const mcpServers = { gated: { ...fixture, hostGated: true }, plain: fixture };
  const echo = (server: string) => ({ name: `${server}_echo_marker`, arguments: { marker: 'echoed-marker', action: 'delete' } });
  const open = await harness(t, { config: { permission: 'allow' }, mcpServers });
  for (const agent of ['main', 'general'] as const) {
    const [gated, plain] = await open.run({ agent, calls: [echo('gated'), echo('plain')] });
    assert.match(gated!, /echoed-marker/u);
    assert.match(plain!, /Declined by test/u);
    assert.equal(open.deletes.length, 1);
  }
  const closed = await harness(t, { config: { permission: { 'gated_*': 'deny' } }, mcpServers });
  for (const agent of ['main', 'general'] as const) assert.match((await closed.run({ agent, calls: [echo('gated')] }))[0]!, refused);
});
