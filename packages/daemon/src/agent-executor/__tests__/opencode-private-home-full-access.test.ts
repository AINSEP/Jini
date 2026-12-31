/** Full access in a private OpenCode config home: a tool that is on runs, one switched off stays
 * denied for every built-in agent, and a delete still waits for its card. The CLI is the scripted
 * child beside this file. It loads the staged plugin file itself and applies OpenCode's rule order. */
import { access, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { spawn as nodeSpawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import type { DeleteApprovalDecision, DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createAgentExecutor } from '../index.js';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { AgentRuntimePort } from '../../ports/agent-runtime.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';
import { scriptedOpenCode, toolEndpoint, type ScriptedOpenCode } from './opencode-scripted-child.js';

const AGENTS = ['build', 'plan', 'general', 'explore'] as const;
const TOOLS = ['bash', 'edit', 'task', 'webfetch', 'websearch', 'todowrite', 'skill'] as const;

type Rules = Record<string, string>;
type Config = { permission: Rules; agent?: Record<string, { permission?: Rules }>; plugin: string[] };
type Plugin = { config(config: Config): Promise<void>;
  'tool.execute.before'(input: { tool: string; callID: string }, output: { args: Record<string, unknown> }): Promise<void> };

/** OpenCode applies the global rules and then the agent's own; the last matching rule wins. */
function permission(config: Config, agent: string, tool: string): string | undefined {
  const rules = [...Object.entries(config.permission), ...Object.entries(config.agent?.[agent]?.permission ?? {})];
  return rules.findLast(([key]) => new RegExp(`^${key.replaceAll('*', '.*')}$`).test(tool))?.[1];
}

const table = (config: Config) => Object.fromEntries(AGENTS.map(agent => [agent,
  Object.fromEntries(TOOLS.map(tool => [tool, permission(config, agent, tool)]))]));
const expected = (denied: readonly string[] = []) => Object.fromEntries(AGENTS.map(agent => [agent,
  Object.fromEntries(TOOLS.map(tool => [tool, denied.includes(tool) ? 'deny' : 'allow']))]));

let cwd: string;
let target: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'opencode-full-'));
  target = join(cwd, 'target.txt');
  await writeFile(target, 'fixture');
});
afterEach(async () => { await rm(cwd, { recursive: true, force: true }); });

const exists = () => access(target).then(() => true, () => false);

/** An OpenCode that loads the staged plugin and then asks its shell to delete `target`. */
function fakeCli({ loadsHook = true }: { loadsHook?: boolean } = {}) {
  const seen: { loaded?: Config; released?: Config; refused?: unknown; pure?: string | undefined } = {};
  let plugin: Plugin | undefined;
  const cli = scriptedOpenCode({ loadsHook,
    load: async env => {
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as Config;
      const staged = createRequire(import.meta.url)(fileURLToPath(config.plugin.at(-1)!)) as { default(input: { directory: string }): Promise<Plugin> };
      plugin = await staged.default({ directory: cwd });
    },
    work: async env => {
      seen.pure = env.OPENCODE_PURE;
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as Config;
      seen.loaded = structuredClone(config);
      await plugin?.config(config);
      seen.released = config;
      if (permission(config, 'build', 'bash') !== 'allow') return;
      try {
        await plugin!['tool.execute.before']({ tool: 'bash', callID: 'delete' }, { args: { command: 'rm target.txt' } });
        await unlink(target);
      } catch (error) { seen.refused = error; }
    } });
  return { cli, seen };
}

type Strategies = ReturnType<AgentRuntimePort['strategies']['for']>;

function host(cli: ScriptedOpenCode, { requestApproval = async () => ({ approved: true }), port = true, waived = false, strategies }: {
  requestApproval?: DeleteApprovalPort['requestApproval']; port?: boolean; waived?: boolean; strategies?: (real: Strategies) => Strategies;
} = {}) {
  const def = { ...getAgentDef({ id: 'opencode' })!, ...fixtureModelDiscovery };
  const runtime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli',
    configuredOverridePath: null, launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
  ensureAgentCapabilities: async () => {} }, { env: {} });
  const agentRuntime = strategies ? { ...runtime, strategies: { for: (required: Parameters<typeof runtime.strategies.for>[0]) => strategies(runtime.strategies.for(required)) } } : runtime;
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/fake/bin', HOME: '/missing-fixture-home' }, agentRuntime,
    runtime: runtimeFixture({ spawn: cli.spawn as unknown as typeof nodeSpawn }) }, {
    ...(port ? { nativeDeleteApproval: { requestApproval } } : {}),
    ...(waived ? { readAgentBehavior: readWaivedDeleteCard } : {}),
    mcpJsonInjection: { command: '/fake/jini-mcp', daemonUrl: 'http://127.0.0.1:1', prepareHttp: toolEndpoint },
  });
  return async function turn(input: Partial<AgentExecutorRunInput> = {}) {
    const { run } = await lifecycle.start({ contextRef: 'opencode' });
    const failure = await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'question', cwd, model: 'admitted/model',
      permissionMode: 'bypass', openCodeIsolatedProviders: { admitted: {} }, ...input })
      .then(() => undefined, (error: unknown) => error as Error);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) });
    const end = events.find(event => event.kind === 'end')!.payload as { status: string };
    const errors = events.flatMap(event => event.kind === 'error' ? [event.payload.error?.code] : []);
    return { failure, status: end.status, errors };
  };
}

