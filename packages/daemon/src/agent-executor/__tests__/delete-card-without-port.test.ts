/** A host that passes no approval port can show no delete card. With full CLI access and the
 * person's own MCP servers on, such a run is refused unless the user waived the card. That
 * waiver applies to the native delete check. The separate personal tool check still applies. */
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
import { fixturePersonalApproval, runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

async function launch({ agentId, userMcp, waived, chat, disableLiveTransport }: {
  agentId: 'claude' | 'codex' | 'opencode'; userMcp?: boolean; waived: boolean; chat?: boolean; disableLiveTransport?: boolean;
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
      return strategies;
    },
  } } : runtime;
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/fake/bin' }, runtime: runtimeFixture({ spawn: spawn as unknown as typeof nodeSpawn }), agentRuntime },
  {
    ...(waived ? { readAgentBehavior: readWaivedDeleteCard } : {}),
    ...(chat ? { personalToolApproval: fixturePersonalApproval } : {}),
    ...(disableLiveTransport ? {
      liveChats: { allow: false },
      nativeDeleteApproval: { requestApproval: async () => ({ approved: false, reason: 'Fixture denied' }) },
    } : {}),
  });
  const { run } = await lifecycle.start({ contextRef: 'no-delete-port' });
  const outcome = await executor.run({ runId: run.id, agentId, prompt: 'question', cwd: '/missing-fixture-workspace' },
    { ...(userMcp === undefined ? {} : { nativeCapabilities: { userMcp } }),
      ...(chat ? { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } } : {}) },
  ).then(() => undefined, (error: unknown) => error);
  const events = JSON.stringify((await eventLog.replay({ runId: run.id, afterCursor: null })));
  if (spawn.mock.calls.length) child.emit('close', 0, null);
  return { outcome, spawns: spawn.mock.calls.length, events };
}

describe.each(['claude', 'codex'] as const)('%s with no approval port', agentId => {
  it('is not started when full CLI access and personal MCP servers are on', async () => {
    const result = await launch({ agentId, userMcp: true, waived: false });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });

  it('still requires personal tool approval when the owner waived native delete approval', async () => {
    const result = await launch({ agentId, userMcp: true, waived: true });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(PERSONAL_TOOL_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });
});

it.each(['claude', 'codex'] as const)('does not start %s when the run states no permissions, since both are on by default', async agentId => {
  const result = await launch({ agentId, waived: false });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

it('runs without a port when personal MCP servers are off', async () => {
  const result = await launch({ agentId: 'claude', userMcp: false, waived: false });
  expect(result.outcome).toBeUndefined();
  expect(result.spawns).toBe(1);
});

it.each([true, undefined])('refuses OpenCode with no personal approval handler and personal MCP set to %s', async userMcp => {
  const result = await launch({ agentId: 'opencode', ...(userMcp === undefined ? {} : { userMcp }), waived: true });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(PERSONAL_TOOL_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

it('refuses an OpenCode chat with a personal tool handler but no native delete handler', async () => {
  const result = await launch({ agentId: 'opencode', userMcp: true, waived: false, chat: true });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});

it('refuses a standalone fallback when the OpenCode chat cannot start its required live hook', async () => {
  const result = await launch({ agentId: 'opencode', userMcp: true, waived: false, chat: true, disableLiveTransport: true });
  expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
  expect(result.spawns).toBe(0);
});
