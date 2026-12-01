import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { getAgentDef, createAgentRuntimeState } from '@jini-ai/agent-runtime';
import {
  RuntimeSelectionError,
  type AgentLaunchResolution,
  type RuntimeAgentDef,
} from '@jini-ai/core/contracts/agents';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../../index.js';
import { prepareSystemPromptOverlayFileIfNeeded } from '../launch.js';
import { fixtureLaunchModel, fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

/**
 * @file The launch composition's own defaults and its staged-file cleanup, through the real
 * executor: the real launch resolver and PATH builder when a host injects none, a refused permission mode, and the system-prompt overlay file a failed
 * spawn must not leave behind.
 */

const scratch = mkdtempSync(join(tmpdir(), 'jini-launch-defaults-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: EventEmitter & { write: () => boolean; end: () => void };
  kill: () => boolean;
}

function createFakeChild(pid: number | undefined): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
  child.kill = () => true;
  return child;
}

function createDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
  return {
    ...fixtureModelDiscovery,
    id: 'jini-fake-agent', name: 'Fake Agent', bin: 'jini-fake-agent', versionArgs: ['--version'], fallbackModels: [],
    buildArgs: () => [], streamFormat: 'plain', promptViaStdin: true, promptInputFormat: 'text',
    ...overrides,
  };
}

const fixedLaunch = (): AgentLaunchResolution => ({
  selectedPath: '/fake/bin', pathResolvedPath: '/fake/bin', configuredOverridePath: null,
  launchPath: '/fake/bin', launchKind: 'selected', childPathPrepend: [], diagnostic: null,
});

it('uses the default bridge probe with the host spawn port and strips the run credential', async () => {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const child = createFakeChild(4396);
  const probe = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill: vi.fn(() => true) });
  const calls: SpawnRecord[] = [];
  const spawn = ((command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
    calls.push({ command, args, env: options.env });
    if (command === '/fake/bin') { queueMicrotask(() => child.emit('spawn')); return child; }
    if (command !== '/fixture/bridge') throw new Error(`Unexpected spawn: ${command}`);
    queueMicrotask(() => { probe.stderr.write('fixture bridge startup failed'); probe.emit('exit', 17, null); });
    return probe;
  }) as unknown as typeof nodeSpawn;
  const def = { ...getAgentDef({ id: 'claude' })!, ...fixtureModelDiscovery };
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/host/bin', HOME: '/host/home' },
    runtime: runtimeFixture({ spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def,
      resolveAgentLaunch: fixedLaunch, applyAgentLaunchEnv: ({ env }) => env,
      resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {} }),
  }, { mcpJsonInjection: { command: '/fixture/bridge', args: ['serve.js'], daemonUrl: 'http://daemon.invalid',
    credential: () => 'run-only-secret', readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    writeFile: async () => {}, removeFile: async () => {},
  } });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  try {
    const { run } = await lifecycle.start({ contextRef: 'default-bridge-probe' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hello', cwd: scratch });
    child.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'jini', status: 'failed' }] }) + '\n');
    child.emit('close', 1, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(calls.map(call => call.command)).toEqual(['/fake/bin', '/fixture/bridge']);
    expect(calls[1]!.args).toEqual(['serve.js']);
    expect(calls[1]!.env).toMatchObject({ PATH: '/host/bin', HOME: '/host/home', JINI_RUN_ID: 'bridge-probe', JINI_DAEMON_URL: 'http://daemon.invalid' });
    expect(calls[1]!.env).not.toHaveProperty('JINI_DAEMON_TOKEN');
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    expect(replay.kind).toBe('ok');
    if (replay.kind !== 'ok') throw new Error('missing probe failure events');
    const message = 'The assistant\'s tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them. Bridge exited with code 17: fixture bridge startup failed';
    expect(replay.entries.filter(entry => entry.event === 'error').map(entry => entry.data)).toEqual([{
      message,
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message,
        details: { exitCode: 17, signal: null, stderrTail: 'fixture bridge startup failed', elapsedMs: 0 } },
    }]);
    expect(probe.kill.mock.calls).toEqual([['SIGKILL']]);
  } finally { clock.mockRestore(); probe.stdin.destroy(); probe.stdout.destroy(); probe.stderr.destroy(); }
});

