/** OpenCode gets the host's tools from its environment, and its native tools stay held on a one-run
 * turn until the delete approval hook is ready. The CLI is the scripted child beside this file. */
import { tmpdir } from 'node:os';
import type { spawn as nodeSpawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { getAgentDef, opencodeAcpAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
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

type AgentId = 'opencode' | 'opencode-acp';
type Strategies = ReturnType<AgentRuntimePort['strategies']['for']>;

function definition(agentId: AgentId): RuntimeAgentDef {
  const base = { ...getAgentDef({ id: 'opencode' })!, ...fixtureModelDiscovery };
  if (agentId === 'opencode') return base;
  // The ACP pilot definition is not in the base list; these are the fields that differ.
  return { ...base, id: agentId, streamFormat: 'acp-json-rpc', buildArgs: () => ['acp'], liveChat: opencodeAcpAgentDef.liveChat };
}

function host(cli: ScriptedOpenCode, { agentId, http = false, waived = false, strategies }: {
  agentId: AgentId; http?: boolean; waived?: boolean; strategies?: (real: Strategies) => Strategies;
}) {
  const def = definition(agentId);
  const runtime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli',
    configuredOverridePath: null, launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
  applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {} }, { env: {} });
  const agentRuntime = strategies ? { ...runtime, strategies: { for: (required: Parameters<typeof runtime.strategies.for>[0]) => strategies(runtime.strategies.for(required)) } } : runtime;
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/fake/bin', HOME: '/missing-fixture-home' }, agentRuntime,
    runtime: runtimeFixture({ spawn: cli.spawn as unknown as typeof nodeSpawn }) }, {
    nativeDeleteApproval: { requestApproval: async () => ({ approved: false, reason: 'Fixture denied' }) },
    ...(waived ? { readAgentBehavior: readWaivedDeleteCard } : {}),
    mcpJsonInjection: { command: '/fake/jini-mcp', daemonUrl: 'http://127.0.0.1:1', ...(http ? { prepareHttp: toolEndpoint } : {}) },
  });
  return async function turn(input: Partial<AgentExecutorRunInput> = {}) {
    const { run } = await lifecycle.start({ contextRef: 'opencode' });
    const failure = await executor.run({ runId: run.id, agentId, prompt: 'question', cwd: tmpdir(), cliParity: true, ...input })
      .then(() => undefined, (error: unknown) => error as Error);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) });
    const end = events.find(event => event.kind === 'end')!.payload as { status: string; sessionRef?: string };
    const errors = events.flatMap(event => event.kind === 'error' ? [event.payload.error?.code] : []);
    return { runId: run.id, failure, status: end.status, sessionRef: end.sessionRef, errors };
  };
}

const chat = { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } };
const permission = (env: NodeJS.ProcessEnv) => JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}').permission;

describe.each(['opencode', 'opencode-acp'] as const)('a %s live session with host tools', agentId => {
  it('spawns the exact live strategy arguments on launch and resume and logs once per process', async () => {
    const cli = scriptedOpenCode();
    const approved: string[][] = [];
    const spawned: string[][] = [];
    const turn = host({ ...cli, spawn(command, args, options) {
      spawned.push([...args]);
      return cli.spawn(command, args, options);
    } }, { agentId, strategies: real => ({ ...real, liveChatLaunch(input) {
      const launch = real.liveChatLaunch!(input);
      if (launch) approved.push([...launch.args]);
      return launch;
    } }) });
    const first = await turn(chat);
    const resumed = await turn({ ...chat, resumeSessionId: first.sessionRef! });
    expect([first.status, resumed.status]).toEqual(['succeeded', 'succeeded']);
    expect(spawned).toEqual(approved);
    expect(approved).toEqual([['acp', '--print-logs'], ['acp', '--print-logs']]);
    expect((await turn()).status).toBe('succeeded');
    expect(spawned).toHaveLength(3);
    expect(spawned[2]!.filter(arg => arg === '--print-logs')).toHaveLength(1);
  });

  it.each([['HTTP', true], ['stdio', false]] as const)('calls the %s tool on both turns and resumes the session', async (_name, http) => {
    const cli = scriptedOpenCode();
    const turn = host(cli, { agentId, http });
    const first = await turn(chat);
    const second = await turn({ ...chat, resumeSessionId: first.sessionRef! });
    expect([first.status, second.status]).toEqual(['succeeded', 'succeeded']);
    // Each run's own credential reached the tool server: a kept process could not do that.
    expect(cli.turns.map(seen => seen.tool)).toEqual(http ? [200, 200] : [first.runId, second.runId]);
    expect(cli.turns.map(seen => [seen.session, seen.sessionId])).toEqual([['new', first.sessionRef], ['load', first.sessionRef]]);
    expect(cli.environments).toHaveLength(2);
    // The live session checks readiness before a prompt, so it changes no permission.
    expect(cli.environments.map(permission)).toEqual([undefined, undefined]);
  });
});