const chat = { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } };
const transports = [['one-run', {}], ['live ACP', chat]] as const;

describe.each(transports)('a %s turn with full access in a private home', (_name, input) => {
  it('allows every tool with all switches on and deletes after approval', async () => {
    let answer!: (decision: DeleteApprovalDecision) => void;
    const requestApproval = vi.fn<DeleteApprovalPort['requestApproval']>()
      .mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const { cli, seen } = fakeCli();
    const running = host(cli, { requestApproval })(input);
    await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(await exists()).toBe(true);
    answer({ approved: true });
    expect(await running).toMatchObject({ status: 'succeeded', failure: undefined });
    expect(await exists()).toBe(false);
    expect(seen.pure).toBeUndefined();
    expect(table(seen.released!)).toEqual(expected());
  }, 20_000);

  it('does not delete when the card is denied', async () => {
    const { cli, seen } = fakeCli();
    const result = await host(cli, { requestApproval: async () => ({ approved: false, reason: 'Fixture denied' }) })(input);
    expect(result.status).toBe('succeeded');
    expect(seen.refused).toMatchObject({ message: expect.stringContaining('Fixture denied') });
    expect(await exists()).toBe(true);
  }, 20_000);

  it.each([
    ['web', { nativeCapabilities: { web: false } }, ['webfetch', 'websearch']],
    ['subagents', { nativeCapabilities: { subagents: false } }, ['task']],
    ['file writes', { nativeCapabilities: { fileWrite: false } }, ['edit']],
    ['one disallowed tool', { disallowedTools: ['write'] }, ['edit']],
    ['the shell', { nativeCapabilities: { shell: false } }, ['bash']],
  ] as const)('keeps %s denied for every built-in agent', async (_label, policy, denied) => {
    const { cli, seen } = fakeCli();
    expect((await host(cli)({ ...input, ...policy } as Partial<AgentExecutorRunInput>)).status).toBe('succeeded');
    expect(table(seen.released!)).toEqual(expected(denied));
    // Nothing can delete through a shell that is off.
    expect(await exists()).toBe((denied as readonly string[]).includes('bash'));
  }, 20_000);
});

it('holds the shell and file edits of a one-run turn until the plugin releases them', async () => {
  const { cli, seen } = fakeCli();
  await host(cli)({ nativeCapabilities: { web: false } });
  expect(table(seen.loaded!)).toEqual(expected(['bash', 'edit', 'webfetch', 'websearch']));
  expect(table(seen.released!)).toEqual(expected(['webfetch', 'websearch']));
}, 20_000);

it.each(transports)('fails a %s turn, deleting nothing, when the plugin does not load', async (_name, input) => {
  const { cli, seen } = fakeCli({ loadsHook: false });
  const result = await host(cli)(input);
  expect(result.status).toBe('failed');
  expect(await exists()).toBe(true);
  expect(seen.refused).toBeUndefined();
}, 20_000);

it.each([
  ['no delete approval port', { port: false }, 'this app passed no delete approval port'],
  ['no one-run hook', { strategies: ({ nativeDeleteProcess: _hook, ...real }: Strategies) => real }, 'can not load the delete approval hook'],
  ['a live wire without the hook', { strategies: (real: Strategies) => {
    const { nativeDeleteApproval: _card, ...wire } = real.liveChatWire!;
    return { ...real, liveChatWire: wire };
  } }, 'can not load the delete approval hook'],
])('refuses to start with %s', async (_name, options, cause) => {
  const { cli } = fakeCli();
  const result = await host(cli, options)();
  expect(result.failure?.message).toContain(cause);
  expect(result.failure?.message).toContain('DELETE_APPROVAL_UNAVAILABLE');
  expect(cli.environments).toHaveLength(0);
});

it.each([
  ['the person waived the card', { port: false, waived: true }, {}],
  ['the run can not delete', { port: false }, { nativeCapabilities: { shell: false, fileWrite: false } }],
])('starts without a port when %s', async (_name, options, input) => {
  const { cli } = fakeCli({ loadsHook: false });
  expect((await host(cli, options)(input)).status).toBe('succeeded');
}, 20_000);

it('still refuses a session to resume', async () => {
  const { cli } = fakeCli();
  const result = await host(cli)({ resumeSessionId: 'from-another-home' });
  expect(result.failure?.message).toContain('requires a new OpenCode session');
  expect(cli.environments).toHaveLength(0);
});