interface SpawnRecord { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }

/** A spawn that records what it was handed and starts `child` (or throws `throws`). */
function recordingSpawn(child: FakeChild, calls: SpawnRecord[], throws?: Error): typeof nodeSpawn {
  return ((command: string, _args: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
    calls.push({ command, args: _args, env: options.env });
    if (throws) throw throws;
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;
}

describe('launch defaults (no launch seams injected)', () => {
  it('resolves the agent on the host PATH and spawns it with node and its own directory first on PATH', async () => {
    const binDir = join(scratch, 'bin');
    mkdirSync(binDir, { recursive: true });
    const bin = join(binDir, 'jini-fake-agent');
    writeFileSync(bin, '#!/bin/sh\nexit 0\n');
    chmodSync(bin, 0o755);
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const child = createFakeChild(4300);
    const calls: SpawnRecord[] = [];
    const def = createDef();
    const hostEnv = { PATH: binDir, HOME: join(scratch, 'home') };
    const executor = createAgentExecutor({ lifecycle, hostEnv, runtime: runtimeFixture({ spawn: recordingSpawn(child, calls), listProcessSnapshots: async () => [], stopProcesses: async () => ({ alreadyStopped: true, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }) }), agentRuntime: agentRuntimeFixture({ runtimeState: createAgentRuntimeState({}), resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (id === def.id ? def : null), ensureAgentCapabilities: async () => {} }, { env: hostEnv }) });
    const { run } = await lifecycle.start({ contextRef: 'defaults' });
    await executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: scratch });

    expect(calls[0]?.command).toBe(bin);
    expect(String(calls[0]?.env.PATH).split(delimiter).slice(0, 2)).toEqual([dirname(process.execPath), binDir]);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });
});

it('refuses a permission mode other than restricted or bypass before anything is spawned', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const calls: SpawnRecord[] = [];
  const def = createDef();
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(createFakeChild(4301), calls) }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (id === def.id ? def : null), resolveAgentLaunch: fixedLaunch, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'mode' });
  // A JavaScript or wire caller is not held to the TypeScript union.
  const permissionMode = 'yolo' as unknown as 'bypass';
  await expect(executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: scratch }, { permissionMode }))
    .rejects.toMatchObject({ code: 'AGENT_PERMISSION_MODE_INVALID' });
  expect(calls).toEqual([]);
});

it('streams the typed native-policy failure once without spawning any CLI', async () => {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const calls: SpawnRecord[] = [];
  const def = createDef({ supportsNativeToolAccess: false });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(createFakeChild(4303), calls) }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def }) });
  const { run } = await lifecycle.start({ contextRef: 'native-policy' });
  await expect(executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: scratch }, { nativeToolAccess: false }))
    .rejects.toMatchObject({ code: 'NATIVE_TOOL_POLICY_UNSUPPORTED' });
  expect(calls).toEqual([]);
  const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
  expect(replay.kind).toBe('ok');
  if (replay.kind !== 'ok') throw new Error('missing launch events');
  const failures = replay.entries.filter(entry => entry.event === 'error');
  expect(failures).toHaveLength(1);
  expect(failures[0]!.data).toMatchObject({ error: { code: 'NATIVE_TOOL_POLICY_UNSUPPORTED' }, message: expect.stringContaining('choose another installed agent') });
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
});

it('a host-locked launch plan refuses before model resolution or process creation', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const def = createDef({ supportsNativeToolAccess: true });
  const spawn = vi.fn();
  const resolveModelForLaunch = vi.fn();
  const planRun = vi.fn(() => ({ verdict: 'SETUP' as const, reason: 'host_locked' as const }));
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }),
    agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, planRun, resolveModelForLaunch }) });
  const { run } = await lifecycle.start({ contextRef: 'host-locked' });
  await expect(executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: scratch }, { nativeToolAccess: true }))
    .rejects.toMatchObject({ code: 'NATIVE_TOOL_POLICY_UNSUPPORTED',
      message: 'Fake Agent needs your approval before it can use these tools: host_locked. Allow access for this agent or choose another installed agent.' });
  expect(planRun).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(resolveModelForLaunch).not.toHaveBeenCalled();
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
});

