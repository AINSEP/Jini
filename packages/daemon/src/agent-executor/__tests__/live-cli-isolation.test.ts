import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import type { AgentRuntimePort } from '../../ports/agent-runtime.js';
import { createAgentExecutor } from '../index.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

const targets = [
  { agentId: 'amp', envKey: 'AMP_SETTINGS_FILE' },
  { agentId: 'pi', envKey: 'PI_CODING_AGENT_DIR' },
  { agentId: 'reasonix', envKey: 'REASONIX_HOME' },
] as const;

function liveTransportFixture(home: string, cliIsolation: 'app' | 'inherit-user') {
  const child = Object.assign(new EventEmitter(), {
    pid: 101, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const launches: { cwd: string | URL | undefined; env: NodeJS.ProcessEnv | undefined; args: readonly string[] }[] = [];
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const attachAcpSession = vi.fn<AgentRuntimePort['sessions']['attachAcp']>(({ send }, options) => {
    send({ event: 'agent', payload: { type: 'text_delta', delta: 'done' } });
    options?.live?.onTurnEnd('fixture-session');
    return { completedSuccessfully: () => true, getDurableSessionId: () => 'fixture-session', abort() {} };
  });
  const attachPiRpcSession = vi.fn<AgentRuntimePort['sessions']['attachPiRpc']>(({ send }, options) => {
    send({ event: 'agent', payload: { type: 'text_delta', delta: 'done' } });
    options?.live?.onTurnEnd();
    return { hasFatalError: () => false, abort() {} };
  });
  const runtime = runtimeFixture({ spawn: (_command, args, options) => {
    launches.push({ args, cwd: options?.cwd, env: options?.env });
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  } });
  const agentRuntime = agentRuntimeFixture({
    resolveModelForLaunch: fixtureLaunchModel, attachAcpSession, attachPiRpcSession,
    ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env,
    resolveAgentLaunch: () => ({
      selectedPath: '/fake/cli', launchPath: '/fake/cli', pathResolvedPath: '/fake/cli',
      configuredOverridePath: null, launchKind: 'selected', childPathPrepend: [], diagnostic: null,
    }),
  });
  const executor = createAgentExecutor({ lifecycle, runtime, agentRuntime, hostEnv: { HOME: home } },
    { readAgentBehavior: readWaivedDeleteCard, ...(cliIsolation === 'app' ? { cliIsolation } : {}), liveChats: {} });
  return { lifecycle, executor, child, launches, attachAcpSession, attachPiRpcSession };
}

function expectIsolatedLaunch({ launch, cliIsolation, envKey }: {
  launch: ReturnType<typeof liveTransportFixture>['launches'][number];
  cliIsolation: 'app' | 'inherit-user'; envKey: string;
}) {
  const config = launch.env?.[envKey] ?? '';
  expect(launch.cwd).toMatch(/jini-cli-app-.*workspace$/);
  expect(/jini-cli-app-/.test(config)).toBe(cliIsolation === 'app');
}

function cleanupAppWorkspace(cwd: string | URL | undefined) {
  // A failed assertion must never turn the unisolated HOME into a cleanup target.
  if (typeof cwd !== 'string' || basename(cwd) !== 'workspace') return;
  const root = dirname(cwd);
  if (dirname(root) === tmpdir() && basename(root).startsWith('jini-cli-app-')) return rm(root, { force: true, recursive: true });
}

it.each(targets.flatMap(target => (['app', 'inherit-user'] as const).map(cliIsolation => ({ ...target, cliIsolation }))))(
  'scopes $agentId warm launches in $cliIsolation mode across two turns', async ({ agentId, envKey, cliIsolation }) => {
    const home = await mkdtemp(join(tmpdir(), 'jini-live-home-'));
    const fixture = liveTransportFixture(home, cliIsolation);
    const { lifecycle, executor, child, launches, attachAcpSession, attachPiRpcSession } = fixture;
    try {
      for (const prompt of ['first', 'second']) {
        const { run } = await lifecycle.start({ contextRef: 'live-isolation' }, { agentId });
        await executor.run({ runId: run.id, agentId, cwd: home, prompt }, {
          liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' },
        });
        // The stdio transport finishes from the CLI result frame; the RPC fixtures finish via their live callback.
        if (agentId === 'amp') {
          child.stdout.write('{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}\n');
          child.stdout.write('{"type":"result","stop_reason":"end_turn"}\n');
        }
        expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
      }
      expect(launches).toHaveLength(1);
      const launch = launches[0]!;
      expectIsolatedLaunch({ launch, cliIsolation, envKey });
      if (agentId === 'amp') expect(launch.args).toContain('--stream-json-input');
      if (agentId === 'pi') expect(attachPiRpcSession.mock.calls.map(p => Boolean(p[1]?.live))).toEqual([true, true]);
      if (agentId === 'reasonix') expect(attachAcpSession.mock.calls.map(p => Boolean(p[1]?.live))).toEqual([true, true]);
    } finally {
      await executor.closeLiveChats?.({ shutdown: true });
      await cleanupAppWorkspace(launches[0]?.cwd);
      await rm(home, { force: true, recursive: true });
    }
  },
);
