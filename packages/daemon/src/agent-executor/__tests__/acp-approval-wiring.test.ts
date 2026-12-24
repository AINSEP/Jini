import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { expect, it } from 'vitest';
import { createAgentExecutor } from '../index.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureLaunchModel, fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

const definition: RuntimeAgentDef = { ...fixtureModelDiscovery, id: 'antigravity', name: 'Fixture CLI', bin: 'fixture',
  versionArgs: [], fallbackModels: [], streamFormat: 'acp-json-rpc', buildArgs: () => [], supportsNativeToolAccess: true };

it.each([
  { id: 'antigravity', expected: true },
  { id: 'other-cli', expected: undefined },
])('hands the ACP approval rule of $id to its session', async ({ id, expected }) => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  const def = { ...definition, id };
  const seen: unknown[] = [];
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: (() => { queueMicrotask(() => child.emit('spawn')); return child as unknown as ChildProcess; }) as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fixture', pathResolvedPath: '/fixture', configuredOverridePath: null,
      launchPath: '/fixture', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, resolveModelForLaunch: fixtureLaunchModel, attachAcpSession: (_required, optional) => {
        seen.push(optional?.approvalsNeedCliParity);
        return { getDurableSessionId: () => null, completedSuccessfully: () => true, abort() {} };
      } }) });
  const { run } = await lifecycle.start({ contextRef: 'approval-wiring' });
  await executor.run({ runId: run.id, agentId: def.id, cwd: '/fixture', prompt: 'Hello' });
  child.emit('close', 0, null);
  await lifecycle.waitForTerminal({ runId: run.id });

  expect(seen).toEqual([expected]);
});