it.each(['missing-slot', 'missing-optional-hooks'] as const)('an unsupported filesystem runtime with %s preserves launch and cleans its temporary directory', async scenario => {
  const site = join(scratch, scenario);
  mkdirSync(site);
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = createFakeChild(4398);
  const calls: SpawnRecord[] = [];
  const buildArgs = vi.fn<RuntimeAgentDef['buildArgs']>(() => []);
  const def = createDef({ buildArgs });
  const supported = vi.fn();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const runtime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixedLaunch,
    resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: async () => false });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(child, calls) }),
    agentRuntime: { ...runtime, strategies: { for: () => scenario === 'missing-slot' ? {} : { filesystem: { supported } } } } });
  const { run } = await lifecycle.start({ contextRef: scenario });
  try {
    await executor.run({ runId: run.id, agentId: def.id, cwd: site, prompt: 'hello' }, { filesystemRoot: site });
    expect(calls).toHaveLength(1);
    const options = buildArgs.mock.calls[0]![1]!.options!;
    expect(options.filesystemRoot).toBeUndefined();
    expect(options.systemPromptOverlay).toContain('files and shell are not folder-limited for this agent');
    expect(warning.mock.calls).toEqual([['[agent-executor] files and shell are not folder-limited for this agent']]);
    expect(supported).not.toHaveBeenCalled();
    const directory = options.filesystemTempDir!;
    expect(existsSync(directory)).toBe(true);
    child.emit('close', 1, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(existsSync(directory)).toBe(false);
  } finally { warning.mockRestore(); }
});

it('an HTTP runtime without an inline-env merger preserves the host config and closes its endpoint', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = createFakeChild(4397);
  const calls: SpawnRecord[] = [];
  const close = vi.fn(async () => {});
  const def = createDef({ externalMcpInjection: 'opencode-env-content', mcpHttp: true });
  const runtime = agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixedLaunch,
    resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {} });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(child, calls) }),
    agentRuntime: { ...runtime, strategies: { for: () => ({
      mcpBridgeMechanism: 'env-content', mcpDelivery: { envContentVar: 'FIXTURE_CONFIG' },
    }) } } }, { mcpJsonInjection: { command: 'stdio', daemonUrl: 'http://daemon.invalid',
      prepareHttp: async () => ({ url: 'http://127.0.0.1:12345/mcp', token: 'endpoint-only', close }) } });
  const { run } = await lifecycle.start({ contextRef: 'no-inline-env-merger' });
  await executor.run({ runId: run.id, agentId: def.id, cwd: scratch, prompt: 'hello' }, {
    env: { PATH: '/bin', FIXTURE_CONFIG: 'host document' },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.env.FIXTURE_CONFIG).toBe('host document');
  expect(JSON.stringify(calls)).not.toContain('endpoint-only');
  child.emit('close', 1, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
  expect(close).toHaveBeenCalledExactlyOnceWith({});
});

it('removes the staged system-prompt overlay file when the spawn itself throws', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const calls: SpawnRecord[] = [];
  const def = createDef({ systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'FAKE_CONFIG_CONTENT' } });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(createFakeChild(4302), calls, new Error('spawn EACCES')) }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (id === def.id ? def : null), resolveAgentLaunch: fixedLaunch, applyAgentLaunchEnv: ({ env }) => env }) }, { promptAugmenter: { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt, systemOverlay: () => 'Answer briefly.' } });
  const { run } = await lifecycle.start({ contextRef: 'overlay' });
  await expect(executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: scratch }))
    .rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  const instructions = (JSON.parse(String(calls[0]?.env.FAKE_CONFIG_CONTENT)) as { instructions: string[] }).instructions;
  const overlayFile = instructions.at(-1)!;
  expect(basename(dirname(overlayFile))).toMatch(/^jini-system-prompt-overlay-/);
  expect(existsSync(dirname(overlayFile))).toBe(false);
});

