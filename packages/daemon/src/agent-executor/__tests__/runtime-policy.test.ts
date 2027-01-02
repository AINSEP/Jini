/** Real executor/definition/session wiring with fake child processes; no subprocess or module mocks. */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentRuntimeState, getAgentDef } from '@jini-ai/agent-runtime';
import { type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createAgentExecutor } from '../index.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import type { McpJsonInjectionOptions } from '../index.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  signals: string[] = [];
  kill(signal: string) { this.killed = true; this.signals.push(signal); return true; }
}
afterEach(() => { vi.useRealTimers(); });

/** Run through real launch composition and native protocol attachment with only OS effects replaced. */
async function startFixture(
  { agentId, hostEnv }: { agentId: 'codex' | 'pi' | 'claude' | 'antigravity' | 'opencode'; hostEnv: NodeJS.ProcessEnv },
  policies: { cliIsolation?: 'app' | 'inherit-user'; codexDisablePlugins?: boolean; piGracefulShutdownMs?: number; mcpJsonInjection?: McpJsonInjectionOptions; bufferedStdoutMaxBytes?: number } = {},
  runPolicy: { nativeToolAccess?: boolean; nativeCapabilities?: Partial<import('@jini-ai/core/contracts/agents').NativeCapabilities>; cliParity?: boolean; permissionMode?: 'bypass' | 'restricted' } = {},
) {
  const { codexDisablePlugins, piGracefulShutdownMs, ...executorPolicies } = policies;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = new FakeChild();
  const calls: { args: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
  // Before the production Codex claim, this fixture supplied its own:
  // Claude carries its own verified claim; Codex stands in for a host-verified one.
  // Both runtimes now use their production claims so launch also tests their verifiers.
  const def: RuntimeAgentDef = { ...getAgentDef({ id: agentId })!, ...fixtureModelDiscovery };
  const executor = createAgentExecutor({ lifecycle, hostEnv: hostEnv, runtime: runtimeFixture({ spawn: ((_command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ args, env: options.env });
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveAgentLaunch: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli',
      configuredOverridePath: null, launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, codexDisablePlugins, piGracefulShutdownMs }, { env: hostEnv }) }, { readAgentBehavior: readWaivedDeleteCard, ...executorPolicies });
  const { run } = await lifecycle.start({ contextRef: 'host-policy' });
  await executor.run({ runId: run.id, agentId, prompt: 'question', cwd: '/missing-fixture-workspace' }, runPolicy);
  return { child, calls, lifecycle, runId: run.id };
}

it('carries the native-tool grant through real executor composition to Codex create argv', async () => {
  // Personal MCP ON, the local-host default: unset now asks first under a per-run claim (2026-12-10).
  const granted = await startFixture({ agentId: 'codex', hostEnv: { PATH: '/fake/bin' } }, {}, { nativeToolAccess: true, nativeCapabilities: { userMcp: true } });
  const locked = await startFixture({ agentId: 'codex', hostEnv: { PATH: '/fake/bin' } }, { mcpJsonInjection: fakeBridgeStaging }, { nativeToolAccess: false });
  try {
    expect(granted.calls[0]!.args).not.toContain('features.shell_tool=false');
    expect(locked.calls[0]!.args).toContain('features.shell_tool=false');
    expect(locked.calls[0]!.args).toContain('sandbox_mode="read-only"');
    expect(locked.calls[0]!.env?.CODEX_HOME).toMatch(/^\/fake-tmp\/jini-codex-home-/);
  } finally { granted.child.emit('close', 0, null); locked.child.emit('close', 0, null); }
});

it.each([false])('fails before spawn when an adapter cannot enforce/audit nativeToolAccess=%s', async nativeToolAccess => {
  await expect(startFixture({ agentId: 'pi', hostEnv: {} }, {}, { nativeToolAccess })).rejects.toMatchObject({ code: 'NATIVE_TOOL_APPROVAL_REQUIRED' });
});

it('runs an unsupported native adapter once the requested switches are allowed', async () => {
  const run = await startFixture({ agentId: 'pi', hostEnv: {} }, {}, { nativeToolAccess: true });
  try { expect(run.calls).toHaveLength(1); }
  finally { run.child.emit('close', 0, null); }
});

it('threads individual permissions through the real executor to CLI argv', async () => {
  const baseline = await startFixture({ agentId: 'claude', hostEnv: {} }, { cliIsolation: 'inherit-user' }, { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass', nativeCapabilities: { userMcp: true } });
  const restricted = await startFixture({ agentId: 'claude', hostEnv: {} }, { cliIsolation: 'inherit-user' }, { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass',
    nativeCapabilities: { shell: false, subagents: false, userMcp: false } });
  try {
    for (const flag of ['Bash', 'Agent', '--strict-mcp-config']) {
      expect(baseline.calls[0]!.args).not.toContain(flag);
      expect(restricted.calls[0]!.args).toContain(flag);
    }
  } finally { baseline.child.emit('close', 0, null); restricted.child.emit('close', 0, null); }
});

it('refuses to ignore individual restrictions on an unsupported CLI even in parity mode', async () => {
  await expect(startFixture({ agentId: 'pi', hostEnv: {} }, {}, { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass',
    nativeCapabilities: { shell: false } })).rejects.toMatchObject({ code: 'NATIVE_TOOL_APPROVAL_REQUIRED' });
});

// Owner 2026-10-26: admin chat on Gemini (antigravity) failed every run with "This CLI has no
// native-tool policy and audit adapter", because the host's default has personal MCP OFF and agy
// cannot keep it off. Interim decision B (2026-10-27): keep refusing, but say which CLI and which
// switch, and what to do.
// The interim 2026-10-27 refusal is superseded by the owner’s 2026-10-29 decision:
// agy cannot enforce run-scoped limits, so every assistant user gets an unrestricted run.
// Superseded 2026-11-05: no silent full-access grant; obtain owner consent before launch.
const hostDefaultCapabilities = { shell: true, fileWrite: true, userMcp: false, subagents: true,
  userSettings: true, web: true, workflows: true, loginEnvironment: true };
const parityRun = { nativeToolAccess: true, cliParity: true, permissionMode: 'bypass' } as const;

it.each(['shell', 'fileWrite', 'userMcp', 'subagents', 'userSettings', 'web', 'workflows', 'loginEnvironment'] as const)(
  'requires consent instead of overriding the %s limit', async key => {
    await expect(startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, {
      nativeToolAccess: false, cliParity: false, permissionMode: 'restricted',
      nativeCapabilities: { ...hostDefaultCapabilities, [key]: false },
    })).rejects.toMatchObject({ code: 'NATIVE_TOOL_APPROVAL_REQUIRED', message: expect.stringContaining(key), details: { keys: expect.arrayContaining([key]) } });
  });

// A run that names no permission mode gets all its tools; a limit still has to be asked for.
it.each([
  ['names no permission mode', {}, true],
  ['asks for restricted', { permissionMode: 'restricted' }, false],
] as const)('standalone Antigravity access when the run %s', async (_name, runPolicy, fullAccess) => {
  const run = await startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, runPolicy);
  try { expect(run.calls[0]!.args.includes('--dangerously-skip-permissions')).toBe(fullAccess); }
  finally { run.child.emit('close', 0, null); }
});

it('keeps the existing refusal for other unsupported CLIs', async () => {
  await expect(startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, { ...parityRun, nativeCapabilities: hostDefaultCapabilities }))
    .rejects.toMatchObject({ code: 'NATIVE_TOOL_APPROVAL_REQUIRED',
      message: expect.stringContaining('userMcp') });
});

