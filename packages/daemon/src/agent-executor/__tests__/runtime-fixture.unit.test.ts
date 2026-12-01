import { expect, it } from 'vitest';
import { createAgentRuntimeState } from '@jini-ai/agent-runtime';
import { fakeAgentDef } from '../../ports/__tests__/agent-runtime-port.fake.js';
import { agentRuntimeFixture, runtimeFixture, boundMcpConfigFile, boundMcpBridge, boundEnvContent, boundInstructionsDocument } from './runtime-fixture.js';

it('the default runtime models an empty, already-stopped process table on Linux', async () => {
  const runtime = runtimeFixture();
  expect(runtime.commandShell).toEqual({ platform: 'linux', fallbackComSpec: undefined });
  await expect(runtime.processes.listProcessSnapshots()).resolves.toEqual([]);
  await expect(runtime.processes.stopProcesses({ pids: [5, null, undefined] })).resolves.toEqual({
    alreadyStopped: true, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [],
  });
  await expect(runtime.processes.waitForProcessExit({ pid: 5 })).resolves.toBe(true);
  expect(runtime.log).toEqual([]);
});

it('scripted definitions preserve identity without binding and normalize an absent lookup to null', () => {
  const def = fakeAgentDef({ id: 'fixture-agent' });
  const runtime = agentRuntimeFixture({ codexDisablePlugins: false, getAgentDef: ({ id }) => id === def.id ? def : undefined }, { env: {} });
  expect(runtime.defs.get({ id: def.id })).toBe(def);
  expect(runtime.defs.get({ id: 'missing' })).toBeNull();
  const bound = agentRuntimeFixture({ runtimeState: createAgentRuntimeState({}), getAgentDef: () => undefined }, { env: {} });
  expect(bound.defs.get({ id: 'missing' })).toBeNull();
});

it('a scripted host environment allowlist overrides native names, including an intentionally empty list', () => {
  expect(agentRuntimeFixture({ hostEnvNames: ['HOST_RUNTIME_HOME', 'RESOURCE_ROOT'] }, { env: {} }).launch.hostEnvNames())
    .toEqual(['HOST_RUNTIME_HOME', 'RESOURCE_ROOT']);
  expect(agentRuntimeFixture({ hostEnvNames: [] }, { env: {} }).launch.hostEnvNames()).toEqual([]);
});

it('a live allowlist script falls back to an empty list when the scripted override is withdrawn', () => {
  const script: { hostEnvNames?: readonly string[] } = { hostEnvNames: ['HOST_RUNTIME_HOME'] };
  const runtime = agentRuntimeFixture(script, { env: {} });
  expect(runtime.launch.hostEnvNames()).toEqual(['HOST_RUNTIME_HOME']);
  delete script.hostEnvNames;
  expect(runtime.launch.hostEnvNames()).toEqual([]);
});

it('unbound delivery strategies omit optional config, environment and instruction documents', () => {
  expect(boundMcpConfigFile({})).toEqual({});
  expect(boundMcpBridge({ id: 'unbound' })).toEqual({});
  expect(boundEnvContent({})).toEqual({});
  expect(boundInstructionsDocument({})).toEqual({});
});
