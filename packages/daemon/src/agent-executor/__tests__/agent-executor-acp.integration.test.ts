import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureDef, fixtureLaunch, streamedText } from './acp-subprocess-fixture.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle, type RunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../../index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload, RunProtocolEvent } from '@jini-ai/protocol';
import { nodeRuntime, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

/** Parses the fixture's ` MCP:[...]` echo of the `mcpServers` its `session/new` actually received. */
function echoedMcpServers(text: string): unknown[] {
  const marker = text.indexOf(' MCP:');
  if (marker < 0) return [];
  return JSON.parse(text.slice(marker + ' MCP:'.length)) as unknown[];
}

describe('AgentExecutor — ACP subprocess integration', () => {
  it('retains a completed write before the redacted child-exit failure and terminal outcome', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'jini-acp-write-'));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({}, { failAfterWrite: true });
    const executor = createAgentExecutor({
      lifecycle, hostEnv: process.env, runtime: nodeRuntime(),
      agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixtureLaunch,
        applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }),
    }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: async () => ({ outcome: 'selected', optionId: 'allow' }) });
    const { run } = await lifecycle.start({ contextRef: 'acp-write-exit' });
    await executor.run({ runId: run.id, agentId: def.id, prompt: 'write fixture output', cwd });
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(await readFile(join(cwd, 'fixture-output.txt'), 'utf8')).toBe('write succeeded');
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: event => { events.push(event); } });
    const relevant = events.filter(event => event.kind === 'end' || (event.kind === 'error' && event.payload.cause)
      || (event.kind === 'agent' && event.payload.type === 'tool_result' && event.payload.toolUseId === 'fixture-call'));
    expect(relevant).toMatchObject([
      { kind: 'agent', payload: { type: 'tool_result', toolUseId: 'fixture-call', isError: false } },
      { kind: 'error', payload: { cause: { kind: 'process_exit', stage: 'child_close', code: 23, signal: null } } },
      { kind: 'end', payload: { status: 'failed', code: 23, signal: null } },
    ]);
  });

  it('warns once per durable ACP session, not on every turn', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({ resumesSessionViaAcpLoad: true }, { supportsLoad: true });
    const executor = createAgentExecutor({ lifecycle, hostEnv: process.env, runtime: nodeRuntime(),
      agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixtureLaunch, applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }),
    }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: async () => ({ outcome: 'selected', optionId: 'allow' }) });

    const runTurn = async (resumeSessionId?: string) => {
      const { run } = await lifecycle.start({ contextRef: 'acp-fixture' });
      await executor.run({ runId: run.id, agentId: def.id, prompt: 'say hello', cwd: process.cwd() }, {
        ...(resumeSessionId ? { resumeSessionId } : {}), model: 'fixture-model',
      });
      expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
      const notices: string[] = [];
      await lifecycle.stream({ runId: run.id, onEvent: event => {
        if (event.kind !== 'agent') return;
        const payload = event.payload as RunAgentPayload;
        if (payload.type === 'status' && payload.label === 'model_selection_unapplied' && payload.detail) notices.push(payload.detail);
      } });
      return notices;
    };
    const warning = 'This agent does not support changing models. Using its default model.';
    expect(await runTurn()).toEqual([warning]);
    expect(await runTurn('fixture-session')).toEqual([]);
    expect(await runTurn('other-session')).toEqual([warning]);
    expect(await runTurn('other-session')).toEqual([]);
  });

  it('delivers full history when an ACP agent withdraws restore support', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({ resumesSessionViaAcpLoad: true }, { echoPrompt: true });
    const executor = createAgentExecutor({ lifecycle, hostEnv: process.env, runtime: nodeRuntime(),
      agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixtureLaunch, applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }),
    }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: async () => ({ outcome: 'selected', optionId: 'allow' }) });
    const { run } = await lifecycle.start({ contextRef: 'acp-fixture' });
    const coldStartContext = 'User: what is my codeword?\nAssistant: Fern.\nUser: say it again';
    await executor.run({ runId: run.id, agentId: def.id, prompt: 'say it again', cwd: process.cwd() }, {
      resumeSessionId: 'saved-session', coldStartContext,
    });
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(await streamedText(lifecycle, run.id)).toBe(coldStartContext);
  });

  it('drives a real ACP child through audited permission, prompt streaming, and a successful lifecycle', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const onPermissionRequest = vi.fn(async (request) => {
      expect(request).toMatchObject({
        sessionId: 'fixture-session',
        toolCall: { toolCallId: 'fixture-call', title: 'write fixture output' },
        options: [
          { optionId: 'reject', kind: 'reject_once' },
          { optionId: 'allow', kind: 'allow_once' },
        ],
      });
      return { outcome: 'selected' as const, optionId: 'allow' };
    });
    const executor = createAgentExecutor({ lifecycle, hostEnv: process.env, runtime: nodeRuntime(), agentRuntime: agentRuntimeFixture({ getAgentDef: ({ id: agentId }) => (agentId === 'acp-fixture' ? fixtureDef() : null), resolveAgentLaunch: fixtureLaunch, applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }) }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: onPermissionRequest });
    const { run } = await lifecycle.start({ contextRef: 'acp-fixture' });

    await executor.run({ runId: run.id, agentId: 'acp-fixture', prompt: 'say hello', cwd: process.cwd() });
    const terminal = await lifecycle.waitForTerminal({ runId: run.id });
    expect(terminal.state).toBe('succeeded');
    expect(onPermissionRequest).toHaveBeenCalledTimes(1);

    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: (event) => events.push(event) });
    const text = events
      .filter((event) => event.kind === 'agent')
      .map((event) => event.payload as RunAgentPayload)
      .filter((payload): payload is Extract<RunAgentPayload, { type: 'text_delta' }> => payload.type === 'text_delta')
      .map((payload) => payload.delta)
      .join('');
    // No MCP injection configured: the fixture's echo branch must not fire at all.
    expect(text).toBe('ACP fixture completed.');
    expect(events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'succeeded' } });
  });
});

