import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { LiveChatLaunchError, type Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { codexResumeOverrides, launchCodexAppServer } from '../codex/live-launch.js';
import { createCodexLiveSession } from '../codex/live-chat-session.js';

/** Resumes a thread through a fake app-server, sends one turn and returns the requests. */
async function resumeWith(argv: string[]) {
  const launch = launchCodexAppServer({ argv })!;
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const requests: Frame[] = [];
  child.stdin.on('data', data => {
    const request: Frame = JSON.parse(String(data));
    requests.push(request);
    if (request.id === undefined) return;
    const result = request.method === 'thread/resume' ? { thread: { id: 'thread' }, approvalPolicy: 'on-request' }
      : request.method === 'turn/start' ? { turn: { id: 'turn' } } : {};
    queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result }) + '\n'));
  });
  const session = createCodexLiveSession({
    chat: { chatId: 'chat', principalId: 'owner', workspaceId: 'workspace' },
    address: 'chat', config: 'policy', requiredServerName: 'jini', setOwner() {},
    live: { idleMs: 900_000, pool: { touch() {} }, revoke: vi.fn(), record: vi.fn(), scheduler: { schedule: () => () => {} } },
    streams: { claude: vi.fn() }, forget: vi.fn(), launchError: (message, code) => new LiveChatLaunchError(message, code),
    warn: vi.fn(), observeChild: () => () => {}, terminateChild: vi.fn(async () => {}), clearRun: vi.fn(),
    adoptScratch: vi.fn(), cleanupScratch: vi.fn(), onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(),
    scanControl: ({ feed }) => ({ scanControlLines: chunk => feed(chunk.trim()), flushControlTail() {} }),
  });
  session.start({ child: child as unknown as ChildProcess, runId: 'one', release: vi.fn() });
  const binding = await session.bind({ input: { runId: 'one', resumeSessionId: 'thread' },
    launch: { config: 'policy', servers: {}, invocation: { args: launch.args } }, staged: { closeToolConnection: undefined } });
  binding!.turn.attach({ stdout: vi.fn(), finish: vi.fn(async () => {}), stderr: vi.fn(), fail: vi.fn() });
  binding!.turn.dispatch!({ prompt: 'Hello', imagePaths: [] });
  await vi.waitFor(() => expect(requests.map(frame => frame.method)).toContain('turn/start'));
  await session.stop();
  const params = (method: string) => requests.find(frame => frame.method === method)!.params as Frame;
  return { resume: params('thread/resume'), turn: params('turn/start') };
}

it('sends the launch approval policy and sandbox when resuming, taking the last value of each', async () => {
  const { resume, turn } = await resumeWith(['exec', 'resume', '--json', '-c', 'sandbox_mode="workspace-write"',
    '-c', 'approval_policy=never', 'thread', '-c', 'sandbox_mode="read-only"']);
  expect(resume).toEqual({ threadId: 'thread', approvalPolicy: 'never', sandbox: 'read-only' });
  // Turns keep reasserting what the server reports for the resumed thread.
  expect(turn.approvalPolicy).toBe('on-request');
});

it('sends only the thread ID when the launch sets neither value', async () => {
  const { resume } = await resumeWith(['exec', 'resume', '--json', 'thread']);
  expect(resume).toEqual({ threadId: 'thread' });
});

it.each([
  'approval_policy={granular={}}', 'approval_policy.granular.rules=true', 'sandbox_mode="open"',
])('keeps the exec invocation when the request cannot express %s', setting => {
  expect(launchCodexAppServer({ argv: ['exec', 'resume', '--json', '-c', setting, 'thread'] })).toBeUndefined();
  expect(codexResumeOverrides({ args: ['app-server', '-c', setting] })).toBeUndefined();
});
