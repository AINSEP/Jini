/** A host that passes no approval port can show no delete card. With full CLI access and the
 * person's own MCP servers on, such a run is refused unless the user waived the card. */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import { createAgentExecutor } from '../index.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

async function launch({ agentId, userMcp, waived, chat, disableLiveTransport, port, never, unattended }: {
  agentId: 'claude' | 'codex' | 'opencode' | 'antigravity' | 'aider'; userMcp?: boolean; waived: boolean; chat?: boolean; disableLiveTransport?: boolean;
  port?: boolean; never?: boolean; unattended?: boolean;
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
    ...(never ? { readAgentBehavior: readDeleteWithoutAsking } : {}),
    ...(chat ? { personalToolApproval: { approve: async () => ({ approved: false, reason: 'Fixture denied' }) } } : {}),
    ...(disableLiveTransport ? { liveChats: { allow: false } } : {}),
    ...((port ?? disableLiveTransport) ? {
      nativeDeleteApproval: { requestApproval: async () => ({ approved: false, reason: 'Fixture denied' }) },
    } : {}),
  });
  const { run } = await lifecycle.start({ contextRef: 'no-delete-port' });
  const outcome = await executor.run({ runId: run.id, agentId, prompt: 'question', cwd: '/missing-fixture-workspace' },
    { ...(unattended ? { approvals: 'unattended' as const } : {}),
      ...(userMcp === undefined ? {} : { nativeCapabilities: { userMcp } }),
      ...(chat ? { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } } : {}) },
  ).then(() => undefined, (error: unknown) => error);
  const events = JSON.stringify((await eventLog.replay({ runId: run.id, afterCursor: null })));
  if (spawn.mock.calls.length) child.emit('close', 0, null);
  return { outcome, spawns: spawn.mock.calls.length, events };
}

const readDeleteWithoutAsking = async () => ({ allowDeleteWithoutAsking: true }) as AgentBehaviorSettings;

describe.each(['antigravity', 'aider'] as const)('%s, which cannot hold a delete for a card', agentId => {
  it.each([
    ['an attended run without a port', {}],
    ['an attended run with a port', { port: true }],
    ['an unattended run without a port', { unattended: true }],
    ['an unattended run with a port', { unattended: true, port: true }],
  ])('starts %s while delete without asking is on', async (_name, options) => {
    const result = await launch({ agentId, userMcp: true, waived: false, never: true, ...options });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
  });

  it.each([
    ['an attended run', {}],
    ['an unattended run', { unattended: true }],
    ['an unattended run when only a missing card is allowed', { unattended: true, waived: true }],
  ])('is not started for %s otherwise', async (_name, options) => {
    const result = await launch({ agentId, userMcp: true, waived: false, ...options });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });
});

it.each(['claude', 'codex'] as const)('starts an unattended %s run with no port while delete without asking is on', async agentId => {
  // Live transport is off only so the fixture child is not waited on for a handshake it never sends.
  const result = await launch({ agentId, userMcp: true, waived: false, never: true, unattended: true, disableLiveTransport: true, port: false });
  expect(result.outcome).toBeUndefined();
  expect(result.spawns).toBe(1);
});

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

it('runs without a port when personal MCP servers are off', async () => {
  const result = await launch({ agentId: 'claude', userMcp: false, waived: false });
  expect(result.outcome).toBeUndefined();
  expect(result.spawns).toBe(1);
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

describe('an agent with no way to ask before it deletes', () => {
  it.each([
    ['the host passes no approval port', false, 'this app passed no delete approval port'],
    ['the host passes an approval port', true, 'this agent has no way to ask before it deletes'],
  ])('is not started when %s', async (_name, port, cause) => {
    const result = await launch({ agentId: 'aider', userMcp: true, waived: false, port });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining(cause) });
    expect(result.spawns).toBe(0);
  });

  it.each([false, true])('runs when the user waived the card, and says that nothing asks (port: %s)', async port => {
    const result = await launch({ agentId: 'aider', userMcp: true, waived: true, port });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
    expect(result.events).toContain('native_delete_approval_unsupported');
  });

  it('runs where no card is expected: no port and personal MCP servers off', async () => {
    const result = await launch({ agentId: 'aider', userMcp: false, waived: false });
    expect(result.outcome).toBeUndefined();
    expect(result.spawns).toBe(1);
  });

  it('does not start a one-shot OpenCode run that nothing would ask for', async () => {
    const result = await launch({ agentId: 'opencode', userMcp: true, waived: false });
    expect(result.outcome).toMatchObject({ message: expect.stringContaining('(DELETE_APPROVAL_UNAVAILABLE)') });
    expect(result.spawns).toBe(0);
  });
});