function overlayLaunchFixture(required: {
  children: readonly FakeChild[];
}, { resolveModelForLaunch = fixtureLaunchModel }: { resolveModelForLaunch?: typeof fixtureLaunchModel } = {}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const calls: SpawnRecord[] = [];
  const def = createDef({ systemPromptDelivery: { strategy: 'env-var', varName: 'FAKE_SYSTEM_OVERLAY' } });
  const spawn = ((command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
    const child = required.children[calls.length];
    if (!child) throw new Error('Unexpected spawn');
    return recordingSpawn(child, calls)(command, args, options);
  }) as unknown as typeof nodeSpawn;
  const systemOverlay = vi.fn(() => 'Fallback instructions');
  const executor = createAgentExecutor({
    lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }),
    agentRuntime: agentRuntimeFixture({
      getAgentDef: () => def, resolveAgentLaunch: fixedLaunch, ensureAgentCapabilities: async () => {},
      applyAgentLaunchEnv: ({ env }) => env, resolveModelForLaunch,
    }),
  }, { promptAugmenter: { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt, systemOverlay } });
  return { lifecycle, executor, calls, systemOverlay, agentId: def.id };
}

function launchGate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { ready, open };
}

it('delivers separate per-run overlays when the second start overtakes the first', async () => {
  const children = [createFakeChild(4310), createFakeChild(4311)];
  const held = launchGate();
  const entered = launchGate();
  const resolveModelForLaunch = vi.fn(fixtureLaunchModel).mockImplementationOnce(async (required, optional) => {
    entered.open();
    await held.ready;
    return fixtureLaunchModel(required, optional);
  });
  const { lifecycle, executor, calls, systemOverlay, agentId } = overlayLaunchFixture({ children }, { resolveModelForLaunch });
  const first = await lifecycle.start({ contextRef: 'first' });
  const second = await lifecycle.start({ contextRef: 'second' });
  const firstStart = executor.run({ runId: first.run.id, agentId, prompt: 'one', cwd: scratch }, {
    env: { RUN_LABEL: 'first' }, systemPromptOverlay: 'First instructions',
  });
  try {
    await Promise.race([entered.ready, firstStart]);
    await executor.run({ runId: second.run.id, agentId, prompt: 'two', cwd: scratch }, {
      env: { RUN_LABEL: 'second' }, systemPromptOverlay: 'Second instructions',
    });
  } finally {
    held.open();
    try { await firstStart; } finally { for (const child of children) child.emit('close', 0, null); }
  }
  await Promise.all([first, second].map(({ run }) => lifecycle.waitForTerminal({ runId: run.id })));
  expect(calls.map(({ env }) => [env.RUN_LABEL, env.FAKE_SYSTEM_OVERLAY])).toEqual([
    ['second', 'Second instructions'], ['first', 'First instructions'],
  ]);
  expect(systemOverlay).not.toHaveBeenCalled();
});

it.each([
  { name: 'uses the augmenter if the per-run overlay is omitted', options: {}, expected: 'Fallback instructions', fallbackCalls: 1 },
  { name: 'suppresses the augmenter for an explicitly empty per-run overlay', options: { systemPromptOverlay: '' }, expected: undefined, fallbackCalls: 0 },
])('$name', async ({ options, expected, fallbackCalls }) => {
  const child = createFakeChild(4312);
  const { lifecycle, executor, calls, systemOverlay, agentId } = overlayLaunchFixture({ children: [child] });
  const { run } = await lifecycle.start({ contextRef: 'overlay-selection' });
  await executor.run({ runId: run.id, agentId, prompt: 'hello', cwd: scratch }, options);
  child.emit('close', 0, null);
  await lifecycle.waitForTerminal({ runId: run.id });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.env.FAKE_SYSTEM_OVERLAY).toBe(expected);
  expect(systemOverlay).toHaveBeenCalledTimes(fallbackCalls);
});