it.each(Object.keys(hostDefaultCapabilities))('runs OpenCode without a private folder with only %s OFF', async key => {
  const home = mkdtempSync(join(tmpdir(), 'opencode-limits-'));
  mkdirSync(join(home, '.config/opencode'), { recursive: true });
  writeFileSync(join(home, '.config/opencode/opencode.json'), JSON.stringify({ mcp: { notes: { type: 'remote', url: 'https://notes.test' } } }));
  const run = await startFixture({ agentId: 'opencode', hostEnv: { HOME: home } }, {},
    { ...parityRun, nativeCapabilities: { ...hostDefaultCapabilities, userMcp: true, [key]: false } });
  try {
    const config = JSON.parse(run.calls[0]!.env!.OPENCODE_CONFIG_CONTENT ?? '{}') as { permission?: Record<string, string>; mcp?: Record<string, unknown> };
    const denied = Object.entries(config.permission ?? {}).filter(([, action]) => action === 'deny').map(([rule]) => rule);
    expect(denied.length > 0).toBe(!['userMcp', 'loginEnvironment'].includes(key));
    expect(config.mcp?.notes).toEqual(key === 'userMcp' ? { enabled: false } : undefined);
    run.child.emit('close', 0, null);
    await run.lifecycle.waitForTerminal({ runId: run.runId });
    const events: unknown[] = [];
    await run.lifecycle.stream({ runId: run.runId, onEvent: event => events.push(event) });
    expect(JSON.stringify(events).includes('native_capability_limit_partial')).toBe(key === 'userSettings');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

/** The host's MCP bridge staging with every effect faked: Codex can only turn personal MCP off by
 *  staging a run-scoped CODEX_HOME, and a host always delivers its bridge that way. */
const fakeBridgeStaging: McpJsonInjectionOptions = {
  command: 'host-bridge', daemonUrl: 'http://site', linkSessionStore: async () => {}, removeDir: async () => {},
  mkdtemp: async ({ prefix }) => `/fake-tmp/${prefix}x`, writeFile: async () => {},
  readFile: async ({ path }) => { throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' }); },
};

it.each(['claude', 'codex'] as const)('still runs %s with personal MCP OFF', async agentId => {
  const policies = agentId === 'codex' ? { mcpJsonInjection: fakeBridgeStaging } : {};
  const run = await startFixture({ agentId, hostEnv: {} }, policies, { ...parityRun, nativeCapabilities: hostDefaultCapabilities });
  try { expect(run.calls).toHaveLength(1); } finally { run.child.emit('close', 0, null); }
});

// Option N (2026-10-27): no `codex mcp list` preflight. Listing configured servers can't vouch for
// servers Codex adds at runtime, and a second process can drift from the exec it guards.
it('runs Codex with personal MCP OFF as a single exec on the staged home', async () => {
  const run = await startFixture({ agentId: 'codex', hostEnv: {} }, { mcpJsonInjection: fakeBridgeStaging },
    { ...parityRun, nativeCapabilities: hostDefaultCapabilities });
  try {
    expect(run.calls.map(call => call.args[0])).toEqual(['exec']);
    expect(run.calls[0]!.env?.CODEX_HOME).toMatch(/^\/fake-tmp\/jini-codex-home-/);
  } finally { run.child.emit('close', 0, null); }
});

it('runs Antigravity after explicit personal MCP consent', async () => {
  const run = await startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, { ...parityRun,
    nativeCapabilities: { ...hostDefaultCapabilities, userMcp: true } });
  try {
    expect(run.calls[0]!.args).toContain('--dangerously-skip-permissions');
    expect(run.calls[0]!.args.at(-2)).toBe('-p');
  } finally { run.child.emit('close', 0, null); }
});

it('publishes Antigravity native shell receipts through the real executor lifecycle', async () => {
  const run = await startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, { ...parityRun,
    nativeCapabilities: { ...hostDefaultCapabilities, userMcp: true } });
  const events: unknown[] = [];
  const subscription = await run.lifecycle.stream({ runId: run.runId, onEvent: event => events.push(event) });
  expect(subscription.kind).toBe('ok');
  try {
    expect(run.calls[0]!.args).toContain('stream-json');
    run.child.stdout.write(JSON.stringify({ event: 'step_update', step_update: {
      conversation_id: 'agy', step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'echo receipt' }, output: 'receipt' },
    } }) + '\n');
    // Buffered stdout is intentionally held until close to retain sign-in URL redaction.
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'agent', payload: expect.objectContaining({ type: 'tool_use' }) }));
    run.child.emit('close', 0, null);
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'agent', payload:
      expect.objectContaining({ type: 'tool_use', name: 'Bash', input: { command: 'echo receipt' } }) })));
  } finally { if (subscription.kind === 'ok') subscription.unsubscribe(); }
});

