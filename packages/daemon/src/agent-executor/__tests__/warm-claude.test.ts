import { EventEmitter, once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createNodeCredentialCrypto, createRunScopedCredentials } from '../../run-credentials.js';
import { createAgentExecutor } from '../index.js';
import type { WarmClaudeOptions } from '../warm-claude.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';

function processFixture({ args, env, pid }: { args: readonly string[]; env: NodeJS.ProcessEnv; pid: number }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { pid, stdin, stdout, stderr: new PassThrough(), kill: vi.fn() });
  const frames: string[] = [];
  let refuseReplacement = false;
  const send = (frame: unknown) => stdout.write(JSON.stringify(frame) + '\n');
  stdin.on('data', chunk => {
    frames.push(String(chunk));
    const frame = JSON.parse(String(chunk));
    if (frame.type === 'control_request') {
      const refused = refuseReplacement && frame.request.subtype === 'mcp_set_servers';
      queueMicrotask(() => send({ type: 'control_response', response: { subtype: refused ? 'error' : 'success',
        request_id: frame.request_id, response: {} } }));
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
  return { child, send, replay, hook, answer, result, frames, args, refuse: () => { refuseReplacement = true; }, name: args[args.indexOf('--name') + 1],
    temp: env.TMPDIR!, scratch: env.CLAUDE_CODE_TMPDIR!, marker: join(env.CLAUDE_CODE_TMPDIR!, 'owner-turn') };
}

function fixture({ supported = true } = {}) {
  const site = realpathSync(mkdtempSync(join(tmpdir(), 'warm-site-')));
  const executable = join(site, 'claude');
  writeFileSync(executable, 'fixture');
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const children: ReturnType<typeof processFixture>[] = [];
  const endpoints = new Map<string, string>();
  const credentials = createRunScopedCredentials({ crypto: createNodeCredentialCrypto({}, {}), principalOfLiveRun: () => 'owner' });
  const persist = vi.fn<WarmClaudeOptions['persist']>(async () => {});
  const holds = new Set<number>();
  const timers = new Map<() => void, number>();
  let now = 0;
  const runtime = runtimeFixture({ spawn: (_command, args, options) => {
    const f = processFixture({ args, env: options.env!, pid: children.length + 100 });
    children.push(f);
    return f.child as unknown as ChildProcess;
  } });
  const stop = vi.spyOn(runtime.processes, 'stopProcesses');
  const executor = createAgentExecutor({ lifecycle, runtime, hostEnv: { PATH: '/bin', HOME: site },
    agentRuntime: agentRuntimeFixture({ getAgentDef: () => getAgentDef({ id: 'claude' }), resolveModelForLaunch: fixtureLaunchModel,
      resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
        launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
      applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {},
      capabilities: () => ({ sessionName: supported, replayUserMessages: supported }), assertClaudeFilesystemSupport: async () => true }),
  }, {
    warmClaude: { persist, revoke: ({ runId }) => credentials.revoke({ runId }), hold: () => { const id = children.length; holds.add(id); return () => { holds.delete(id); }; },
      scheduler: { schedule({ delayMs, callback }) { timers.set(callback, now + delayMs); return () => { timers.delete(callback); }; } } },
    mcpJsonInjection: { command: 'unused', daemonUrl: 'http://daemon.invalid',
      prepareHttp: async ({ runId }) => {
        const token = credentials.mint({ runId });
        endpoints.set(runId, token);
        return { url: 'http://127.0.0.1:12345/mcp', token, close: async () => {} };
      } },
  });
  const shutdown = () => executor.closeWarmSessions!({ shutdown: true });
  onTestFinished(async () => { await shutdown(); rmSync(site, { force: true, recursive: true }); });
  function advance(ms: number) {
    now += ms;
    for (const [callback, when] of timers) if (when <= now) { timers.delete(callback); callback(); }
  }
  async function start({ conversationId = 'first', model = 'model-a', resume = false } = {}) {
    const { run } = await lifecycle.start({ contextRef: conversationId });
    const session = 'native-' + conversationId;
    await executor.run({ runId: run.id, agentId: 'claude', cwd: site, prompt: 'hello' }, {
      warmChat: { workspaceId: 'site', principalId: 'owner', siteName: 'My Site', conversationId },
      filesystemRoot: site, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: false },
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
  return { start, finish, lifecycle, executor, shutdown, advance, stop, persist, children, holds, timers, credentials, endpoints };
}

const peer = { type: 'user', uuid: 'external', isReplay: true, origin: { kind: 'peer', name: 'terminal', body: 'hello' }, message: { content: 'envelope' } };

describe.runIf(process.platform !== 'win32')('warm Claude stream-json sessions', () => {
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
      expect(p.child.listenerCount('close')).toBe(1);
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
    for (const conversationId of ['b', 'c', 'd']) await f.start({ conversationId });
    f.advance(3_600_000);
    const oneShot = await f.start({ conversationId: 'extra' });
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
    for (const conversationId of ['a', 'b', 'c', 'd']) {
      const runId = await f.start({ conversationId });
      await f.finish({ runId, process: f.children.at(-1)! });
    }
    const [a, b] = f.children;
    expect(new Set(f.children.map(child => child.scratch)).size).toBe(4);
    expect(new Set(f.children.map(child => child.name)).size).toBe(4);
    expect(new Set(f.endpoints.values()).size).toBe(4);
    await f.finish({ runId: await f.start({ conversationId: 'a', resume: true }), process: a! });
    await f.finish({ runId: await f.start({ conversationId: 'e' }), process: f.children.at(-1)! });
    expect(existsSync(a!.scratch)).toBe(true);
    expect(existsSync(b!.scratch)).toBe(false);
    await f.start({ conversationId: 'b', resume: true });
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
});
