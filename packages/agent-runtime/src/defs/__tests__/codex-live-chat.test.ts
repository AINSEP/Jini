import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { LiveChatLaunchError, type Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { launchCodexAppServer } from '../codex/live-launch.js';
import { createCodexLiveSession } from '../codex/live-chat-session.js';

it('reuses one app-server through a completed turn and an interrupted turn before idle sleep', async () => {
  const overlay = ['-c', 'developer_instructions="Use the workspace."'];
  const launch = launchCodexAppServer({ argv: ['exec', '--json', '--sandbox', 'workspace-write', '--add-dir', '/workspace', ...overlay] })!;
  const resume = launchCodexAppServer({ argv: ['exec', 'resume', '--json', '-c', 'sandbox_mode="workspace-write"', 'thread', ...overlay] })!;
  expect(resume.args).toEqual(['app-server', '-c', 'sandbox_mode="workspace-write"', ...overlay]);
  expect(launch.comparable).toEqual(resume.comparable);
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const requests: Frame[] = [];
  const notify = (frame: Frame) => child.stdout.write(JSON.stringify(frame) + '\n');
  child.stdin.on('data', data => {
    const request: Frame = JSON.parse(String(data));
    requests.push(request);
    if (request.id === undefined) return;
    const result = request.method === 'thread/start' ? { thread: { id: 'thread' }, approvalPolicy: 'untrusted' }
      : request.method === 'turn/start' ? { turn: { id: 'turn' } } : {};
    queueMicrotask(() => notify({ id: request.id, result }));
  });

  let sleep: (() => void) | undefined;
  const terminate = vi.fn(async () => {});
  const release = vi.fn();
  const session = createCodexLiveSession({
    chat: { chatId: 'chat', principalId: 'owner', workspaceId: 'workspace' },
    address: 'chat', config: 'policy', requiredServerName: 'jini', setOwner() {},
    live: { idleMs: 900_000, pool: { touch() {} }, revoke: vi.fn(), record: vi.fn(),
      scheduler: { schedule({ delayMs, callback }) {
        if (delayMs === 900_000) sleep = callback;
        return () => { if (sleep === callback) sleep = undefined; };
      } } },
    streams: { claude: vi.fn() }, forget: vi.fn(), launchError: (message, code) => new LiveChatLaunchError(message, code),
    warn: vi.fn(), observeChild: () => () => {}, terminateChild: terminate, clearRun: vi.fn(),
    adoptScratch: vi.fn(), cleanupScratch: vi.fn(), onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(),
    scanControl: ({ feed }) => ({ scanControlLines: chunk => feed(chunk.trim()), flushControlTail() {} }),
  });
  session.start({ child: child as unknown as ChildProcess, runId: 'one', release });
  for (const runId of ['one', 'two']) {
    const binding = await session.bind({ input: { runId, resumeSessionId: runId === 'two' ? 'thread' : undefined },
      launch: { config: 'policy', servers: {}, invocation: { args: resume.args } }, staged: { closeToolConnection: undefined } });
    const finish = vi.fn(async () => {});
    const stdout = vi.fn();
    binding!.turn.attach({ stdout, finish, stderr: vi.fn(), fail: vi.fn() });
    binding!.turn.dispatch!({ prompt: runId, imagePaths: [] });
    await Promise.resolve();
    await Promise.resolve();
    notify({ method: 'item/agentMessage/delta', params: { threadId: 'thread', turnId: 'turn', delta: runId } });
    // The app server acknowledges cancellation before it emits the terminal turn event.
    if (runId === 'two') await binding!.turn.stop();
    const status = runId === 'two' ? 'interrupted' : 'completed';
    notify({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status } } });
    await session.whenIdle();
    expect(stdout.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      { type: 'thread.started', thread_id: 'thread' }, { type: 'agent_message.delta', delta: runId }, { type: 'turn.completed', usage: {} },
    ]);
    expect(finish).toHaveBeenCalledExactlyOnceWith(status === 'completed' ? 0 : 1, null);
  }
  expect(requests.map(frame => frame.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start', 'turn/start', 'turn/interrupt']);
  expect(requests.filter(frame => frame.method === 'turn/start').map(frame => (frame.params as Frame).approvalPolicy))
    .toEqual(['untrusted', 'untrusted']);
  expect(requests.at(-1)?.params).toEqual({ threadId: 'thread', turnId: 'turn' });
  sleep!();
  await session.stop();
  expect(terminate).toHaveBeenCalledExactlyOnceWith({ child, runId: 'two' });
  expect(release).toHaveBeenCalledTimes(1);
});