it('redacts buffered Antigravity JSON sign-in errors before any lifecycle event', async () => {
  const run = await startFixture({ agentId: 'antigravity', hostEnv: {} }, {}, { ...parityRun, nativeCapabilities: { userMcp: true } });
  const events: unknown[] = [];
  await run.lifecycle.stream({ runId: run.runId, onEvent: event => events.push(event) });
  const wire = JSON.stringify({ event: 'result', result: { status: 'ERROR', error:
    'Sign in at https://accounts.google.com/o/oauth2/auth?client_id=secret&redirect_uri=private' } }) + '\n';
  run.child.stdout.write(wire.slice(0, 85));
  run.child.stdout.write(wire.slice(85));
  expect(JSON.stringify(events)).not.toContain('client_id');
  run.child.emit('close', 0, null);
  expect((await run.lifecycle.waitForTerminal({ runId: run.runId })).state).toBe('failed');
  expect(JSON.stringify(events)).not.toContain('client_id');
  expect(JSON.stringify(events)).not.toContain('private');
  expect(JSON.stringify(events)).toContain('[redacted sign-in URL]');
});

it('fails closed when buffered structured audit output is truncated', async () => {
  const run = await startFixture({ agentId: 'antigravity', hostEnv: {} }, { bufferedStdoutMaxBytes: 100 }, { ...parityRun, nativeCapabilities: { userMcp: true } });
  run.child.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done' } }) + '\n');
  run.child.stdout.write('x'.repeat(101));
  run.child.emit('close', 0, null);
  expect((await run.lifecycle.waitForTerminal({ runId: run.runId })).state).toBe('failed');
});

