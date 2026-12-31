import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { expect, it } from 'vitest';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createAgentExecutor } from '../index.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

it.each(['admission', 'staging', 'spawn', 'acp', 'pi'] as const)('preserves %s evidence through the saved end', async stage => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'startup' });
  const cause = Object.assign(new Error('cannot start'), { code: 'START_UNAVAILABLE', status: 503 });
  const fail = () => { throw cause; };
  const def: RuntimeAgentDef = {
    ...fixtureModelDiscovery, id: 'fixture', name: 'Fixture', bin: 'fixture', versionArgs: [], fallbackModels: [],
    streamFormat: stage === 'acp' ? 'acp-json-rpc' : stage === 'pi' ? 'pi-rpc' : 'claude-stream-json',
    promptViaStdin: true, buildArgs: () => [],
  };
  const agentRuntime = agentRuntimeFixture({
    getAgentDef: () => def,
    resolveAgentLaunch: stage === 'admission' ? fail : () => ({
      selectedPath: 'fixture', pathResolvedPath: 'fixture', configuredOverridePath: null, launchPath: 'fixture',
      launchKind: 'selected', childPathPrepend: [], diagnostic: null,
    }),
    ...(stage === 'staging' ? { preparePromptFileForAgent: fail } : {}),
    ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env,
    attachAcpSession: fail, attachPiRpcSession: fail,
  });
  const spawn = (() => {
    if (stage === 'spawn') fail();
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      stderr: new PassThrough(), exitCode: null, signalCode: null });
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as typeof nodeSpawn;
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }), agentRuntime });
  const rejection = await executor.run({ runId: run.id, agentId: def.id, cwd: tmpdir(), prompt: 'hello' }).catch(error => error);
  expect.soft(rejection?.cause).toBe(cause);
  const terminal = await lifecycle.waitForTerminal({ runId: run.id }, { signal: AbortSignal.timeout(1500) });
  expect.soft(terminal).toMatchObject({ failure: { code: cause.code, status: 503 } });
  const saved: unknown[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => {
    if (event.kind === 'error' || event.kind === 'end') saved.push(event.payload.failure);
  } });
  expect(saved).toEqual([expect.objectContaining({ code: cause.code, status: 503 }), expect.objectContaining({ code: cause.code, status: 503 })]);
});