describe('prepareSystemPromptOverlayFileIfNeeded', () => {
  const def = createDef({ systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'FAKE_CONFIG_CONTENT' } });

  it('names the staging directory "run" when the run id has no usable characters', async () => {
    const prefixes: string[] = [];
    const staged = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: '', def, overlay: 'Be brief.' }, deps: {
      releaseStagedResources: async () => {}, failBeforeSpawn: async ({ message }) => { throw new Error(message); },
      mkdtemp: (prefix) => { prefixes.push(prefix); return mkdtemp(join(scratch, prefix)); },
    } });
    expect(prefixes).toEqual(['jini-system-prompt-overlay-run-']);
    expect(readdirSync(dirname(staged!.path))).toEqual(['overlay.md']);
    await staged!.cleanup();
    expect(existsSync(dirname(staged!.path))).toBe(false);
  });

  it('releases staged resources and fails before spawn when the directory cannot be created', async () => {
    const releaseStagedResources = vi.fn(async () => {});
    const failures: string[] = [];
    await expect(prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'r1', def, overlay: 'Be brief.' }, deps: {
      releaseStagedResources,
      failBeforeSpawn: async ({ code, message }) => { failures.push(`${code}: ${message}`); throw new Error(message); },
      mkdtemp: async () => { throw new Error('ENOSPC: no space left on device'); },
    } })).rejects.toThrow('could not stage a system-prompt overlay file');
    expect(releaseStagedResources).toHaveBeenCalledTimes(1);
    expect(failures).toEqual([
      'AGENT_SPAWN_FAILED: AgentExecutor: could not stage a system-prompt overlay file for agent "jini-fake-agent": ENOSPC: no space left on device',
    ]);
  });
});


describe('launch selection refuses before dispatch', () => {
  it.each([false, true])('shows validated selection refusals only (validated=%s)', async validated => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const def = createDef();
    const error = validated ? new RuntimeSelectionError("Unknown effort 'ultra'. Available effort levels: high.") : new Error('private provider detail');
    const select = vi.fn(async () => { throw error; });
    const spawn = vi.fn();
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixedLaunch, ensureAgentCapabilities: async () => {}, resolveModelForLaunch: select }) });
    const { run } = await lifecycle.start({ contextRef: 'selection' });
    const result = executor.run({ runId: run.id, agentId: def.id, cwd: scratch, prompt: 'hello' }, { reasoning: 'ultra' });
    await expect(result).rejects.toThrow(validated ? 'Available effort levels: high' : 'choose a concrete model and supported effort');
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ effort: 'ultra' }));
    expect(spawn).not.toHaveBeenCalled();
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    const events: unknown[] = [];
    const subscription = await lifecycle.stream({ runId: run.id, onEvent: event => { events.push(event); } });
    if (subscription.kind === 'ok') subscription.unsubscribe();
    expect(JSON.stringify(events)).not.toContain('private provider detail');
  });
});


it('required HTTP failure reports the transport policy and never falls back or mints a stdio credential', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const def = createDef({ ...getAgentDef({ id: 'opencode' })!, ...fixtureModelDiscovery });
  const spawn = vi.fn();
  const credential = vi.fn(() => 'private-stdio-token');
  const prepareHttp = vi.fn(async () => { throw new Error('private listener failure'); });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixedLaunch, resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {} }) }, { mcpJsonInjection: { command: 'stdio-bridge', daemonUrl: 'http://daemon.invalid', credential, prepareHttp, httpPolicy: 'required' } });
  const { run } = await lifecycle.start({ contextRef: 'required-http' });
  await expect(executor.run({ runId: run.id, agentId: def.id, cwd: scratch, prompt: 'hello' }, { permissionMode: 'bypass' }))
    .rejects.toThrow('requires an HTTP tool connection');
  expect(spawn).not.toHaveBeenCalled();
  expect(credential).not.toHaveBeenCalled();
  expect(prepareHttp).toHaveBeenCalledOnce();
  expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
});

