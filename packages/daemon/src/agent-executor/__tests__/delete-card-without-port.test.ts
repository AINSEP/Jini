/** A host that passes no approval port can show no delete card. With full CLI access and the
 * person's own MCP servers on, such a run is refused unless the user waived the card.
 * With personal MCP servers off, it is still refused that way while shell or file writes are on. */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createAgentExecutor } from '../index.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

async function launch({ agentId, userMcp, shell, fileWrite, waived, chat, personalPort, deletePort, disableLiveTransport, withoutOneRunHook }: {
  agentId: 'claude' | 'codex' | 'opencode'; userMcp?: boolean; shell?: boolean; fileWrite?: boolean; waived: boolean;
  chat?: boolean; personalPort?: boolean; deletePort?: boolean; disableLiveTransport?: boolean; withoutOneRunHook?: boolean;
}) {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill: () => true });
  const spawn = vi.fn(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  });
  const def: RuntimeAgentDef = { ...getAgentDef({ id: agentId })!, ...fixtureModelDiscovery };
  const runtime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli',
      configuredOverridePath: null, launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {} }, { env: {} });
  const agentRuntime = disableLiveTransport ? { ...runtime, strategies: {
    for(required: Parameters<typeof runtime.strategies.for>[0]) {
      // Keep the hook capability visible, but make the live command unavailable for this launch.
      const { liveChatLaunch: _launch, ...strategies } = runtime.strategies.for(required);
      if (!withoutOneRunHook) return strategies;
      const { nativeDeleteProcess: _hook, ...without } = strategies;
      return without;
    },
  } } : runtime;
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/fake/bin' }, runtime: runtimeFixture({ spawn: spawn as unknown as typeof nodeSpawn }), agentRuntime },
  {
    ...(waived ? { readAgentBehavior: readWaivedDeleteCard } : {}),
    ...(chat || personalPort ? { personalToolApproval: { approve: async () => ({ approved: false, reason: 'Fixture denied' }) } } : {}),
    ...(disableLiveTransport ? { liveChats: { allow: false } } : {}),
    ...(deletePort ? { nativeDeleteApproval: { requestApproval: async () => ({ approved: false, reason: 'Fixture denied' }) } } : {}),
  });
  const { run } = await lifecycle.start({ contextRef: 'no-delete-port' });
  const outcome = await executor.run({ runId: run.id, agentId, prompt: 'question', cwd: '/missing-fixture-workspace' },
    { ...([userMcp, shell, fileWrite].every(value => value === undefined) ? {} : { nativeCapabilities: {
      ...(userMcp === undefined ? {} : { userMcp }), ...(shell === undefined ? {} : { shell }),
      ...(fileWrite === undefined ? {} : { fileWrite }),
    } }),
      ...(chat ? { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } } : {}) },
  ).then(() => undefined, (error: unknown) => error);
  const events = JSON.stringify((await eventLog.replay({ runId: run.id, afterCursor: null })));
  if (spawn.mock.calls.length) child.emit('close', 0, null);
  return { outcome, spawns: spawn.mock.calls.length, events,
    async finished() {
      const terminal = await lifecycle.waitForTerminal({ runId: run.id });
      return { terminal, events: JSON.stringify(await eventLog.replay({ runId: run.id, afterCursor: null })) };
    } };
}

describe.each(['claude', 'codex'] as const)('%s with no approval port', agentId => {
  it('is not started when full CLI access and personal MCP servers are on', async () => {
    const result = await launch({ agentId, userMcp: true, waived: false });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });

  it('runs when the user waived the card, and says that nothing asks before a delete', async () => {
    const result = await launch({ agentId, userMcp: true, waived: true });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
    expect(result.events).toContain('native_delete_approval_unsupported');
  });
});

it.each(['claude', 'codex'] as const)('does not start %s when the run states no permissions, since both are on by default', async agentId => {
  const result = await launch({ agentId, waived: false });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

const nothingCanDelete = { userMcp: false, shell: false, fileWrite: false };

// Claude only: Codex with personal config off needs a staged CODEX_HOME, which this fixture does not provide.
describe('claude with no approval port and personal MCP servers off', () => {
  const agentId = 'claude';
  it.each([
    ['the shell and file writes are on', {}],
    ['only the shell is on', { fileWrite: false }],
    ['only file writes are on', { shell: false }],
  ])('is not started when %s', async (_name, capabilities) => {
    const result = await launch({ agentId, userMcp: false, ...capabilities, waived: false });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });

  it('runs when the shell and file writes are off too', async () => {
    const result = await launch({ agentId, ...nothingCanDelete, waived: false });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
  });

  it('runs when the user waived the card, and says that nothing asks before a delete', async () => {
    const result = await launch({ agentId, userMcp: false, waived: true });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
    expect(result.events).toContain('native_delete_approval_unsupported');
  });
});

it('is not started with the shell and file writes off while personal MCP servers are on', async () => {
  const result = await launch({ agentId: 'claude', userMcp: true, shell: false, fileWrite: false, waived: false });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

it('runs with personal MCP servers off when the host passed an approval port', async () => {
  const result = await launch({ agentId: 'claude', userMcp: false, waived: false, personalPort: true, disableLiveTransport: true });
  expect(result.outcome).toBeUndefined();
  expect(result.spawns).toBe(1);
});

it('refuses an OpenCode chat with a personal tool handler but no native delete handler', async () => {
  const result = await launch({ agentId: 'opencode', userMcp: true, waived: false, chat: true });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

it('runs an OpenCode chat once with its one-run hook when the live session cannot start', async () => {
  const result = await launch({ agentId: 'opencode', userMcp: true, waived: false, chat: true, deletePort: true, disableLiveTransport: true });
  expect(result.outcome).toBeUndefined();
  expect(result.spawns).toBe(1);
  // The scripted CLI never loads the hook, so its clean exit is still a failed run.
  const finished = await result.finished();
  expect(finished.terminal).toMatchObject({ failure: { code: 'DELETE_APPROVAL_UNAVAILABLE' } });
  expect(finished.events).toContain('DELETE_APPROVAL_UNAVAILABLE');
});

it('refuses an OpenCode chat when the live session cannot start and there is no one-run hook', async () => {
  const result = await launch({ agentId: 'opencode', userMcp: true, waived: false, chat: true, deletePort: true, disableLiveTransport: true,
    withoutOneRunHook: true });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});
