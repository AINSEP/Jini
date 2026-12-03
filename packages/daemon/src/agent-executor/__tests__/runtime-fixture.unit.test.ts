import { expect, it, vi } from 'vitest';
import type { AgentRuntimePort } from '../../ports/agent-runtime.js';
import { selectAgentExecutorHostEnv } from '../launch-admission.js';
import { createDef } from './r8a-rig.js';
import { agentRuntimeFixture, boundInstructionsDocument, boundMcpBridge, boundMcpConfigFile, runtimeFixture } from './runtime-fixture.js';

it('the default process fixture reports an empty process table and an already-stopped process set', async () => {
  const { processes } = runtimeFixture();
  expect(await processes.listProcessSnapshots()).toEqual([]);
  expect(await processes.stopProcesses({ pids: [7001, null, undefined] })).toEqual({
    alreadyStopped: true, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [],
  });
  expect(await processes.waitForProcessExit({ pid: 7001 }, { timeoutMs: 1 })).toBe(true);
  expect(await processes.listProcessSnapshots()).toEqual([]);
});

it.each([
  { names: ['HOST_FIXTURE_ROOT'], expected: { HOST_FIXTURE_ROOT: '/fixture/root' } },
  { names: [], expected: {} },
])('uses the scripted host environment names $names without widening the allowlist', ({ names, expected }) => {
  const runtime = agentRuntimeFixture({ hostEnvNames: names }, { env: {} });
  expect(runtime.launch.hostEnvNames()).toEqual(names);
  expect(selectAgentExecutorHostEnv({ env: { HOST_FIXTURE_ROOT: '/fixture/root', PRIVATE_TOKEN: 'do-not-copy' },
    hostEnvNames: runtime.launch.hostEnvNames() })).toEqual(expected);
});

it('routes run planning to the scripted planner with the complete policy', () => {
  const planRun = vi.fn<AgentRuntimePort['launch']['planRun']>(() => ({ verdict: 'ASK', keys: ['shell'], why: 'isolation_blocked' }));
  const runtime = agentRuntimeFixture({ planRun }, { env: {} });
  const input: Parameters<AgentRuntimePort['launch']['planRun']>[0] = {
    def: createDef(), policy: { nativeToolAccess: false },
  };
  expect(runtime.launch.planRun(input)).toEqual({ verdict: 'ASK', keys: ['shell'], why: 'isolation_blocked' });
  expect(planRun.mock.calls).toEqual([[input]]);
});

it('omits config, permission and instructions slots for definitions that do not declare them', () => {
  expect(boundMcpConfigFile({ externalMcpInjection: 'acp-merge' })).toStrictEqual({});
  expect(boundMcpBridge({ id: 'fixture-no-permissions', externalMcpInjection: 'acp-merge' })).toStrictEqual({});
  expect(boundInstructionsDocument({ systemPromptDelivery: { strategy: 'env-var', varName: 'FIXTURE_SYSTEM' } })).toStrictEqual({});
});
