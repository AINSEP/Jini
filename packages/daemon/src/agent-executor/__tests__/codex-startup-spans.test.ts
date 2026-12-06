import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { expect, it } from 'vitest';
import { createAgentExecutor } from '../index.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';

function launchFixture() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  const def = { ...getAgentDef({ id: 'codex' })!, ...fixtureModelDiscovery };
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const launch = { selectedPath: '/private/bin', pathResolvedPath: '/private/bin', configuredOverridePath: null,
    launchPath: '/private/bin', launchKind: 'selected' as const, childPathPrepend: [], diagnostic: null };
  const runtime = runtimeFixture({ spawn: () => { queueMicrotask(() => child.emit('spawn')); return child as unknown as ChildProcess; } });
  const agentRuntime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {} });
  return { child, def, lifecycle, runtime, agentRuntime };
}

it('emits ordered monotonic startup spans without model, path, bearer or output content', async () => {
  const { child, def, lifecycle, runtime, agentRuntime } = launchFixture();
  let now = 40;
  const spans: unknown[] = [];
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: { CODEX_HOME: '/private/home' } }, {
    startupNowMs: () => now++, startupSpanSink: span => spans.push(span),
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
    'process.spawn:start', 'process.spawn:end', 'stream.first-stdout:point', 'stream.thread-started:point',
    'stream.first-tool:point', 'stream.first-text:point', 'stream.turn-completed:point', 'run.complete:point',
  ];
  expect(spans).toEqual(order.map((entry, i) => {
    const [name, phase] = entry.split(':');
    return { runId: run.id, name, phase, elapsedMs: i + 1 };
  }));
});
