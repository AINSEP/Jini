import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import * as deleteHook from '../../defs/opencode/delete-hook.js';
import { attachAcpSession } from '../acp/session.js';
import { createOpenCodeAcpLiveSession, createStdioLiveSession } from '../live-process-session.js';

function startStream() {
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdout, stderr: new PassThrough(), exitCode: null, signalCode: null });
  const terminateChild = vi.fn(async () => {});
  let sleep: (() => void) | undefined;
  const session = createStdioLiveSession({
    streams: { claude: vi.fn() },
    chat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' },
    address: 'chat', config: 'same-policy', requiredServerName: 'jini', setOwner: vi.fn(),
    live: { idleMs: 900_000, scheduler: { schedule: ({ callback }) => {
      sleep = callback;
      return () => { sleep = undefined; };
    } }, pool: { touch: vi.fn() }, record: vi.fn(), revoke: undefined },
    forget: vi.fn(), launchError: vi.fn(), warn: vi.fn(), observeChild: () => () => {}, terminateChild,
    clearRun: vi.fn(), adoptScratch: () => undefined, cleanupScratch: vi.fn(),
    onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(),
    scanControl: ({ feed }) => {
      let buffered = '';
      return { scanControlLines(chunk) {
        const lines = (buffered + chunk).split('\n');
        buffered = lines.pop()!;
        lines.forEach(feed);
      }, flushControlTail() { feed(buffered); } };
    },
  });
  const process = child as unknown as ChildProcess;
  session.start({ child: process, runId: 'one', release: vi.fn() });
  return { session, stdout, process, terminateChild, idle: () => sleep!() };
}

it('delivers a final result without a newline when the child closes', async () => {
  const { session, stdout, process } = startStream();
  const bound = await session.bind({ input: { runId: 'one' }, launch: { config: 'same-policy', servers: {}, invocation: { args: [] } }, staged: { closeToolConnection: undefined } });
  const finish = vi.fn(async () => {});
  const output = vi.fn();
  bound!.turn.attach({ stdout: output, stderr: vi.fn(), fail: vi.fn(), finish });
  const frame = JSON.stringify({ type: 'result', result: 'done' });
  stdout.write(frame);
  process.emit('close', 0, null);
  await session.whenIdle();
  expect(output).toHaveBeenCalledExactlyOnceWith(frame + '\n');
  expect(finish).toHaveBeenCalledExactlyOnceWith(0, null);
  expect(stdout.listenerCount('data')).toBe(0);
});

describe('duplex stream JSON', () => {
  it('routes two results through the same child and terminates on idle sleep', async () => {
    const { session, stdout, process, terminateChild, idle } = startStream();
    for (const runId of ['one', 'two']) {
      const bound = await session.bind({ input: { runId }, launch: { config: 'same-policy', servers: {}, invocation: { args: [] } }, staged: { closeToolConnection: undefined } });
      const finish = vi.fn(async () => {});
      const onStdout = vi.fn();
      expect(bound?.child).toBe(process);
      expect(bound?.turn.promptInputFormat).toBe('stream-json');
      bound!.turn.attach({ stdout: onStdout, stderr: vi.fn(), fail: vi.fn(), finish });
      const frame = JSON.stringify({ type: 'result', session_id: 'upstream', result: runId }) + '\n';
      stdout.write(frame.slice(0, 10));
      expect(finish).not.toHaveBeenCalled();
      stdout.write(frame.slice(10));
      await session.whenIdle();
      expect(finish).toHaveBeenCalledExactlyOnceWith(0, null);
      expect(onStdout).toHaveBeenCalledExactlyOnceWith(frame);
    }
    expect(terminateChild).not.toHaveBeenCalled();
    idle();
    await session.stop();
    expect(terminateChild).toHaveBeenCalledExactlyOnceWith({ child: process, runId: 'two' });
  });
});

