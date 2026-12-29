import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { readFile, access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAgentExecutor } from '../index.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureLaunchModel, fixtureModelDiscovery } from './model-discovery-fixture.js';
import { parse } from 'smol-toml';
import { fixturePersonalApproval, runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

/** Runs the real executor and vendor argv/config writers with only process launch replaced.
 * Packaged CLI consumption remains a cloud gate; this fixture makes no version claim. */
async function launch(vendor: 'claude' | 'codex' | 'opencode', failHttp = false, failure?: 'sync-spawn' | 'async-spawn' | 'invocation', locked?: { resume: boolean }, cliIsolation?: 'app') {
  const root = locked ? await mkdtemp(join(tmpdir(), 'jini-codex-http-test-')) : undefined;
  if (root) onTestFinished(() => rm(root, { recursive: true, force: true }));
  const hostEnv = root ? { CODEX_HOME: join(root, 'native') } : {};
  const codexSessionStoreDir = root ? join(root, 'private') : undefined;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const fakeChild = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, signalCode: null, pid: 56789, killed: false, kill: vi.fn(() => true) });
  const child = fakeChild();
  // Stands in for a Codex without app-server: it exits on the first request, so the executor must fall back to exec.
  const refused = fakeChild();
  const appServerRequests: string[] = [];
  refused.stdin.on('data', data => {
    appServerRequests.push((JSON.parse(String(data)) as { method: string }).method);
    queueMicrotask(() => { refused.exitCode = 2; refused.emit('close', 2, null); });
  });
  const definition: RuntimeAgentDef & { mcpHttp: boolean } = { ...getAgentDef({ id: vendor })!, ...fixtureModelDiscovery, mcpHttp: true };
  const endpointClose = vi.fn(async () => {});
  const prepareHttp = vi.fn(async () => {
    if (failHttp) throw new Error('listener did not bind');
    return { url: 'http://127.0.0.1:12345/mcp', token: 'endpoint-only', close: endpointClose };
  });
  const mint = vi.fn(() => 'callback-only');
  const probe = vi.fn(async () => ({ ok: true as const, exitCode: 0, signal: null, stderrTail: '', elapsedMs: 1 }));
  let argv: readonly string[] = [];
  let environment: NodeJS.ProcessEnv = {};
  let config = '';
  const spawn = vi.fn((_command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
    argv = args; environment = options.env;
    if (failure === 'sync-spawn') throw new Error('spawn failed');
    const spawned = args[0] === 'app-server' ? refused : child;
    queueMicrotask(() => failure === 'async-spawn' ? spawned.emit('error', new Error('spawn failed')) : spawned.emit('spawn'));
    return spawned as unknown as ChildProcess;
  });
  const executor = createAgentExecutor({ lifecycle, hostEnv, runtime: runtimeFixture({ ...(failure === 'invocation' ? { platform: 'win32' as const } : {}), spawn: spawn as unknown as typeof nodeSpawn, listProcessSnapshots: async () => [], stopProcesses: async () => ({ alreadyStopped: false, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }) }), agentRuntime: agentRuntimeFixture({ oneShotPersonalTools: true, getAgentDef: () => definition, resolveAgentLaunch: () => ({ selectedPath: '/fixture', pathResolvedPath: '/fixture', configuredOverridePath: null,
      launchPath: failure === 'invocation' ? 'C:\\fixture\\agent.cmd' : '/fixture', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, resolveModelForLaunch: fixtureLaunchModel }, { env: hostEnv, codexSessionStoreDir }) }, { ...(cliIsolation ? { cliIsolation } : {}), readAgentBehavior: readWaivedDeleteCard, personalToolApproval: fixturePersonalApproval, probeMcpBridge: probe, mcpJsonInjection: { command: 'node', args: ['serve.js'], daemonUrl: 'http://daemon.invalid', credential: mint, prepareHttp,
      ...(locked ? { toolApprovalOwner: 'host' as const } : {}),
      readFile: async () => '', writeFile: async ({ content }) => { config = content; },
      mkdtemp: async () => '/fixture-codex-home', removeDir: async () => {}, linkSessionStore: async () => {},
      removeFile: async () => {},
    } });
  const { run } = await lifecycle.start({ contextRef: 'http-launch' });
  const runError: unknown = await executor.run({ runId: run.id, agentId: vendor, cwd: '/fixture', prompt: 'Hello' }, {
    permissionMode: 'bypass',
    // On the pinned win32 `.cmd` shim an argument with a line break is refused by the command planner.
    ...(failure === 'invocation' ? { model: 'bad\nmodel' } : {}),
    ...(locked?.resume ? { liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' } } : {}),
    ...(locked ? { nativeToolAccess: false, resumeSessionId: locked.resume ? 'session-fixture' : null,
      // A staged config cannot isolate Codex's plugin/App MCP sources; approve that independent
      // dimension while keeping the native shell/file policy and host tool approval restricted.
      nativeCapabilities: { shell: false, fileWrite: false, userMcp: true, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false },
    } : {}),
  }).then(() => undefined, error => error);
  if (!failure) expect(runError).toBeUndefined();
  return { runError, child, lifecycle, runId: run.id, prepareHttp, mint, spawn, probe, endpointClose, appServerRequests, argv, environment, config, codexSessionStoreDir,
    finish: async () => { child.emit('close', 1, null); await lifecycle.waitForTerminal({ runId: run.id }); } };
}

it.each([
  { stdio: false, resume: false }, { stdio: false, resume: true },
  { stdio: true, resume: false }, { stdio: true, resume: true },
])('host approval survives restricted Codex launch: %j', async ({ stdio, resume }) => {
  const f = await launch('codex', stdio, undefined, { resume });
  try {
    const servers = parse(f.config).mcp_servers as Record<string, Record<string, unknown>>;
    expect(servers.jini!.default_tools_approval_mode).toBe('approve');
    expect(servers.jini).toHaveProperty(stdio ? 'command' : 'url');
    // A resume spawns twice (app-server, then the exec fallback). Every process must be restricted.
    for (const [, args, options] of f.spawn.mock.calls) {
      expect(args).toContain('sandbox_mode="read-only"');
      expect(args).toContain('approval_policy="never"');
      expect(args).toContain('features.shell_tool=false');
      expect(args).toContain('features.apply_patch_freeform=false');
      expect(args).toContain('web_search="disabled"');
      expect(args).toContain(`sqlite_home=${JSON.stringify(join(f.codexSessionStoreDir!, 'sqlite'))}`);
      expect(options.env.CODEX_HOME).toContain(join(f.codexSessionStoreDir!, 'run-homes'));
    }
    expect(f.argv.includes('resume')).toBe(resume);
    const launches = f.spawn.mock.calls.map(([, args]) => args[1] === 'resume' ? 'exec resume' : args[0]);
    expect(launches).toEqual(resume ? ['app-server', 'exec resume'] : ['exec']);
    expect(f.appServerRequests).toEqual(resume ? ['initialize'] : []);
    expect(f.argv.includes('session-fixture')).toBe(resume);
  } finally { await f.finish(); }
});

it.each([
  { vendor: 'claude', isolation: undefined }, { vendor: 'claude', isolation: 'app' },
  { vendor: 'codex', isolation: undefined }, { vendor: 'opencode', isolation: undefined },
] as const)('HTTP $vendor launch ($isolation) contains no serve child configuration', async ({ vendor, isolation }) => {
  const f = await launch(vendor, false, undefined, undefined, isolation);
  let claudePath: string | undefined;
  try {
    const pathIndex = f.argv.indexOf('--mcp-config');
    if (vendor === 'claude') {
      claudePath = f.argv[pathIndex + 1];
      // owner decision 2026-11-30: the HTTP bridge augments personal servers by default.
      // App mode keeps strict MCP.
      expect(f.argv.includes('--strict-mcp-config')).toBe(isolation === 'app');
      expect(await readFile(claudePath!, 'utf8')).toContain('Bearer endpoint-only');
    }
    if (vendor === 'codex') {
      expect(f.environment.CODEX_HOME).toBe('/fixture-codex-home');
      expect(f.config).toContain('url = "http://127.0.0.1:12345/mcp"');
      expect(f.config).toContain('tool_timeout_sec = 400');
    }
    if (vendor === 'opencode') {
      expect(JSON.parse(f.environment.OPENCODE_CONFIG_CONTENT!).mcp.jini).toEqual({ type: 'remote', url: 'http://127.0.0.1:12345/mcp', headers: { Authorization: 'Bearer endpoint-only' } });
    }
    expect(JSON.stringify([f.argv, f.environment, f.config])).not.toContain('serve.js');
    expect(JSON.stringify(f.argv)).not.toContain('endpoint-only');
    expect(f.mint).not.toHaveBeenCalled();
    expect(f.prepareHttp).toHaveBeenCalledTimes(1);
    expect(f.spawn).toHaveBeenCalledTimes(1);
  } finally { await f.finish(); }
  expect(f.endpointClose).toHaveBeenCalledTimes(1);
  if (claudePath) await expect(access(claudePath)).rejects.toMatchObject({ code: 'ENOENT' });
});


it('prelaunch HTTP failure selects stdio once through the real executor', async () => {
  const f = await launch('opencode', true);
  try {
    expect(JSON.parse(f.environment.OPENCODE_CONFIG_CONTENT!).mcp.jini.type).toBe('local');
    expect(f.environment.OPENCODE_CONFIG_CONTENT).toContain('serve.js');
    expect(f.mint).toHaveBeenCalledTimes(1);
    expect(f.prepareHttp).toHaveBeenCalledTimes(1);
    expect(f.spawn).toHaveBeenCalledTimes(1);
  } finally { await f.finish(); }
});

it('postlaunch failure never respawns or replays and HTTP diagnostics never spawn stdio', async () => {
  const f = await launch('claude');
  try {
    f.child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'jini', status: 'failed' }] }) + '\n'));
    await vi.waitFor(() => expect(f.lifecycle.get({ runId: f.runId })).resolves.toMatchObject({ state: 'running' }));
  } finally { await f.finish(); }
  expect(f.probe).not.toHaveBeenCalled();
  expect(f.spawn).toHaveBeenCalledTimes(1);
  expect(f.prepareHttp).toHaveBeenCalledTimes(1);
  const events: unknown[] = [];
  const stream = await f.lifecycle.stream({ runId: f.runId, onEvent: event => events.push(event) });
  if (stream.kind === 'ok') stream.unsubscribe();
  expect(JSON.stringify(events)).toContain('MCP_BRIDGE_UNAVAILABLE');
});

it.each(['sync-spawn', 'async-spawn', 'invocation'] as const)('launch failure releases HTTP credentials and endpoint: %s', async failure => {
  const f = await launch('claude', false, failure);
  expect(f.runError).toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  expect(f.endpointClose).toHaveBeenCalledTimes(1);
  expect(f.prepareHttp).toHaveBeenCalledTimes(1);
  expect(f.probe).not.toHaveBeenCalled();
  expect((await f.lifecycle.get({ runId: f.runId }))?.state).toBe('failed');
});
