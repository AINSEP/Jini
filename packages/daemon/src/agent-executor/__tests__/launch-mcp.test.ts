import { getAgentDef } from '@jini-ai/agent-runtime';
import { expect, it, vi } from 'vitest';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import type { FailBeforeSpawn } from '../contracts.js';
import { prepareLaunchMcp } from '../launch-mcp.js';
import { boundMcpConfigFile, runtimeFixture } from './runtime-fixture.js';

it('awaits staged-resource cleanup before reporting a safe personal MCP staging failure', async () => {
  const def = getAgentDef({ id: 'claude' })!;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'personal-mcp-stage-failure' });
  const input = { runId: run.id, agentId: def.id, prompt: 'hi', cwd: '/fixture/project' };
  const { fileLock, writer } = runtimeFixture();
  const resources = { preparedHttpMcp: null, preparedPersonalMcp: null };
  const personalServers = { personal: { command: 'fixture-tool' } };
  const cause = new Error('private config path');
  const stage = vi.fn(async () => { throw cause; });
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
  expect(failBeforeSpawn).toHaveBeenCalledExactlyOnceWith({ runId: run.id, code: 'AGENT_SPAWN_FAILED', cause,
    message: 'AgentExecutor: could not create a private MCP file for the selected personal servers.',
  });
  expect(resources).toEqual({ preparedHttpMcp: null, preparedPersonalMcp: null });
});
