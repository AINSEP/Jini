import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { createAgentRuntimeBindings, createNativeAgentRuntime, getAgentDef } from '@jini-ai/agent-runtime';
import { expect, it, onTestFinished } from 'vitest';
import { createAgentExecutor } from '../index.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { agentRuntimeFixture, fixturePersonalApproval, runtimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

function launchFixture() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  const def = { ...getAgentDef({ id: 'codex' })!, ...fixtureModelDiscovery };
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const launch = { selectedPath: '/private/bin', pathResolvedPath: '/private/bin', configuredOverridePath: null,
    launchPath: '/private/bin', launchKind: 'selected' as const, childPathPrepend: [], diagnostic: null };
  const runtime = runtimeFixture({ spawn: () => { queueMicrotask(() => child.emit('spawn')); return child as unknown as ChildProcess; } });
  const agentRuntime = agentRuntimeFixture({ oneShotPersonalTools: true, getAgentDef: () => def, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {} });
  return { child, def, eventLog, lifecycle, runtime, agentRuntime };
}

it('leaves malformed personal Codex TOML out of the spawn-failure event', async () => {
  const { def, eventLog, lifecycle, agentRuntime } = launchFixture();
  const root = await mkdtemp(join(tmpdir(), 'jini-invalid-codex-config-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const hostEnv = { CODEX_HOME: join(root, 'home') };
  const native = createNativeAgentRuntime({ env: hostEnv }, { codex: { profileState: { directory: join(root, 'profile') } } });
  const { strategies } = createAgentRuntimeBindings({ runtime: native });
  const canary = 'fixture-only-secret-canary';
  const executor = createAgentExecutor({ lifecycle, hostEnv, runtime: runtimeFixture(), agentRuntime: { ...agentRuntime, strategies } }, {
    cliIsolation: 'inherit-user',
    mcpJsonInjection: { command: 'bridge', daemonUrl: 'http://127.0.0.1:4000', credential: () => 'fixture-bearer',
      readFile: async () => `model = = ${canary}`, writeFile: async () => { throw new Error('Unexpected config write'); },
    },
  });
  const { run } = await lifecycle.start({ contextRef: 'invalid-config' });
  await expect(executor.run({ runId: run.id, agentId: def.id, cwd: '/private/workspace', prompt: 'hello' }, {
    nativeToolAccess: true, nativeCapabilities: { userMcp: true, userSettings: true },
  })).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
  if (replay.kind !== 'ok') throw new Error('Expected the spawn-failure event');
  const failure = replay.entries.find(entry => entry.event === 'error');
  expect(JSON.stringify(failure)).not.toContain(canary);
  expect(failure?.data).toMatchObject({ error: {
    code: 'AGENT_SPAWN_FAILED',
    message: 'AgentExecutor: could not stage a CODEX_HOME for agent "codex": Fix the invalid TOML in your Codex config.toml before launching this profile.',
  } });
});

it('emits ordered monotonic startup spans without model, path, bearer or output content', async () => {
  const { child, def, lifecycle, runtime, agentRuntime } = launchFixture();
  let now = 40;
  const spans: unknown[] = [];
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: { CODEX_HOME: '/private/home' } }, {
    readAgentBehavior: readWaivedDeleteCard, personalToolApproval: fixturePersonalApproval, startupNowMs: () => now++, startupSpanSink: span => spans.push(span),
    mcpJsonInjection: { command: 'bridge', daemonUrl: 'http://127.0.0.1:4000', credential: () => 'private-bearer',
      mkdtemp: async () => '/private/scratch', readFile: async () => '', writeFile: async () => {},
      linkSessionStore: async () => {}, removeDir: async () => {},
    },
  });
  const { run } = await lifecycle.start({ contextRef: 'startup' });
  await executor.run({ runId: run.id, agentId: def.id, cwd: '/private/workspace', prompt: 'private prompt' });
  const frames = [
    { type: 'thread.started', thread_id: 'private thread' },
    { type: 'item.started', item: { type: 'mcp_tool_call', id: 'tool-1', tool: 'private tool' } },
    { type: 'item.completed', item: { type: 'agent_message', id: 'msg-1', text: 'private output' } },
    { type: 'item.completed', item: { type: 'agent_message', id: 'msg-2', text: 'more private output' } },
    { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 5 } },
  ];
  child.stdout.write(frames.map(frame => JSON.stringify(frame)).join('\n') + '\n');
  child.emit('close', 0, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  const order = [
    'run.start:point', 'model.discovery:start', 'model.discovery:end', 'home.config-validate:start',
    'home.config-validate:end', 'home.create:start', 'home.create:end', 'home.config-write:start',
    'home.config-write:end', 'home.state-links:start', 'home.state-links:end',
    'process.spawn:start', 'process.spawn:end', 'stream.provider-wait:start',
    'stream.cli-startup:start', 'stream.first-stdout:point', 'stream.cli-startup:end', 'stream.model-wait:start', 'stream.thread-started:point',
    'stream.first-tool:point', 'stream.model-wait:end', 'stream.provider-wait:end', 'stream.first-text:point', 'stream.turn-completed:point', 'run.complete:point',
  ];
  expect(spans).toEqual(order.map((entry, i) => {
    const [name, phase] = entry.split(':');
    return { runId: run.id, name, phase, elapsedMs: i + 1 };
  }));
});

it('reports missing terminal evidence separately from a normal process exit', async () => {
  const { child, def, lifecycle, runtime, agentRuntime } = launchFixture();
  const marks: string[] = [];
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: {} }, {
    readAgentBehavior: readWaivedDeleteCard, personalToolApproval: fixturePersonalApproval, startupSpanSink: ({ name, phase }) => marks.push(`${name}:${phase}`),
  });
  const { run } = await lifecycle.start({ contextRef: 'startup-no-turn-end' });
  await executor.run({ runId: run.id, agentId: def.id, cwd: '/private/workspace', prompt: 'hello' });
  child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', id: 'msg', text: 'partial reply' } }) + '\n');
  child.emit('close', 0, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  expect(marks.slice(-8)).toEqual([
    'stream.first-stdout:point', 'stream.cli-startup:end', 'stream.model-wait:start', 'stream.first-text:point',
    'stream.model-wait:end', 'stream.provider-wait:end',
    'stream.terminal-missing:point', 'run.complete:point',
  ]);
});