it('a refused Claude start stages no scratch config dir, so no copied login is left behind', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const def = createDef({ ...getAgentDef({ id: 'claude' })!, ...fixtureModelDiscovery });
  const mkdtemp = vi.fn(async ({ prefix }: { prefix: string }) => join(scratch, `${prefix}fixture`));
  const spawn = vi.fn();
  const prepareHttp = vi.fn(async () => { throw new Error('private listener failure'); });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: fixedLaunch, resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {} }) }, {
    claudeConfigDirIsolationEnabled: true, claudeConfigDirIsolation: { mkdtemp },
    mcpJsonInjection: { command: 'stdio-bridge', daemonUrl: 'http://daemon.invalid', prepareHttp, httpPolicy: 'required' },
  });
  const { run } = await lifecycle.start({ contextRef: 'refused-claude' });
  await expect(executor.run({ runId: run.id, agentId: def.id, cwd: scratch, prompt: 'hello' }, { permissionMode: 'bypass' }))
    .rejects.toThrow('requires an HTTP tool connection');
  expect(mkdtemp).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it.each(['complete', 'manifest', 'oversized', 'staging-failure', 'subagents-denied', 'adapter-no-hook', 'unsupported-subagents', 'no-context'] as const)('declared child-hook launch: %s', async scenario => {
  const site = join(scratch, scenario);
  mkdirSync(site);
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = createFakeChild(4399);
  const calls: SpawnRecord[] = [];
  const context = { ids: scenario === 'manifest' ? Array.from({ length: 120 }, (_, i) => `approved-plugin-${i}-${'x'.repeat(32)}`) : ['approved-plugin'], instructions: scenario === 'oversized' ? 'x'.repeat(2000) : 'Call load_agent_plugin for every parent plugin; honor approvals.' };
  const def = createDef({ ...getAgentDef({ id: 'claude' })!, ...fixtureModelDiscovery, mcpIsolation: { perRun: 'fixture@2026-11-05' },
    id: scenario === 'adapter-no-hook' ? 'claude' : 'hook-fixture', subagentStartHook: scenario !== 'adapter-no-hook', supportsSubagents: scenario !== 'unsupported-subagents' });
  let directory = '';
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: recordingSpawn(child, calls) }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ ...fixedLaunch(), launchPath: process.execPath }), resolveModelForLaunch: fixtureLaunchModel, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: async () => true }) }, { promptAugmenter: { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt, systemOverlay: () => {
      directory = join(site, '.agent-runtime', readdirSync(join(site, '.agent-runtime')).find(name => name.startsWith('tmp-'))!);
      if (scenario === 'staging-failure') writeFileSync(join(directory, 'subagent-start.json'), 'reserved');
      return 'FULL_OVERLAY_AND_SKILL_TEXT';
    } } });
  const { run } = await lifecycle.start({ contextRef: scenario });
  const launch = executor.run({ runId: run.id, agentId: def.id, prompt: 'hello', cwd: site }, {
    filesystemRoot: site, nativeToolAccess: true, nativeCapabilities: { subagents: scenario !== 'subagents-denied' }, permissionMode: 'bypass',
    ...(scenario === 'no-context' ? {} : { subagentStartContext: context }),
    settings: JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'stop-hook' }] }] } }),
  });
  try {
    if (scenario === 'oversized' || scenario === 'staging-failure') {
      await expect(launch).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
      expect(calls).toEqual([]);
    } else {
      await launch;
      const args = calls[0]!.args;
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
      expect(settings.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'stop-hook' }] }]);
      const staged = scenario === 'complete' || scenario === 'manifest';
      expect(existsSync(join(directory, 'subagent-start.json'))).toBe(staged);
      if (staged) {
        expect(settings.hooks.SubagentStart).toHaveLength(1);
        const output = readFileSync(join(directory, 'subagent-start.json'), 'utf8');
        expect(output).toContain(context.instructions);
        if (scenario === 'manifest') expect(JSON.parse(readFileSync(join(directory, 'subagent-plugin-ids.json'), 'utf8'))).toEqual(context.ids);
        else expect(output).toContain('approved-plugin');
        expect(output).not.toContain('FULL_OVERLAY_AND_SKILL_TEXT');
      }
      else expect(settings.hooks.SubagentStart).toBeUndefined();
    }
  } finally {
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  }
  await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
});