describe.each([['no live wire', undefined], ['a refused launch', 'the fixture refused this launch']] as const)('with %s and no one-run hook', (_name, refusal) => {
  it('refuses and names the cause', async () => {
    const cli = scriptedOpenCode();
    const turn = host(cli, { agentId: 'opencode', strategies: ({ nativeDeleteProcess: _hook, ...real }) => ({ ...real,
      ...(refusal ? { liveChatLaunch: ({ refuse }) => void refuse?.(refusal) } : { liveChatWire: { ...real.liveChatWire!, accepts: () => false } }) }) });
    const result = await turn(chat);
    expect(result.failure?.message).toContain(`Cause: ${refusal ?? 'this agent has no live session for this output format'}.`);
    expect(cli.environments).toHaveLength(0);
  });
});

it('runs a refused live launch once through the one-run hook', async () => {
  const cli = scriptedOpenCode();
  const turn = host(cli, { agentId: 'opencode', strategies: real => ({ ...real, liveChatLaunch: ({ refuse }) => void refuse?.('refused') }) });
  const result = await turn(chat);
  expect(result).toMatchObject({ status: 'succeeded', failure: undefined });
  expect(cli.environments).toHaveLength(1);
});

describe.each(['opencode', 'opencode-acp'] as const)('a one-run %s turn', agentId => {
  it('holds the shell and file edits until the hook releases them', async () => {
    const cli = scriptedOpenCode();
    const result = await host(cli, { agentId })();
    expect(result.status).toBe('succeeded');
    expect(permission(cli.environments[0]!)).toEqual({ 'b**a**s**h': 'deny', 's**h**e**l**l': 'deny', 'e**d**i**t': 'deny' });
  });

  it('ends as failed with a specific error when the hook never reports ready', async () => {
    const cli = scriptedOpenCode({ loadsHook: false });
    const result = await host(cli, { agentId })();
    expect(result.status).toBe('failed');
    expect(result.errors).toContain('DELETE_APPROVAL_UNAVAILABLE');
    // Over ACP the prompt is never sent; `run` has no earlier point to stop at.
    expect(cli.turns).toHaveLength(agentId === 'opencode' ? 1 : 0);
  });

  it('only warns when the person waived the card, and holds nothing', async () => {
    const cli = scriptedOpenCode({ loadsHook: false });
    const result = await host(cli, { agentId, waived: true })();
    expect(result).toMatchObject({ status: 'succeeded', errors: [] });
    expect(permission(cli.environments[0]!)).toBeUndefined();
  });
});

it('keeps the CLI\'s own failure when it exits with an error before the hook loads', async () => {
  const cli = scriptedOpenCode({ loadsHook: false, exitCode: 2 });
  const result = await host(cli, { agentId: 'opencode' })();
  expect(result.status).toBe('failed');
  expect(result.errors).not.toContain('DELETE_APPROVAL_UNAVAILABLE');
});
