import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { expect, it } from 'vitest';
import { createAgentExecutor } from '../index.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

function setup() {
  let now = 0;
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const launchPath = '/fixture/opencode';
  const runtime = runtimeFixture({ spawn: () => {
    queueMicrotask(() => { now += 5; child.emit('spawn'); });
    return child as unknown as ChildProcess;
  } });
  const agentRuntime = agentRuntimeFixture({
    getAgentDef: () => getAgentDef({ id: 'opencode' }),
    resolveAgentLaunch: () => ({ selectedPath: launchPath, pathResolvedPath: launchPath, configuredOverridePath: null,
      launchPath, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    ensureAgentCapabilities: async () => {},
    resolveModelForLaunch: async (required) => { now += 20; return fixtureLaunchModel(required); },
  });
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: {} }, { readAgentBehavior: readWaivedDeleteCard, startupNowMs: () => now });
  return { lifecycle, executor, eventLog, child, advance(ms: number) { now += ms; } };
}

const text = { type: 'text', part: { text: 'first answer' } };
const tool = { type: 'tool_use', part: { tool: 'read', callID: 'call-1', state: { status: 'completed', input: {}, output: 'file' } } };

it.each([['text', text], ['tool call', tool]] as const)('records ordered, once-only startup timings for first OpenCode %s output', async (_label, firstOutput) => {
  const { lifecycle, executor, eventLog, child, advance } = setup();
  const { run } = await lifecycle.start({ contextRef: 'startup' });
  await executor.run({ runId: run.id, agentId: 'opencode', cwd: '/fixture', prompt: 'hello' });
  advance(15);
  child.stdout.write('{"type":"step_start","sessionID":"fixture-session"}\n');
  advance(20);
  const firstFrame = JSON.stringify(firstOutput);
  child.stdout.write(firstFrame.slice(0, 10));
  advance(10);
  child.stdout.write(firstFrame.slice(10) + '\n');
  advance(5);
  child.stdout.write(JSON.stringify(text) + '\n' + JSON.stringify(tool) + '\n');
  child.emit('close', 0, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
  if (replay.kind !== 'ok') throw new Error('Expected startup timings in run replay');
  expect(replay.entries.filter(entry => entry.event === 'startup-timing').map(entry => entry.data)).toEqual([
    { name: 'run.start', phase: 'point', elapsedMs: 0 },
    { name: 'model.discovery', phase: 'start', elapsedMs: 0 },
    { name: 'model.discovery', phase: 'end', elapsedMs: 20 },
    { name: 'process.spawn', phase: 'start', elapsedMs: 20 },
    { name: 'process.spawn', phase: 'end', elapsedMs: 25 },
    { name: 'stream.provider-wait', phase: 'start', elapsedMs: 25 },
    { name: 'stream.cli-startup', phase: 'start', elapsedMs: 25 },
    { name: 'stream.first-stdout', phase: 'point', elapsedMs: 40 },
    { name: 'stream.cli-startup', phase: 'end', elapsedMs: 40 },
    { name: 'stream.model-wait', phase: 'start', elapsedMs: 40 },
    { name: 'stream.first-provider-output', phase: 'point', elapsedMs: 70 },
    { name: firstOutput === text ? 'stream.first-text' : 'stream.first-tool', phase: 'point', elapsedMs: 70 },
    { name: 'stream.model-wait', phase: 'end', elapsedMs: 70 },
    { name: 'stream.provider-wait', phase: 'end', elapsedMs: 70 },
    { name: firstOutput === text ? 'stream.first-tool' : 'stream.first-text', phase: 'point', elapsedMs: 75 },
    { name: 'stream.terminal-missing', phase: 'point', elapsedMs: 75 },
  ]);
});

it('records skipped discovery for CLI parity and no provider output for a session-only stream', async () => {
  const { lifecycle, executor, eventLog, child, advance } = setup();
  const { run } = await lifecycle.start({ contextRef: 'startup' });
  await executor.run({ runId: run.id, agentId: 'opencode', cwd: '/fixture', prompt: 'hello' }, {
    model: 'default', cliParity: true, permissionMode: 'bypass',
  });
  advance(15);
  child.stdout.write('{"type":"step_start","sessionID":"fixture-session"}\n');
  child.emit('close', 0, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
  const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
  if (replay.kind !== 'ok') throw new Error('Expected startup timings in run replay');
  expect(replay.entries.filter(entry => entry.event === 'error').map(entry => entry.data))
    .toMatchObject([{ message: 'OpenCode returned no assistant text or tool activity. Please retry.' }]);
  expect(replay.entries.filter(entry => entry.event === 'startup-timing').map(entry => entry.data)).toEqual([
    { name: 'run.start', phase: 'point', elapsedMs: 0 },
    { name: 'model.discovery-skipped', phase: 'point', elapsedMs: 0 },
    { name: 'process.spawn', phase: 'start', elapsedMs: 0 },
    { name: 'process.spawn', phase: 'end', elapsedMs: 5 },
    { name: 'stream.provider-wait', phase: 'start', elapsedMs: 5 },
    { name: 'stream.cli-startup', phase: 'start', elapsedMs: 5 },
    { name: 'stream.first-stdout', phase: 'point', elapsedMs: 20 },
    { name: 'stream.cli-startup', phase: 'end', elapsedMs: 20 },
    { name: 'stream.model-wait', phase: 'start', elapsedMs: 20 },
    { name: 'stream.model-wait', phase: 'end', elapsedMs: 20 },
    { name: 'stream.provider-wait', phase: 'end', elapsedMs: 20 },
    { name: 'stream.terminal-missing', phase: 'point', elapsedMs: 20 },
  ]);
});