/**
 * The `'acp-merge'` mechanism verified against a real spawned subprocess and the real
 * `attachAcpSession` transport — the closest analogue available here to the live smoke check that
 * confirmed the claude fix, without needing any vendor CLI or credentials. The fixture reports the
 * `mcpServers` its own `session/new` received, so these assert delivery from the *agent's* point of
 * view rather than from a stubbed attach call.
 */
describe("AgentExecutor — ACP subprocess integration: 'acp-merge' MCP bridge delivery", () => {
  function createExecutorFor(def: RuntimeAgentDef, lifecycle: RunLifecycle) {
    return createAgentExecutor({ lifecycle, hostEnv: process.env, runtime: nodeRuntime(), agentRuntime: agentRuntimeFixture({ getAgentDef: ({ id: agentId }) => (agentId === 'acp-fixture' ? def : null), resolveAgentLaunch: fixtureLaunch, applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }) }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: async () => ({ outcome: 'selected' as const, optionId: 'allow' }), mcpJsonInjection: {
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        daemonUrl: 'http://127.0.0.1:4242',
        messageRelay: true,
        credential: ({ runId }: { readonly runId: string }) => `token-for-${runId}`,
      } });
  }

  it('delivers the jini bridge server to a real ACP child, in the default array env format', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({ externalMcpInjection: 'acp-merge' });
    const executor = createExecutorFor(def, lifecycle);
    const { run } = await lifecycle.start({ contextRef: 'acp-fixture-mcp' });

    await executor.run({ runId: run.id, agentId: 'acp-fixture', prompt: 'say hello', cwd: process.cwd() });
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    expect(echoedMcpServers(await streamedText(lifecycle, run.id))).toEqual([
      {
        type: 'stdio',
        name: 'jini',
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: [
          { name: 'JINI_RUN_ID', value: run.id },
          { name: 'JINI_DAEMON_URL', value: 'http://127.0.0.1:4242' },
          { name: 'JINI_DAEMON_TOKEN', value: `token-for-${run.id}` },
          { name: 'JINI_MESSAGE_RELAY', value: '1' },
          { name: 'JINI_MESSAGE_RELAY_NONCE', value: expect.stringMatching(/^[a-f0-9]{48}$/u) },
        ],
      },
    ]);
  });

  // The one real per-vendor fork on this path (reasonix declares `acpMcpEnvFormat: 'map'`). The
  // executor emits env as a plain object precisely so `buildAcpSessionNewParams` can do this.
  it("honors a def's acpMcpEnvFormat: 'map' when shaping the delivered server env", async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({ externalMcpInjection: 'acp-merge', acpMcpEnvFormat: 'map' });
    const executor = createExecutorFor(def, lifecycle);
    const { run } = await lifecycle.start({ contextRef: 'acp-fixture-mcp-map' });

    await executor.run({ runId: run.id, agentId: 'acp-fixture', prompt: 'say hello', cwd: process.cwd() });
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    expect(echoedMcpServers(await streamedText(lifecycle, run.id))).toEqual([
      {
        type: 'stdio',
        name: 'jini',
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: {
          JINI_RUN_ID: run.id,
          JINI_DAEMON_URL: 'http://127.0.0.1:4242',
          JINI_DAEMON_TOKEN: `token-for-${run.id}`,
          JINI_MESSAGE_RELAY: '1',
          JINI_MESSAGE_RELAY_NONCE: expect.stringMatching(/^[a-f0-9]{48}$/u),
        },
      },
    ]);
  });

  // SEC: the bridge credential reaches the ACP agent over the JSON-RPC session, and from there into
  // the MCP child's environment. It must never appear in the ACP child's own process arguments.
  it('never puts the bridge credential in the spawned ACP child\'s process arguments', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = fixtureDef({ externalMcpInjection: 'acp-merge' });
    const spawnArgs: string[][] = [];
    const executor = createAgentExecutor({ lifecycle, hostEnv: process.env, runtime: nodeRuntime({ onSpawn: ({ args }) => { spawnArgs.push([...args]); } }), agentRuntime: agentRuntimeFixture({ getAgentDef: ({ id: agentId }) => (agentId === 'acp-fixture' ? def : null), resolveAgentLaunch: fixtureLaunch, applyAgentLaunchEnv: ({ env }) => env }, { env: process.env }) }, { readAgentBehavior: readWaivedDeleteCard, acpPermissionHandler: async () => ({ outcome: 'selected' as const, optionId: 'allow' }), mcpJsonInjection: {
        command: '/usr/bin/jini-mcp',
        daemonUrl: 'http://127.0.0.1:4242',
        credential: () => 'run-scoped-secret',
      } });
    const { run } = await lifecycle.start({ contextRef: 'acp-fixture-mcp-sec' });

    await executor.run({ runId: run.id, agentId: 'acp-fixture', prompt: 'say hello', cwd: process.cwd() });
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    expect(spawnArgs).toHaveLength(1);
    expect(JSON.stringify(spawnArgs[0])).not.toContain('run-scoped-secret');
    // …while still actually reaching the agent over the session.
    expect(JSON.stringify(echoedMcpServers(await streamedText(lifecycle, run.id)))).toContain('run-scoped-secret');
  });
});
