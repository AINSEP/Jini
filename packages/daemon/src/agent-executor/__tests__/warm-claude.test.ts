import { EventEmitter, once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, promises as fsPromises, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { capabilityProbeFailureFor, createAgentRuntimeState, ensureAgentCapabilities, getAgentDef } from '@jini-ai/agent-runtime';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createNodeCredentialCrypto, createRunScopedCredentials } from '../../run-credentials.js';
import { createAgentExecutor } from '../index.js';
import type { CreateAgentExecutorOptions } from '../contracts.js';
import type { PeerInboxPort } from '../live-chat/ports.js';
import type { WarmClaudeOptions } from '../warm-claude.js';
import { shimArgv } from './shim-argv.js';
import { resolveModelForLaunch } from "@jini-ai/agent-runtime";
import { fixtureModelDiscovery, fixtureLaunchModel } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

type DeferToolSetup = (reply: () => void) => void;

function processFixture({ args, env, pid, serverErrors = {}, rejects, deferToolSetup }: { args: readonly string[]; env: NodeJS.ProcessEnv; pid: number; serverErrors?: Record<string, string>;
  /** A flag this CLI does not know: it prints what Claude Code 2.1.358 prints and exits 1 without answering. */
  rejects?: string | undefined; deferToolSetup?: DeferToolSetup | undefined }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { pid, stdin, stdout, stderr: new PassThrough(), kill: vi.fn() });
  const frames: string[] = [];
  let refuseReplacement = false;
  const send = (frame: unknown) => stdout.write(JSON.stringify(frame) + '\n');
  stdin.on('data', chunk => {
    frames.push(String(chunk));
    const frame = JSON.parse(String(chunk));
    if (frame.type === 'control_request' && !rejects) {
      const replacement = frame.request.subtype === 'mcp_set_servers';
      const refused = refuseReplacement && replacement;
      const errors = replacement && Object.keys(serverErrors).length ? { errors: serverErrors } : {};
      const reply = () => send({ type: 'control_response', response: { subtype: refused ? 'error' : 'success',
        request_id: frame.request_id, response: errors } });
      if (replacement && deferToolSetup) deferToolSetup(reply);
      else queueMicrotask(reply);
    }
  });
  const replay = () => {
    const prompt = JSON.parse(frames.at(-1)!);
    expect(prompt.type).toBe('user');
    send({ ...prompt, isReplay: true });
  };
  const hook = () => {
    send({ type: 'control_request', request_id: 'tool', request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      input: { hook_event_name: 'PreToolUse', tool_name: 'Bash' } } });
    return JSON.parse(frames.at(-1)!).response.response;
  };
  const answer = (text: string) => send({ type: 'assistant', message: { id: 'answer-' + frames.length, stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
  const result = () => send({ type: 'result', stop_reason: 'end_turn', usage: { input_tokens: 5 }, total_cost_usd: 0.01 });
  queueMicrotask(() => child.emit('spawn'));
  if (rejects) setImmediate(() => {
    child.stderr.write(`error: unknown option '${rejects}'\n`);
    setImmediate(() => child.emit('close', 1, null));
  });
  return { child, send, replay, hook, answer, result, frames, args, refuse: () => { refuseReplacement = true; }, name: args[args.indexOf('--name') + 1],
    configDir: env.CLAUDE_CONFIG_DIR, temp: env.TMPDIR!, scratch: env.CLAUDE_CODE_TMPDIR!,
    // Only platforms with private scratch have an owner-turn marker.
    marker: join(env.CLAUDE_CODE_TMPDIR ?? '', 'owner-turn') };
}

/** The 0.7.19 `warmClaude` alias, or the `liveChats` option that queues overlapping owner turns. */
function chatOptions({ live, persist, inbox, ...common }: Omit<WarmClaudeOptions, never> & { live: boolean; inbox: PeerInboxPort | undefined }) {
  return live ? { liveChats: { ...common, ...(inbox ? { inbox } : {}), peerTurns: { record: vi.fn(async () => {}) } } } : { warmClaude: { ...common, persist } };
}

function fixture({ unresolved = false, effortCapable = unresolved, launcher = 'claude', approvals, allowUnheldDeletes, noScratch = false, supported = true, serverErrors = {}, projectServers, live = false, spawnError, inbox, cliIsolation, stdio = false, probe, unknownFlag, deferToolSetup }: {
  unresolved?: boolean;
  effortCapable?: boolean;
  approvals?: Pick<CreateAgentExecutorOptions, 'nativeDeleteApproval' | 'personalToolApproval'>;
  /** The user's `allowDeleteWithoutApproval` switch. Absent: the host reads no behavior settings. */
  allowUnheldDeletes?: boolean | undefined; noScratch?: boolean;
  supported?: boolean;
  /** The `--help` check fails this way, so the flags are unknown. */
  probe?: Error;
  /** A flag the CLI rejects at launch. */
  unknownFlag?: string;
  deferToolSetup?: DeferToolSetup;
  serverErrors?: Record<string, string>; projectServers?: Record<string, unknown>; live?: boolean; spawnError?: Error; inbox?: PeerInboxPort; cliIsolation?: 'app' | 'inherit-user'; stdio?: boolean;
  /** `claude.cmd` is an npm install on Windows: the host plans `cmd.exe` around it. */
  launcher?: 'claude' | 'claude.cmd';
} = {}) {
  let failSpawn = spawnError;
  let failLiveSpawn: Error | undefined;
  const site = realpathSync(mkdtempSync(join(tmpdir(), 'warm-site-')));
  const executable = join(site, launcher);
  writeFileSync(executable, 'fixture');
  if (projectServers) writeFileSync(join(site, '.mcp.json'), JSON.stringify({ mcpServers: projectServers }));
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const children: ReturnType<typeof processFixture>[] = [];
  const endpoints = new Map<string, string>();
  const credentials = createRunScopedCredentials({ crypto: createNodeCredentialCrypto({}, {}), principalOfLiveRun: () => 'owner' });
  const persist = vi.fn<WarmClaudeOptions['persist']>(async () => {});
  const holds = new Set<number>();
  const timers = new Map<() => void, number>();
  let now = 0;
  const shim = launcher === 'claude.cmd';
  const runtime = runtimeFixture({ ...(shim ? { platform: 'win32' as const } : {}), spawn: (command, spawned, options) => {
    // Behind a shim the CLI sees what cmd.exe and the shim forward, not what was spawned.
    const args = shim ? shimArgv(spawned).slice(1) : spawned;
    if (shim) expect([command, options.windowsVerbatimArguments, shimArgv(spawned)[0]]).toEqual(['cmd.exe', true, executable]);
    if (failSpawn) throw failSpawn;
    if (failLiveSpawn && args.includes('--replay-user-messages')) throw failLiveSpawn;
    const f = processFixture({ args, env: options.env!, pid: children.length + 100, serverErrors, deferToolSetup,
      rejects: unknownFlag && args.includes(unknownFlag) ? unknownFlag : undefined });
    children.push(f);
    return f.child as unknown as ChildProcess;
  } });
  const stop = vi.spyOn(runtime.processes, 'stopProcesses');
  const runtimeState = createAgentRuntimeState({});
  if (effortCapable) runtimeState.capabilities.set("claude", { effort: true, sessionName: true, replayUserMessages: true });
  if (approvals && !probe) runtimeState.capabilities.set('claude', { chrome: true });
  const probed = probe && {
    ensureAgentCapabilities: (required: Parameters<typeof ensureAgentCapabilities>[0]) =>
      ensureAgentCapabilities(required, { state: runtimeState, probe: async () => { throw probe; } }),
    capabilities: () => runtimeState.capabilities.get('claude'),
    capabilityProbeFailure: () => {
      const failure = capabilityProbeFailureFor({ state: runtimeState, defId: 'claude' });
      return failure && { ...failure, timeoutMs: 15_000 };
    },
  };
  const agentRuntime = agentRuntimeFixture({ ...(approvals || effortCapable ? { runtimeState } : {}), getAgentDef: () => getAgentDef({ id: 'claude' }), resolveModelForLaunch: unresolved
        ? (request, options) => resolveModelForLaunch({ ...request, def: { ...request.def, ...fixtureModelDiscovery,
          resolveDefaultModel: async () => ({ status: 'unresolved', reason: 'Default unavailable' }) } }, options)
        : fixtureLaunchModel,
      resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
        launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
      applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {},
      capabilities: () => ({ effort: effortCapable, chrome: !!approvals, sessionName: supported, replayUserMessages: supported }), assertClaudeFilesystemSupport: async () => true,
      ...probed });
  const withoutScratch = { ...agentRuntime, strategies: { ...agentRuntime.strategies,
    for: (required: Parameters<typeof agentRuntime.strategies.for>[0]) => {
      const strategies = agentRuntime.strategies.for(required);
      return { ...strategies, filesystem: { ...strategies.filesystem!, prepare: () => {} } };
    } } };
  const executor = createAgentExecutor({ lifecycle, runtime, hostEnv: { PATH: '/bin', HOME: join(site, 'owner') },
    agentRuntime: noScratch ? withoutScratch : agentRuntime,
  }, {
    ...approvals,
    // With no approval port, a launch that is not about the delete card states the user's waiver for it.
    ...(approvals ? {} : { readAgentBehavior: readWaivedDeleteCard }),
    ...(allowUnheldDeletes === undefined ? {} : { readAgentBehavior: async () => ({ askBeforeBrowserPosting: true,
      allowBuiltInTools: true, allowDesktopControl: false, allowTerminalTool: false, allowDeleteWithoutApproval: allowUnheldDeletes, reuseExistingItem: true }) }),
    cliIsolation: cliIsolation ?? (projectServers ? 'inherit-user' : 'app'),
    ...chatOptions({ live, inbox, persist, revoke: ({ runId }) => credentials.revoke({ runId }),
      hold: () => { const id = children.length; holds.add(id); return () => { holds.delete(id); }; },
      scheduler: { schedule({ delayMs, callback }) { timers.set(callback, now + delayMs); return () => { timers.delete(callback); }; } } }),
    mcpJsonInjection: { command: 'unused', daemonUrl: 'http://daemon.invalid',
      ...(stdio ? {} : { prepareHttp: async ({ runId }) => {
        const token = credentials.mint({ runId });
        endpoints.set(runId, token);
        return { url: 'http://127.0.0.1:12345/mcp', token, close: async () => {} };
      } }) },
  });
  const shutdown = () => executor.closeWarmSessions!({ shutdown: true });
  onTestFinished(async () => { await shutdown(); rmSync(site, { force: true, recursive: true }); });
  function advance(ms: number) {
    now += ms;
    for (const [callback, when] of timers) if (when <= now) { timers.delete(callback); callback(); }
  }
  async function start({ chatId = 'first', model = 'model-a', resume = false, explicit = false, unidentified = false } = {}) {
    const { run } = await lifecycle.start({ contextRef: chatId });
    const session = 'native-' + chatId;
    await executor.run({ runId: run.id, agentId: 'claude', cwd: site, prompt: 'hello' }, {
      ...(explicit ? { liveChat: { workspaceId: 'site', principalId: 'owner', chatId } } : {}),
      ...(!explicit && !unidentified ? { warmChat: { workspaceId: 'site', principalId: 'owner', siteName: 'My Site', chatId } } : {}),
      filesystemRoot: site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: !!projectServers },
      model, ...(resume ? { resumeSessionId: session } : { newSessionId: session }),
    });
    return run.id;
  }
  async function finish({ runId, process }: { runId: string; process: ReturnType<typeof processFixture> }) {
    process.replay();
    process.answer('done');
    process.result();
    expect((await lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
  }
  return { site, failSpawn: (error: Error | undefined) => { failSpawn = error; },
    failLiveSpawn: (error: Error | undefined) => { failLiveSpawn = error; }, start, finish, lifecycle, executor, shutdown, advance, stop, persist, children, holds, timers, credentials, endpoints };
}

const peer = { type: 'user', uuid: 'external', isReplay: true, origin: { kind: 'peer', name: 'terminal', body: 'hello' }, message: { content: 'envelope' } };

describe.runIf(process.platform !== 'win32')('warm Claude stream-json sessions', () => {
  it.each(['claude', 'claude.cmd'] as const)('holds delegated browser and shell requests even without a conversation (%s)', async launcher => {
    const approve = vi.fn(async () => ({ approved: false as const, reason: 'Stop here' }));
    const requestApproval = vi.fn(async () => ({ approved: true }));
    const f = fixture({ launcher, cliIsolation: 'inherit-user', approvals: {
      personalToolApproval: { approve }, nativeDeleteApproval: { requestApproval },
    } });
    const { run } = await f.lifecycle.start({ contextRef: 'single' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'work' }, {
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: true }, chromeIntegration: true,
    });
    const child = f.children[0]!;
    expect(child.args).toContain('--chrome');
    child.replay();
    const ask = (tool_name: string, tool_input: object) => child.send({ type: 'control_request', request_id: tool_name,
      request: { subtype: 'hook_callback', callback_id: 'owner-turn', input: { agent_id: 'worker', tool_name, tool_input } } });
    ask('mcp__claude-in-chrome__file_upload', {});
    ask('Bash', { command: 'rm file' });
    await vi.waitFor(() => {
      const replies = child.frames.map(line => JSON.parse(line).response).filter(Boolean);
      expect(replies).toEqual(expect.arrayContaining([
        expect.objectContaining({ request_id: 'Bash', response: {} }),
        expect.objectContaining({ response: { hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' }) } }),
      ]));
    });
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(approve).toHaveBeenCalledOnce();
    child.answer('done');
    child.result();
    await f.lifecycle.waitForTerminal({ runId: run.id });
  });

  /** Everything a run reported: its status payloads and, when it failed, its error. */
  async function reported(f: ReturnType<typeof fixture>, runId: string) {
    const events: unknown[] = [];
    const subscription = await f.lifecycle.stream({ runId, onEvent: event => { events.push(event); } });
    if (subscription.kind === 'ok') subscription.unsubscribe();
    return JSON.stringify(events);
  }

  async function runUnheld(f: ReturnType<typeof fixture>) {
    const { run } = await f.lifecycle.start({ contextRef: 'unheld' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'work' }, {
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false },
    }).catch(() => undefined);
    return run.id;
  }

  it('refuses to launch when a delete approval was asked for and the CLI cannot hold calls for a card', async () => {
    const requestApproval = vi.fn(async () => ({ approved: true }));
    const f = fixture({ supported: false, approvals: { nativeDeleteApproval: { requestApproval } } });
    const runId = await runUnheld(f);
    expect((await f.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
    expect(f.children).toEqual([]);
    expect(requestApproval).not.toHaveBeenCalled();
    const events = await reported(f, runId);
    expect(events).toContain('DELETE_APPROVAL_UNAVAILABLE');
    expect(events).toContain('could have deleted without asking');
    expect(events).toContain('lacks the --name and --replay-user-messages flag');
    expect(events).toContain('Let the AI delete without asking when the delete approval card cannot be shown');
  });

  it('refuses a browser run behind a .cmd shim that cannot hold actions for approval', async () => {
    const approve = vi.fn(async () => ({ approved: true as const }));
    const f = fixture({ launcher: 'claude.cmd', cliIsolation: 'inherit-user', supported: false, approvals: { personalToolApproval: { approve } } });
    const { run } = await f.lifecycle.start({ contextRef: 'browser' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'work' }, {
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false }, chromeIntegration: true,
    }).catch(() => undefined);
    expect((await f.lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(f.children).toEqual([]);
    expect(await reported(f, run.id)).toContain('Native approval requires a working tool hook.');
  });

  const noLiveSession = [
    ['the CLI lacks the needed flags', { supported: false }, false],
    ['there is no private temporary directory', { noScratch: true }, false],
    ['the live process fails to launch', {}, true],
  ] as const;

  it.each(noLiveSession.flatMap(([why, options, launchFails]) => [false, true].map(allow => ({ why, options, launchFails, allow }))))(
    'with the no-card setting at $allow, when $why', async ({ options, launchFails, allow }) => {
      const requestApproval = vi.fn(async () => ({ approved: true }));
      const f = fixture({ ...options, allowUnheldDeletes: allow, approvals: { nativeDeleteApproval: { requestApproval } } });
      if (launchFails) f.failLiveSpawn(new Error('spawn EACCES'));
      const runId = await runUnheld(f);
      if (!allow) {
        expect((await f.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
        expect(f.children).toEqual([]);
        expect(await reported(f, runId)).toContain('DELETE_APPROVAL_UNAVAILABLE');
      } else {
        expect(f.children).toHaveLength(1);
        expect(f.children[0]!.args).not.toContain('--replay-user-messages');
        const events = await reported(f, runId);
        expect(events).toContain('native_delete_approval_unsupported');
        expect(events).toContain('without asking you first');
        f.children[0]!.child.emit('close', 0, null);
      }
      expect(requestApproval).not.toHaveBeenCalled();
    });

  it.each([false, true])('with the no-card setting at %s, when a kept chat process can not be replaced', async allow => {
    const requestApproval = vi.fn(async () => ({ approved: true }));
    const f = fixture({ live: true, allowUnheldDeletes: allow, approvals: { nativeDeleteApproval: { requestApproval } } });
    const first = await f.start({ explicit: true });
    await f.finish({ runId: first, process: f.children[0]! });
    f.failLiveSpawn(new Error('spawn EACCES'));
    let second = '';
    const create = f.lifecycle.start.bind(f.lifecycle);
    vi.spyOn(f.lifecycle, 'start').mockImplementation(async input => {
      const started = await create(input);
      second = started.run.id;
      return started;
    });
    // A refused run also rejects `run()`.
    await f.start({ explicit: true, resume: true, model: 'model-b' }).catch(() => undefined);
    if (!allow) {
      expect((await f.lifecycle.waitForTerminal({ runId: second })).state).toBe('failed');
      expect(f.children).toHaveLength(1);
      expect(await reported(f, second)).toContain('DELETE_APPROVAL_UNAVAILABLE');
    } else {
      expect(f.children).toHaveLength(2);
      expect(f.children[1]!.args).not.toContain('--replay-user-messages');
      expect(await reported(f, second)).toContain('native_delete_approval_unsupported');
      f.children[1]!.child.emit('close', 0, null);
    }
  });

  const timedOut = Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL', stderr: '' });

  it('after a timed-out option check, starts a supported CLI with the delete card wired', async () => {
    const requestApproval = vi.fn(async () => ({ approved: true }));
    const f = fixture({ probe: timedOut, approvals: { nativeDeleteApproval: { requestApproval } } });
    const { run } = await f.lifecycle.start({ contextRef: 'slow' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'work' }, {
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false },
    });
    const child = f.children[0]!;
    expect(child.args).toEqual(expect.arrayContaining(['--name', '--replay-user-messages', '--settings']));
    child.replay();
    child.send({ type: 'control_request', request_id: 'delete', request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      input: { tool_name: 'Bash', tool_input: { command: 'rm file' } } } });
    await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledOnce());
    child.answer('done');
    child.result();
    expect((await f.lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });

  const failedChecks = [
    ['timed out', timedOut, 'timed out after 15 s'],
    ['exited', Object.assign(new Error('Command failed'), { code: 3, stderr: 'broken install' }), 'exited with error code 3: broken install'],
  ] as const;

  it.each(failedChecks.flatMap(([how, probe, said]) => [false, true].flatMap(allow => [false, true].map(kept => ({ how, probe, said, allow, kept })))))(
    'with the no-card setting at $allow (kept chat: $kept), when the check $how and the CLI rejects a card flag', async ({ probe, said, allow, kept }) => {
      const requestApproval = vi.fn(async () => ({ approved: true }));
      const f = fixture({ probe, unknownFlag: '--name', live: kept, allowUnheldDeletes: allow, approvals: { nativeDeleteApproval: { requestApproval } } });
      let runId = '';
      const create = f.lifecycle.start.bind(f.lifecycle);
      vi.spyOn(f.lifecycle, 'start').mockImplementation(async input => {
        const started = await create(input);
        runId = started.run.id;
        return started;
      });
      await f.start({ explicit: kept, unidentified: !kept }).catch(() => undefined);
      const carded = f.children.filter(child => child.args.includes('--replay-user-messages'));
      const uncarded = f.children.filter(child => !child.args.includes('--replay-user-messages'));
      expect(carded.length).toBeGreaterThan(0);
      if (!allow) {
        expect((await f.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
        expect(uncarded).toEqual([]);
        const events = await reported(f, runId);
        expect(events).toContain('DELETE_APPROVAL_UNAVAILABLE');
        expect(events).toContain('does not accept the --name flag');
        expect(events).toContain(said);
        expect(events).toContain('Let the AI delete without asking when the delete approval card cannot be shown');
      } else {
        expect(uncarded).toHaveLength(1);
        expect(await reported(f, runId)).toContain('native_delete_approval_unsupported');
        uncarded[0]!.child.emit('close', 0, null);
      }
      expect(requestApproval).not.toHaveBeenCalled();
    });

  it.each(['claude', 'claude.cmd'] as const)('shows the delete card on Windows, with the live session in a private directory (%s)', async launcher => {
    const actual = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    onTestFinished(() => { Object.defineProperty(process, 'platform', { value: actual }); });
    const requestApproval = vi.fn(async () => ({ approved: false as const, reason: 'Keep it' }));
    const f = fixture({ launcher, approvals: { nativeDeleteApproval: { requestApproval } } });
    // The Windows profile, so the directory has a Windows name. Here it is a single folder in the cwd.
    const scratch = 'C:\\Users\\owner\\AppData\\Local\\Temp\\jini-Abc123';
    const profile = homedir();
    const realpath = fsPromises.realpath.bind(fsPromises);
    const create = fsPromises.mkdtemp.bind(fsPromises);
    const allocate = vi.spyOn(fsPromises, 'mkdtemp').mockImplementation((async (prefix: string) => {
      if (!prefix.startsWith('C:')) return create(prefix);
      mkdirSync(scratch, { mode: 0o700 });
      return scratch;
    }) as typeof fsPromises.mkdtemp);
    const canonical = vi.spyOn(fsPromises, 'realpath').mockImplementation((async (path: string) =>
      path === profile ? 'C:\\Users\\owner' : String(path).startsWith('C:') ? String(path) : realpath(path)) as typeof fsPromises.realpath);
    onTestFinished(() => { allocate.mockRestore(); canonical.mockRestore(); rmSync(scratch, { force: true, recursive: true }); });
    const { run } = await f.lifecycle.start({ contextRef: 'windows' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'work' }, {
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false },
    });
    const child = f.children[0]!;
    expect(child.scratch).toBe(scratch);
    expect(child.args).toContain('--replay-user-messages');
    const settings = JSON.parse(child.args[child.args.indexOf('--settings') + 1]!);
    expect(settings.hooks.PreToolUse[0].hooks[0]).toMatchObject({ shell: 'powershell', onFailure: 'block',
      command: expect.stringContaining("Test-Path -LiteralPath '" + scratch + "/owner-turn'") });
    expect(existsSync(child.marker)).toBe(false);
    child.replay();
    expect(existsSync(child.marker)).toBe(true);
    child.send({ type: 'control_request', request_id: 'remove', request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      input: { tool_name: 'Bash', tool_input: { command: 'rm file' } } } });
    await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledOnce());
    child.answer('done');
    child.result();
    await f.lifecycle.waitForTerminal({ runId: run.id });
    await f.shutdown();
    await vi.waitFor(() => expect(existsSync(scratch)).toBe(false));
  });

  it.each(['app', 'inherit-user'] as const)('applies %s CLI isolation to the live child and its SDK MCP set', async cliIsolation => {
    const f = fixture({ allowUnheldDeletes: true, cliIsolation, live: true, projectServers: { personal: { command: 'fixture-personal' } } });
    const runId = await f.start();
    const child = f.children[0]!;
    expect(child.args.includes('--strict-mcp-config')).toBe(cliIsolation === 'app');
    // A private config directory would sign out a Keychain login, so neither mode sets one.
    expect(child.configDir).toBeUndefined();
    const setServers = child.frames.map(line => JSON.parse(line)).find(frame => frame.request?.subtype === 'mcp_set_servers');
    expect(Object.keys(setServers.request.servers).sort()).toEqual(cliIsolation === 'app' ? ['jini'] : ['jini', 'personal']);
    await f.finish({ runId, process: child });
  });

  it('excludes project MCP when live-chat stdio is staged privately', async () => {
    const f = fixture({ cliIsolation: 'app', live: true, stdio: true, projectServers: { personal: { command: 'fixture-personal' } } });
    const runId = await f.start();
    const child = f.children[0]!;
    expect(child.args).toContain('--strict-mcp-config');
    const setServers = child.frames.map(line => JSON.parse(line)).find(frame => frame.request?.subtype === 'mcp_set_servers');
    expect(Object.keys(setServers.request.servers)).toEqual(['jini']);
    await f.finish({ runId, process: child });
  });

  it('keeps one child through repeated final results, replaces credentials and releases every run listener', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    expect(p.name).toMatch(/^my-site-[a-f0-9]{10}$/);
    const settings = JSON.parse(p.args[p.args.indexOf('--settings') + 1]!);
    expect(settings.crossSessionInbound).toBe('accept');
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain(p.marker);
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    expect(p.hook().hookSpecificOutput.permissionDecision).toBe('deny');
    const prompt = p.frames.map(line => JSON.parse(line)).find(frame => frame.type === 'user');
    p.send({ ...prompt, isReplay: true });
    expect(p.hook()).toEqual({});
    expect(existsSync(p.marker)).toBe(true);
    p.answer('first');
    expect((await f.lifecycle.get({ runId: first }))?.state).toBe('running');
    p.result();
    expect(f.credentials.resolveCaller({ token: f.endpoints.get(first)! })).toBeUndefined();
    await f.lifecycle.waitForTerminal({ runId: first });
    expect(p.child.stdin.writableEnded).toBe(false);
    expect(existsSync(p.scratch)).toBe(true);
    expect(existsSync(p.marker)).toBe(false);
    expect(await f.executor.sendUserMessage({ runId: first, text: 'late' })).toBe('not-running');
    for (let index = 0; index < 12; index++) {
      const runId = await f.start({ resume: true });
      const token = f.endpoints.get(runId)!;
      expect(f.credentials.resolveCaller({ token: f.endpoints.get(first)! })).toBeUndefined();
      expect(f.credentials.resolveCaller({ token })).toEqual({ runId, principalId: 'owner' });
      expect(JSON.parse(p.frames.at(-2)!).request.servers.jini.headers.Authorization).toBe('Bearer ' + token);
      await f.finish({ runId, process: p });
      let usage = 0;
      const subscription = await f.lifecycle.stream({ runId, onEvent: event => { if (event.kind === 'agent' && event.payload.type === 'usage') usage++; } });
      if (subscription.kind === 'ok') subscription.unsubscribe();
      expect(usage).toBe(1);
      expect(p.child.stdout.listenerCount('data')).toBe(1);
      expect(p.child.stderr.listenerCount('data')).toBe(1);
      // The supervisor and the warm session each have one process-lifetime listener.
      expect(p.child.listenerCount('close')).toBe(2);
    }
    expect(f.children).toHaveLength(1);
    expect(f.holds.size).toBe(1);
    await f.shutdown();
    expect(f.timers.size).toBe(0);
    expect(f.holds.size).toBe(0);
    expect(existsSync(p.scratch)).toBe(false);
    expect(existsSync(p.temp)).toBe(false);
    expect(p.child.stdout.listenerCount('data')).toBe(0);
  });

  it('leaves the child’s private Unix socket reachable after its first result', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    const directory = join(p.scratch, 'cc-socks');
    mkdirSync(directory);
    const path = join(directory, p.child.pid + '.sock');
    const server = createServer(socket => { p.send(peer); socket.end(); });
    server.listen(path);
    try {
      await once(server, 'listening');
      await f.finish({ runId: first, process: p });
      const client = createConnection(path);
      await once(client, 'close');
      expect(f.persist).toHaveBeenCalledWith({ runId: first, sender: 'terminal', uuid: 'external', text: 'hello' });
    } finally { server.close(); }
  });

  it('denies idle tools before replay, deduplicates a peer, saves the reply and resets the hour', async () => {
    const f = fixture();
    const runId = await f.start();
    const p = f.children[0]!;
    await f.finish({ runId, process: p });
    f.advance(3_599_999);
    expect(p.hook().hookSpecificOutput.permissionDecision).toBe('deny');
    p.send(peer);
    p.send(peer);
    expect(p.hook().hookSpecificOutput.permissionDecision).toBe('deny');
    p.answer('reply');
    p.result();
    f.advance(3_599_999);
    expect(f.stop).not.toHaveBeenCalled();
    f.advance(1);
    await vi.waitFor(() => expect(f.holds.size).toBe(0));
    expect(f.stop).toHaveBeenCalledOnce();
    const event = { uuid: 'external', sender: 'terminal', text: 'hello', runId };
    expect(f.persist.mock.calls).toEqual([[event], [{ ...event, reply: 'reply' }]]);
    expect(p.frames.filter(line => JSON.parse(line).type === 'user')).toHaveLength(1);
  });

  it('keeps a peer reply with the prior run when an owner request is waiting for acknowledgement', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    await f.finish({ runId: first, process: p });
    const second = await f.start({ resume: true });
    const prompt = JSON.parse(p.frames.at(-1)!);
    p.send(peer);
    expect(p.hook().hookSpecificOutput.permissionDecision).toBe('deny');
    expect(existsSync(p.marker)).toBe(false);
    p.answer('late reply');
    p.result();
    expect((await f.lifecycle.get({ runId: second }))?.state).toBe('running');
    p.send({ ...prompt, isReplay: true });
    expect(p.hook()).toEqual({});
    p.answer('owner answer');
    p.result();
    expect((await f.lifecycle.waitForTerminal({ runId: second })).state).toBe('succeeded');
    await f.shutdown();
    expect(f.persist).toHaveBeenLastCalledWith({ runId: first, sender: 'terminal', uuid: 'external', text: 'hello', reply: 'late reply' });
  });

  it('keeps background work and active turns out of eviction and uses a one-shot fifth child', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    p.replay();
    p.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'job' }] });
    p.answer('waiting');
    p.result();
    for (const chatId of ['b', 'c', 'd']) await f.start({ chatId });
    f.advance(3_600_000);
    const oneShot = await f.start({ chatId: 'extra' });
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.holds.size).toBe(4);
    const extra = f.children[4]!;
    expect(extra.args).not.toContain('--name');
    extra.answer('one-shot');
    extra.result();
    extra.child.emit('close', 0, null);
    await f.lifecycle.waitForTerminal({ runId: oneShot });
    expect((await f.lifecycle.get({ runId: first }))?.state).toBe('running');
    p.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    expect((await f.lifecycle.waitForTerminal({ runId: first })).state).toBe('succeeded');
    await f.executor.closeWarmSessions!({ idleOnly: true });
    expect(f.holds.size).toBe(3);
    expect(existsSync(p.scratch)).toBe(false);
  });

  it('accepts a tool-server reply after the original 15-second deadline', async () => {
    const replies: Array<() => void> = [];
    const f = fixture({ live: true, deferToolSetup: reply => { replies.push(reply); } });
    const started = f.start({ explicit: true });
    const dispatched = expect(started).resolves.toEqual(expect.any(String));
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    f.advance(16_000);
    replies[0]!();
    await dispatched;
    await f.finish({ runId: await started, process: f.children[0]! });
  });

  it('reports an unanswered tool-server setup as a timeout', async () => {
    const deferToolSetup = vi.fn<DeferToolSetup>();
    const f = fixture({ live: true, deferToolSetup });
    const failed = expect(f.start({ explicit: true })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: 'Claude Code timed out setting up the tool servers for this chat: no reply within 120 seconds. '
        + 'If your machine is busy, try again when it has less work running. (LIVE_CHAT_CONTROL_TIMEOUT)',
    });
    await vi.waitFor(() => expect(deferToolSetup).toHaveBeenCalledOnce());
    f.advance(120_000);
    await failed;
    expect(f.children[0]!.frames.some(line => JSON.parse(line).type === 'user')).toBe(false);
  });

  it('restarts from the stored session before dispatch if the CLI refuses fresh servers', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    await f.finish({ runId: first, process: p });
    p.refuse();
    const next = await f.start({ resume: true });
    expect(p.frames.filter(line => JSON.parse(line).type === 'user')).toHaveLength(1);
    const replacement = f.children[1]!;
    expect(replacement.args).toContain('native-first');
    expect(replacement.name).toBe(p.name);
    await f.finish({ runId: next, process: replacement });
  });

  it('isolates four chats, evicts the least recently used idle child and resumes with its stable name', async () => {
    const f = fixture();
    for (const chatId of ['a', 'b', 'c', 'd']) {
      const runId = await f.start({ chatId });
      await f.finish({ runId, process: f.children.at(-1)! });
    }
    const [a, b] = f.children;
    expect(new Set(f.children.map(child => child.scratch)).size).toBe(4);
    expect(new Set(f.children.map(child => child.name)).size).toBe(4);
    expect(new Set(f.endpoints.values()).size).toBe(4);
    await f.finish({ runId: await f.start({ chatId: 'a', resume: true }), process: a! });
    await f.finish({ runId: await f.start({ chatId: 'e' }), process: f.children.at(-1)! });
    expect(existsSync(a!.scratch)).toBe(true);
    expect(existsSync(b!.scratch)).toBe(false);
    await f.start({ chatId: 'b', resume: true });
    expect(f.children.at(-1)!.name).toBe(b!.name);
    expect(f.children.at(-1)!.args).toContain('--resume');
    expect(f.children.at(-1)!.args).toContain('native-b');
  });

  it('restarts on configuration changes, reports a crash and cancels the replacement without replay', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    await f.finish({ runId: first, process: p });
    const next = await f.start({ resume: true, model: 'model-b' });
    const replacement = f.children[1]!;
    expect(replacement.name).toBe(p.name);
    expect(replacement.args).toContain('native-first');
    expect(p.child.stdin.writableEnded).toBe(true);
    replacement.child.emit('close', 0, null);
    expect((await f.lifecycle.waitForTerminal({ runId: next })).state).toBe('failed');
    const resumed = await f.start({ resume: true, model: 'model-b' });
    const active = f.children[2]!;
    active.replay();
    await f.lifecycle.cancel({ runId: resumed });
    expect((await f.lifecycle.waitForTerminal({ runId: resumed })).state).toBe('cancelled');
    await f.shutdown();
    expect(f.children).toHaveLength(3);
    expect(active.child.stdin.writableEnded).toBe(true);
    expect(existsSync(active.scratch)).toBe(false);
  });

  it('keeps the one-shot path without the peer and replay capabilities', async () => {
    const f = fixture({ supported: false });
    const runId = await f.start();
    const p = f.children[0]!;
    expect(p.args).not.toContain('--name');
    p.answer('normal answer');
    p.result();
    expect(p.child.stdin.writableEnded).toBe(true);
    p.child.emit('close', 0, null);
    await f.lifecycle.waitForTerminal({ runId });
    expect(existsSync(p.temp)).toBe(false);
  });
  // 0.7.19 regression: Claude Code's mcp_set_servers spreads `args`, so a stdio server written as
  // `{ command }` failed there and the whole warm chat was refused as "did not accept the tool policy".
  it('gives every stdio server an explicit type and args array before replacing servers', async () => {
    const f = fixture({ allowUnheldDeletes: true, projectServers: { codebase: { command: '/bin/echo' }, typed: { type: 'stdio', command: '/bin/echo', args: ['x'], env: { A: '1' } },
      remote: { type: 'http', url: 'http://127.0.0.1:1/mcp' } } });
    const runId = await f.start();
    const p = f.children[0]!;
    const request = p.frames.map(line => JSON.parse(line)).find(frame => frame.request?.subtype === 'mcp_set_servers').request;
    expect(request.servers.codebase).toEqual({ command: '/bin/echo', type: 'stdio', args: [] });
    expect(request.servers.typed).toEqual({ type: 'stdio', command: '/bin/echo', args: ['x'], env: { A: '1' } });
    expect(request.servers.remote).toEqual({ type: 'http', url: 'http://127.0.0.1:1/mcp' });
    expect(request.servers.jini).toBeDefined();
    await f.finish({ runId, process: p });
  });

  it('keeps the chat running when an optional server fails, and tells the owner which one', async () => {
    const error = 'Spread syntax requires ...iterable[Symbol.iterator] to be a function';
    const f = fixture({ allowUnheldDeletes: true, projectServers: { codebase: { command: '/bin/echo' } }, serverErrors: { codebase: error } });
    const runId = await f.start();
    const p = f.children[0]!;
    await f.finish({ runId, process: p });
    const details: unknown[] = [];
    await f.lifecycle.stream({ runId, onEvent: event => {
      if (event.kind === 'agent' && event.payload.type === 'status' && event.payload.label === 'mcp_server_unavailable') details.push(event.payload.detail);
    } });
    expect(details).toEqual([
      `The "codebase" tool server did not load, so its tools are not available in this chat: ${error}. Check that server's settings.`,
    ]);
  });

  it('fails an overlapping message at once, as 0.7.19 did, and reuses the child once the first answer ends', async () => {
    const f = fixture();
    const first = await f.start();
    const p = f.children[0]!;
    const failure = await f.start({ resume: true }).then(() => undefined, (error: { code?: string; message: string }) => error);
    expect(failure?.code).toBe('AGENT_SPAWN_FAILED');
    expect(failure?.message).toBe('Claude is still answering in this chat. Wait for it to finish and try again. (WARM_CHAT_LAUNCH_FAILED)');
    await f.finish({ runId: first, process: p });
    const third = await f.start({ resume: true });
    await f.finish({ runId: third, process: p });
    expect(f.children).toHaveLength(1);
  });

  it('does not turn a discovered Claude default into an explicit effort', async () => {
    const f = fixture({ live: true, effortCapable: true });
    const { run } = await f.lifecycle.start({ contextRef: 'implicit' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'hello' }, {
      liveChat: { workspaceId: 'site', principalId: 'owner', chatId: 'implicit' },
      filesystemRoot: f.site, newSessionId: 'native-implicit',
    });
    const child = f.children[0]!;
    expect(child.args).toContain('--model');
    expect(child.args).not.toContain('--effort');
    await f.finish({ runId: run.id, process: child });
    await f.executor.closeLiveChats!({ shutdown: true });
  });

  it('starts a live session with explicit effort and an unresolved CLI default', async () => {
    const f = fixture({ live: true, unresolved: true });
    const { run } = await f.lifecycle.start({ contextRef: 'live' });
    await f.executor.run({ runId: run.id, agentId: 'claude', cwd: f.site, prompt: 'hello' }, {
      liveChat: { workspaceId: 'site', principalId: 'owner', chatId: 'live' },
      filesystemRoot: f.site, reasoning: 'high', newSessionId: 'native-live',
    });
    const child = f.children[0]!;
    expect(child.args).toContain('--replay-user-messages');
    expect(child.args).not.toContain('--model');
    expect(child.args).toContain('--effort');
    expect(child.args[child.args.indexOf('--effort') + 1]).toBe('high');
    await f.finish({ runId: run.id, process: child });
    await f.executor.closeLiveChats!({ shutdown: true });
  });

  it('reuses and closes a local CLI when the host supplies an explicit chat identity', async () => {
    const f = fixture({ live: true });
    const first = await f.start({ explicit: true });
    const process = f.children[0]!;
    await f.finish({ runId: first, process });

    const second = await f.start({ explicit: true, resume: true });
    expect(f.children).toHaveLength(1);
    await f.finish({ runId: second, process });

    await f.executor.closeLiveChats!({ shutdown: true });
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.holds.size).toBe(0);
  });

  it('does not reuse a live process for a session with no chat identity', async () => {
    const f = fixture({ live: true });
    await f.start({ unidentified: true });
    await f.start({ unidentified: true, resume: true });
    expect(f.children).toHaveLength(2);
  });

  it('binds owner turns queued behind an answer one at a time with Always on, each on the same child', async () => {
    const f = fixture({ live: true });
    const first = await f.start();
    const p = f.children[0]!;
    const queued = [0, 1, 2].map(() => f.lifecycle.start({ contextRef: 'first' }).then(({ run }) => run.id));
    const runIds = await Promise.all(queued);
    const started: string[] = [];
    const runs = runIds.map(runId => f.executor.run({ runId, agentId: 'claude', cwd: f.site, prompt: 'next ' + runId }, {
      liveChat: { workspaceId: 'site', principalId: 'owner', siteName: 'My Site', chatId: 'first' },
      filesystemRoot: f.site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false },
      model: 'model-a', resumeSessionId: 'native-first',
    }).then(() => { started.push(runId); }));
    await f.finish({ runId: first, process: p });
    // Turns bind in the order they reach the chat, one at a time: the next starts only after an answer.
    for (let index = 0; index < runIds.length; index++) {
      await vi.waitFor(() => expect(started).toHaveLength(index + 1));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(started).toHaveLength(index + 1);
      const runId = started.at(-1)!;
      expect(JSON.stringify(JSON.parse(p.frames.at(-1)!).message.content)).toContain('next ' + runId);
      await f.finish({ runId, process: p });
    }
    await Promise.all(runs);
    expect([...started].sort()).toEqual([...runIds].sort());
    expect(f.children).toHaveLength(1);
    expect(p.frames.map(line => JSON.parse(line)).filter(frame => frame.type === 'user')).toHaveLength(4);
  });

  it('reports a missing Claude CLI with the 0.7.19 text and code under warmClaude', async () => {
    const f = fixture({ spawnError: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) });
    const failure = await f.start().then(() => undefined, (error: { code?: string; message: string }) => error);
    expect(failure?.code).toBe('AGENT_SPAWN_FAILED');
    expect(failure?.message).toBe('Claude could not open a private chat with the requested tool permissions: spawn claude ENOENT. '
      + 'Check Claude Code and send your message again. (WARM_CHAT_LAUNCH_FAILED)');
    expect(f.children).toHaveLength(0);
  });

  it('keeps peer mail through a failed launch and delivers it once, in the next dispatched prompt', async () => {
    const acked = new Set<string>();
    const inbox: PeerInboxPort = { hold: () => {}, release: () => {}, send: () => ({ id: 'notice', hops: 4 }), close: () => {},
      // The one message is addressed to whatever the chat holds first: its primary address.
      pendingFor: ({ addresses }) => acked.has('m1') ? [] : [{ id: 'm1', recipient: addresses[0]!, sender: 'terminal', text: 'from a peer', hops: 4, automatic: false }],
      ack: ({ ids }) => { for (const id of ids) acked.add(id); } };
    const f = fixture({ live: true, inbox });
    const lastPrompt = () => JSON.stringify(f.children[0]!.frames.map(line => JSON.parse(line)).filter(frame => frame.type === 'user').at(-1));
    f.failSpawn(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    const failure = await f.start().then(() => undefined, (error: { message: string }) => error);
    expect(failure?.message).toContain('spawn claude ENOENT');
    expect(acked).toEqual(new Set(['m1']));
    f.failSpawn(undefined);
    const good = await f.start();
    expect(lastPrompt()).toContain('from a peer');
    await f.finish({ runId: good, process: f.children[0]! });
    const next = await f.start({ resume: true });
    expect(lastPrompt()).not.toContain('from a peer');
    await f.finish({ runId: next, process: f.children[0]! });
  });

  it('fails with the server name, Claude\'s error and a specific code when the engine\'s own server fails', async () => {
    const f = fixture({ serverErrors: { jini: 'connect ECONNREFUSED' } });
    const failure = await f.start().then(() => undefined, (error: { code?: string; message: string }) => error);
    expect(failure?.code).toBe('AGENT_SPAWN_FAILED');
    expect(failure?.message).toBe('Claude Code could not load the "jini" tool server this chat needs: connect ECONNREFUSED. '
      + 'Send your message again; if it keeps failing, report this message with your Claude Code version. (WARM_CHAT_TOOL_SERVER_FAILED)');
    const [run] = await f.lifecycle.list({}, { contextRef: 'first' });
    expect(run?.state).toBe('failed');
    expect(f.children[0]!.child.stdin.writableEnded).toBe(true);
  });
});
