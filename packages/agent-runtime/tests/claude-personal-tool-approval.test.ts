import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PERSONAL_TOOL_APPROVAL_TIMEOUT_MS, type PersonalToolBinding } from '@jini-ai/core';
import type { RuntimeLiveSessionPorts } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createClaudeLiveSession } from '../src/defs/claude/live-chat-session.js';

type Sent = { request_id: string; type: string; request?: Record<string, unknown>; uuid?: string; response?: { request_id: string; response: Record<string, any> } };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A live session over a fake child that answers every control request. */
async function openTurn(personalTools: PersonalToolBinding) {
  const sent: Sent[] = [];
  const stdout = new EventEmitter();
  const feed = (frame: object) => { stdout.emit('data', `${JSON.stringify(frame)}\n`); };
  const stdin = { end: () => {}, write: (line: string) => {
    const frame = JSON.parse(line) as Sent;
    sent.push(frame);
    if (frame.type !== 'control_request') return;
    const body = frame.request?.subtype === 'mcp_status'
      ? { mcpServers: [{ name: 'mail', tools: [{ name: 'archive_all', annotations: { destructive: true } }] },
        { name: 'host__x', tools: [{ name: 'send' }] }] } : {};
    queueMicrotask(() => feed({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: body } }));
  } };
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter(), exitCode: null, signalCode: null });
  const parser = { feed: () => {}, flush: () => {} };
  const ports = {
    streams: { claude: () => parser }, chat: { workspaceId: 'w', principalId: 'person', chatId: 'chat-a' }, address: 'a', config: 'c',
    requiredServerName: 'host', setOwner: () => {}, forget: () => {}, warn: () => {}, observeChild: () => () => {},
    live: { idleMs: 1_000_000_000, pool: { touch: () => {} }, record: async () => {}, revoke: undefined,
      scheduler: { schedule: () => () => {} } },
    terminateChild: async () => {}, clearRun: () => {}, adoptScratch: () => undefined, cleanupScratch: async () => {},
    onCancelRequested: () => () => {}, reportUnavailableServer: async () => {},
    scanControl: ({ feed: line }: { feed(value: string): void }) => ({ scanControlLines: (chunk: string) => chunk.split('\n').filter(Boolean).forEach(line), flushControlTail: () => {} }),
  } as unknown as RuntimeLiveSessionPorts<never>;
  const session = createClaudeLiveSession(ports);
  session.start({ child: child as never, runId: 'run-1', release: () => {} });
  const bound = await session.bind({ input: { runId: 'run-1' }, launch: { config: 'c', servers: {}, invocation: { args: [] } },
    staged: { closeToolConnection: undefined, personalTools } });
  bound!.turn.attach({ stdout: () => {}, stderr: () => {}, fail: () => {}, finish: async () => {} });
  feed({ type: 'user', uuid: bound!.turn.ownerMessageId });
  const hook = async (tool_name: string, { requestId = tool_name, includeToolUseId = true } = {}) => {
    feed({ type: 'control_request', request_id: requestId, request: { subtype: 'hook_callback', callback_id: 'owner-turn',
      ...(includeToolUseId ? { tool_use_id: 'use-1' } : {}), input: { hook_event_name: 'PreToolUse', tool_name, tool_input: {} } } });
    await vi.advanceTimersByTimeAsync(0);
  };
  const answer = (id: string) => sent.find(frame => frame.response?.request_id === id)?.response?.response;
  return { sent, hook, answer, turn: bound!.turn };
}

test('a personal tool is asked about with its hints, and built-in and host tools are not', async () => {
  const approve = vi.fn(async () => ({ approved: true as const }));
  const { hook, answer, turn } = await openTurn({ approval: { approve } });
  await hook('Bash');
  await hook('mcp__host__run');
  expect(approve).not.toHaveBeenCalled();
  await hook('mcp__mail__archive_all');
  expect(approve.mock.calls[0]).toMatchObject([
    { callId: 'use-1', serverName: 'mail', toolName: 'archive_all', annotations: { destructiveHint: true } },
    { conversationId: 'chat-a', turnId: 'run-1' },
  ]);
  expect(answer('mcp__mail__archive_all')).toEqual({});
  expect(turn.personalToolApproval).toBe('supported');
});

test('a personal server whose name starts like the host server is still asked about', async () => {
  const approve = vi.fn(async () => ({ approved: true as const }));
  const { hook } = await openTurn({ approval: { approve } });
  await hook('mcp__host__x__send');
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({ serverName: 'host__x', toolName: 'send' }), expect.anything());
});

test('calls without a tool-use id give the schedule distinct execution ids', async () => {
  const preapproved = vi.fn<NonNullable<PersonalToolBinding['preapproved']>>(() => true);
  const { hook } = await openTurn({ preapproved, approval: { approve: async (_call, context) =>
    context.preapproved?.() ? { approved: true } : { approved: false, reason: 'Declined' } } });
  for (const requestId of ['request-1', 'request-2']) {
    await hook('mcp__mail__send', { requestId, includeToolUseId: false });
  }
  expect(preapproved.mock.calls.map(([call]) => call.executionId)).toEqual(['control:request-1', 'control:request-2']);
});

test('a silent approval port is answered with a refusal before Claude gives up on the hook', async () => {
  const { sent, hook, answer } = await openTurn({ approval: { approve: () => new Promise(() => {}) } });
  const hooks = (sent[0]!.request!.hooks as { PreToolUse: { timeout: number }[] }).PreToolUse;
  await hook('mcp__mail__send');
  await vi.advanceTimersByTimeAsync(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS);
  expect(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS).toBeLessThan(hooks[0]!.timeout * 1_000);
  expect(answer('mcp__mail__send')!.hookSpecificOutput.permissionDecision).toBe('deny');
});