function approvalSession() {
  const warn = vi.fn();
  const session = createOpenCodeAcpLiveSession({
    streams: { claude: vi.fn() },
    chat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' },
    address: 'chat', config: 'same-policy', requiredServerName: 'tools', setOwner: vi.fn(),
    live: { idleMs: 100, scheduler: { schedule: () => () => {} }, pool: { touch: vi.fn() }, record: vi.fn(), revoke: undefined },
    forget: vi.fn(), launchError: vi.fn(), warn, observeChild: () => () => {}, terminateChild: vi.fn(),
    clearRun: vi.fn(), adoptScratch: () => undefined, cleanupScratch: vi.fn(),
    onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(), scanControl: vi.fn(),
  });
  return { session, warn };
}

it.each([
  { name: 'refuses when a required hook is unavailable', ready: false, waived: false, configured: true, refused: true, warned: true },
  { name: 'reports an unavailable hook when the owner permits the turn', ready: false, waived: true, configured: true, refused: false, warned: true },
  { name: 'sends the prompt when the hook is ready', ready: true, waived: false, configured: true, refused: false, warned: false },
  { name: 'sends the prompt when delete approval is off', ready: false, waived: false, configured: false, refused: false, warned: false },
])('$name', async ({ ready, waived, configured, refused, warned }) => {
  const factory = vi.spyOn(deleteHook, 'createOpenCodeDeleteHook').mockReturnValue({
    prepare: async env => env, begin: vi.fn(), isReady: () => ready, end: vi.fn(), close: vi.fn(async () => {}),
  });
  const { session, warn } = approvalSession();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const frames: Array<{ method: string }> = [];
  stdin.on('data', (chunk: Buffer) => { frames.push(JSON.parse(chunk.toString())); });
  const child = Object.assign(new EventEmitter(), {
    stdin, stdout, stderr: new PassThrough(), exitCode: null, signalCode: null, kill: vi.fn(() => true),
  }) as unknown as ChildProcess;
  const binding: LiveBinding = {
    input: { runId: 'turn' },
    launch: { config: 'same-policy', servers: {}, invocation: { args: [] } },
    staged: { closeToolConnection: undefined, allowDeleteWithoutApproval: waived,
      ...(configured ? { nativeDeleteApproval: { requestApproval: async () => ({ approved: true }) } } : {}) },
  };
  let controller: ReturnType<typeof attachAcpSession> | undefined;
  try {
    await session.prepareEnvironment!({ env: {}, staged: binding.staged });
    session.start({ child, runId: 'turn', release: vi.fn() });
    const bound = await session.bind(binding);
    const rpc = bound!.turn.rpc!;
    const send = vi.fn();
    controller = attachAcpSession({ child, prompt: 'hello agent', send }, {
      live: { state: rpc.acpState, onTurnEnd: vi.fn() },
      ...(rpc.onPromptReady ? { onPromptReady: rpc.onPromptReady } : {}),
      ...(rpc.nativeDeleteReady ? { nativeDeleteReady: rpc.nativeDeleteReady } : {}),
    });
    for (const [id, result] of [[1, {}], [2, { sessionId: 'session' }]]) {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}
`);
    }
    expect(frames.map(({ method }) => method)).toEqual(refused
      ? ['initialize', 'session/new']
      : ['initialize', 'session/new', 'session/prompt']);
    expect(controller.hasFatalError()).toBe(refused);
    const message = 'The agent could not load its native delete approval hook. Check that the agent CLI supports native delete approval and that the hook is enabled, then try again.';
    expect(send.mock.calls.filter(([event]) => event.event === 'error')).toEqual(refused ? [[{
      event: 'error', payload: { message, error: { code: 'DELETE_APPROVAL_UNAVAILABLE', message, retryable: false } },
    }]] : []);
    expect(warn.mock.calls).toEqual(warned ? [[{
      message: 'The agent did not load its native delete approval hook. Check the agent CLI configuration before relying on delete approval.',
    }]] : []);
  } finally {
    controller?.detach?.();
    await session.stop();
    factory.mockRestore();
  }
});
