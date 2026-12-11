import { getAgentDef } from '@jini-ai/agent-runtime';
import { expect, it, vi } from 'vitest';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import type { FailBeforeSpawn } from '../contracts.js';
import { prepareLaunchMcp } from '../launch-mcp.js';
import { boundMcpConfigFile, runtimeFixture } from './runtime-fixture.js';

it.each([false, true])('opts in the stdio MCP child through its private config (observed=%s)', async observed => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'stdio-trace' });
  const traceparent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
  if (observed) lifecycle.setActiveTraceparent?.({ runId: run.id, traceparent });
  const def = getAgentDef({ id: 'claude' })!;
  const resources = { preparedHttpMcp: null, preparedPersonalMcp: null };
  const { fileLock, writer } = runtimeFixture();
  const bridge = await prepareLaunchMcp({
    input: { runId: run.id, agentId: def.id, prompt: 'hi', cwd: '/fixture/project' }, def, resources,
    deps: {
      lifecycle, agentRuntime: { strategies: { for: () => ({ mcpBridgeMechanism: 'config-file', ...boundMcpConfigFile() }) } },
      hostEnv: {}, logger: { warn: vi.fn() }, fileLock, writer,
      mcpJsonInjection: { command: 'node', daemonUrl: 'http://daemon.invalid', credential: () => 'run-bearer' },
      cleanupStagedFiles: async () => {}, failBeforeSpawn: async () => { throw new Error('unexpected launch refusal'); },
    },
  });
  expect(bridge?.kind).toBe('claude-mcp-json');
  if (bridge?.kind !== 'claude-mcp-json') throw new Error('expected a stdio MCP config');
  expect(bridge.serverEntry.env).toMatchObject({ JINI_DAEMON_TOKEN: 'run-bearer' });
  expect(bridge.serverEntry.env.TRACEPARENT).toBe(observed ? traceparent : undefined);
  await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
});

it('awaits staged-resource cleanup before reporting a safe personal MCP staging failure', async () => {
  const def = getAgentDef({ id: 'claude' })!;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'personal-mcp-stage-failure' });
  const input = { runId: run.id, agentId: def.id, prompt: 'hi', cwd: '/fixture/project' };
  const { fileLock, writer } = runtimeFixture();
  const resources = { preparedHttpMcp: null, preparedPersonalMcp: null };
  const personalServers = { personal: { command: 'fixture-tool' } };
  const stage = vi.fn(async () => { throw new Error('private config path'); });
  const mcpConfigFile = { ...boundMcpConfigFile().mcpConfigFile!, personal: { read: async () => personalServers, stage } };
  const effects: string[] = [];
  const failure = new Error('launch refused');
  const failBeforeSpawn = vi.fn<FailBeforeSpawn>(async () => { effects.push('fail'); throw failure; });
  const cleanupStagedFiles = async () => { await Promise.resolve(); effects.push('cleanup'); };

  await expect(prepareLaunchMcp({ input, def, resources, deps: {
    agentRuntime: { strategies: { for: () => ({ mcpConfigFile }) } }, lifecycle, hostEnv: {}, logger: { warn: vi.fn() },
    fileLock, writer, mcpJsonInjection: undefined, cleanupStagedFiles, failBeforeSpawn,
  } })).rejects.toBe(failure);
  expect(stage).toHaveBeenCalledExactlyOnceWith({ cwd: input.cwd, personalServers }, {});
  expect(effects).toEqual(['cleanup', 'fail']);
  expect(failBeforeSpawn).toHaveBeenCalledExactlyOnceWith({ runId: run.id, code: 'AGENT_SPAWN_FAILED',
    message: 'AgentExecutor: could not create a private MCP file for the selected personal servers.',
  });
  expect(resources).toEqual({ preparedHttpMcp: null, preparedPersonalMcp: null });
});
