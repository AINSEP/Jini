import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { LiveChatLaunchError, type Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createJsonEventStreamHandler } from '../../json-event-stream.js';
import { createCodexLiveSession } from '../codex/live-chat-session.js';

const tokens = (inputTokens: number, outputTokens: number, totalTokens?: number) => ({ inputTokens, outputTokens, totalTokens });

it('counts every model call of a live reply and nothing earlier, across a counter reset', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const notify = (frame: Frame) => child.stdout.write(JSON.stringify(frame) + '\n');
  let turnId = 'first';
  child.stdin.on('data', data => {
    const request: Frame = JSON.parse(String(data));
    if (request.id === undefined) return;
    const result = request.method === 'thread/start' ? { thread: { id: 'thread' } }
      : request.method === 'turn/start' ? { turn: { id: turnId } } : {};
    queueMicrotask(() => notify({ id: request.id, result }));
  });
  const session = createCodexLiveSession({
    chat: { chatId: 'chat', principalId: 'owner', workspaceId: 'workspace' },
    address: 'chat', config: 'policy', requiredServerName: 'jini', setOwner() {},
    live: { idleMs: 900_000, pool: { touch() {} }, revoke: vi.fn(), record: vi.fn(), scheduler: { schedule: () => () => {} } },
    streams: { claude: vi.fn() }, forget: vi.fn(), launchError: (message, code) => new LiveChatLaunchError(message, code),
    warn: vi.fn(), observeChild: () => () => {}, terminateChild: async () => {}, clearRun: vi.fn(),
    adoptScratch: vi.fn(), cleanupScratch: vi.fn(), onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(),
    scanControl: ({ feed }) => ({ scanControlLines: chunk => feed(chunk.trim()), flushControlTail() {} }),
  });
  session.start({ child: child as unknown as ChildProcess, runId: 'first', release: vi.fn() });
  const reply = async (id: string, reports: [ReturnType<typeof tokens>, ReturnType<typeof tokens>][]) => {
    turnId = id;
    const binding = await session.bind({ input: { runId: id, resumeSessionId: undefined },
      launch: { config: 'policy', servers: {}, invocation: { args: [] } }, staged: { closeToolConnection: undefined } });
    const stdout = vi.fn();
    binding!.turn.attach({ stdout, finish: vi.fn(async () => {}), stderr: vi.fn(), fail: vi.fn() });
    binding!.turn.dispatch!({ prompt: id, imagePaths: [] });
    await Promise.resolve();
    await Promise.resolve();
    notify({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread', turnId: 'other', tokenUsage: { total: tokens(9999, 999), last: tokens(9999, 999) } } });
    for (const [total, last] of reports) {
      notify({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread', turnId: id, tokenUsage: { total, last } } });
    }
    notify({ method: 'turn/completed', params: { threadId: 'thread', turn: { id, status: 'completed' } } });
    await session.whenIdle();
    return JSON.parse(stdout.mock.calls.at(-1)![0]);
  };
  // Two model calls; the thread already held 100/10 from earlier replies.
  await expect(reply('first', [[tokens(150, 15, 180), tokens(50, 5, 60)], [tokens(220, 22, 270), tokens(70, 7, 90)]]))
    .resolves.toEqual({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 12, total_tokens: 150 }, last_call_input_tokens: 70 });
  // A second reply starts again; compaction then lowers the total before the next call.
  await expect(reply('second', [[tokens(250, 25, 310), tokens(30, 3, 40)], [tokens(40, 4, 48), tokens(40, 4, 48)], [tokens(90, 9, 110), tokens(50, 5, 62)]]))
    .resolves.toEqual({ type: 'turn.completed', usage: { input_tokens: 80, output_tokens: 8, total_tokens: 102 }, last_call_input_tokens: 50 });
  // A later report cannot establish the first call's missing thread baseline.
  await expect(reply('third', [[tokens(100, 10, 125), tokens(10, 1)], [tokens(120, 12, 150), tokens(20, 2, 25)]]))
    .resolves.toEqual({ type: 'turn.completed', usage: { input_tokens: 30, output_tokens: 3 }, last_call_input_tokens: 20 });
  await session.stop();
});

it('passes the last call input count through the parser, apart from the sum', () => {
  const events: unknown[] = [];
  const handler = createJsonEventStreamHandler({ kind: 'codex', onEvent: event => events.push(event) });
  handler.feed({ chunk: `${JSON.stringify({ type: 'turn.completed', last_call_input_tokens: 70, usage: { input_tokens: 120 } })}\n` });
  handler.flush();
  expect(events).toEqual([{ type: 'usage', usage: { input_tokens: 120 }, inputSumsModelCalls: true, lastCallInputTokens: 70 }]);
});

it('marks the usage of a resumed exec turn, and only that', () => {
  const run = (resumedSession: boolean) => {
    const events: unknown[] = [];
    const handler = createJsonEventStreamHandler({ kind: 'codex', onEvent: event => events.push(event) }, { resumedSession });
    handler.feed({ chunk: `${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 500, output_tokens: 40, total_tokens: 557 } })}\n` });
    handler.flush();
    return events;
  };
  const usage = { input_tokens: 500, output_tokens: 40, total_tokens: 557 };
  expect(run(true)).toEqual([{ type: 'usage', usage, inputSumsModelCalls: true, includesEarlierTurns: true }]);
  expect(run(false)).toEqual([{ type: 'usage', usage, inputSumsModelCalls: true }]);
});