it('passes explicit plugin policy through the executor instead of consulting ambient env in buildArgs', async () => {
  const hostEnv = { PATH: '/fake/bin', CODEX_DISABLE_PLUGINS: '1' };
  const baseline = await startFixture({ agentId: 'codex', hostEnv }, { cliIsolation: 'inherit-user' });
  const treatment = await startFixture({ agentId: 'codex', hostEnv }, { codexDisablePlugins: false, cliIsolation: 'inherit-user' });
  try {
    const args = baseline.calls[0]!.args;
    const i = args.indexOf('--disable');
    expect(args.slice(i, i + 2)).toEqual(['--disable', 'plugins']);
    expect(treatment.calls[0]!.args).toEqual([...args.slice(0, i), ...args.slice(i + 2)]);
    expect(baseline.calls[0]!.env).toEqual({ PATH: '/fake/bin' });
  } finally {
    baseline.child.emit('close', 0, null); treatment.child.emit('close', 0, null);
  }
});

it('carries host shutdown timing into the native pi session and keeps two executors independent', async () => {
  vi.useFakeTimers();
  const hostEnv = { PATH: '/fake/bin', PI_GRACEFUL_SHUTDOWN_MS: '100' };
  const baseline = await startFixture({ agentId: 'pi', hostEnv }, { cliIsolation: 'inherit-user' });
  const treatment = await startFixture({ agentId: 'pi', hostEnv }, { piGracefulShutdownMs: 700, cliIsolation: 'inherit-user' });
  try {
    baseline.child.stdout.emit('data', '{"type":"agent_end"}\n');
    treatment.child.stdout.emit('data', '{"type":"agent_end"}\n');
    vi.advanceTimersByTime(99);
    expect(baseline.child.signals).toEqual([]); expect(treatment.child.signals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(baseline.child.signals).toEqual(['SIGTERM']); expect(treatment.child.signals).toEqual([]);
    vi.advanceTimersByTime(600);
    expect(treatment.child.signals).toEqual(['SIGTERM']);
    expect(treatment.calls[0]!.env).toEqual({ PATH: '/fake/bin' });
  } finally {
    baseline.child.emit('close', 0, null); treatment.child.emit('close', 0, null);
  }
});

// owner decision 2026-11-30: native ToolSearch defaults apply to every Claude run.
it('Claude preserves native tool-search defaults and the background wait policy', async () => {
  const granted = await startFixture({ agentId: 'claude', hostEnv: { PATH: '/fake/bin' } }, {}, { cliParity: true, nativeToolAccess: true, permissionMode: 'bypass', nativeCapabilities: { userMcp: true } });
  const locked = await startFixture({ agentId: 'claude', hostEnv: { PATH: '/fake/bin' } }, {}, { nativeToolAccess: false, permissionMode: 'restricted' });
  try {
    expect(granted.calls[0]!.env?.ENABLE_TOOL_SEARCH).toBeUndefined();
    expect(granted.calls[0]!.env?.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS).toBe('0');
    expect(locked.calls[0]!.env?.ENABLE_TOOL_SEARCH).toBeUndefined();
    expect(locked.calls[0]!.env?.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS).toBe('0');
  } finally { granted.child.emit('close', 0, null); locked.child.emit('close', 0, null); }
});
