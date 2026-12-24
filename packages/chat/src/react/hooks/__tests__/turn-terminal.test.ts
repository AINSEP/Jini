import { __resetComposerDraftCacheForTests } from '../composer-draft-cache.js';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRunStream } from '../useRunStream.js';
import { useConversation } from '../useConversation.js';
import { useChatPane } from '../../features/chat-pane/hooks/useChatPane.hooks.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';
import { acceptedInputUserEvent } from '../../../core/accepted-input.js';

beforeEach(() => __resetComposerDraftCacheForTests());

const reply = [{ kind: 'text' as const, text: 'Finished answer' }];

describe('turn terminal receipt', () => {
  it.each(['succeeded', 'failed', 'canceled'] as const)('releases %s before start/disposal resolves and fences late callbacks', async status => {
    const transport = createFakeChatTransport();
    const start = transport.startRun;
    let dispose!: () => void;
    const cleanup = new Promise<void>(resolve => { dispose = resolve; });
    transport.startRun = async (input, handlers) => { const accepted = await start(input, handlers); await cleanup; return accepted; };
    const { result } = renderHook(() => useRunStream({ transport }));
    let sending!: ReturnType<typeof result.current.start>;
    act(() => { sending = result.current.start({ history: [], userMessageId: 'original', attemptId: 'attempt' }); });
    await act(async () => {
      transport.calls[0]!.handlers.onTerminal!({ runId: 'run-1', status, events: reply });
      expect(await sending).toEqual({ runId: 'run-1' });
    });
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.status).toBe({ succeeded: 'done', failed: 'error', canceled: 'canceled' }[status]);
    act(() => {
      const { handlers } = transport.calls[0]!;
      handlers.onEvent({ kind: 'text', text: 'late' });
      handlers.onCheckpoint?.({ id: 'reply', role: 'assistant', content: 'late', runStatus: 'running' });
      handlers.onError(new Error('cleanup failed'));
      handlers.onDone([]);
    });
    expect(result.current.events).toEqual(reply);
    await act(() => result.current.cancelAndWait());
    expect(transport.stoppedRunIds).toEqual([]);
    await act(async () => { dispose(); await cleanup; });
    expect(result.current.events).toEqual(reply);
  });

  it('unlocks the pane and flushes its existing queue without onDone or CLI disposal', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents: [{ id: 'engine', name: 'Engine' }] }));
    act(() => result.current.composer.setDraft('first'));
    await act(() => result.current.send());
    act(() => result.current.composer.setDraft('queued'));
    await act(() => result.current.send());
    const queued = result.current.queuedMessages[0]!;
    await act(async () => { transport.calls[0]!.handlers.onTerminal!({ status: 'succeeded', events: reply }); });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.userMessageId).toBe(queued.id);
    expect(result.current.conversation.messages.find(message => message.runId === 'run-1')?.runStatus).toBe('succeeded');
  });

  it('retries the original user ID, attachments and grant context with a fresh attempt ID', async () => {
    const transport = createFakeChatTransport();
    const context = { attachmentGrants: ['grant-1'], scope: 'chat' };
    const attachments = [{ path: 'attachment:one', name: 'one.pdf', kind: 'file' as const }];
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('read this', { context, attachments, folders: ['/workspace'] }));
    act(() => transport.calls[0]!.handlers.onTerminal!({ status: 'failed', events: [], error: new Error('failed') }));
    await act(() => result.current.retry(result.current.messages[1]!.id));
    const [original, retried] = transport.calls.map(call => call.input);
    expect(retried!.userMessageId).toBe(original!.userMessageId);
    expect(retried!.attemptId).not.toBe(original!.attemptId);
    expect(retried!.attachments).toEqual(attachments);
    expect(retried!.folders).toEqual(['/workspace']);
    expect(retried!.context).toBe(context);
  });

  it('resolves retry grants through the injected host port after remount', async () => {
    const transport = createFakeChatTransport();
    const context = { attachmentGrants: ['restored-grant'] };
    const resolveRetryContext = vi.fn(() => context);
    const { result } = renderHook(() => useConversation({ transport, resolveRetryContext, initialMessages: [
      { id: 'original', role: 'user', content: 'read file', attachments: [{ path: 'attachment:one', name: 'one', kind: 'file' }] },
      { id: 'failed', role: 'assistant', content: '', runStatus: 'failed' },
    ] }));
    await act(() => result.current.retry('failed'));
    expect(resolveRetryContext).toHaveBeenCalledWith({ userMessageId: 'original' }, {});
    expect(transport.calls[0]!.input.context).toBe(context);
    expect(transport.calls[0]!.input.userMessageId).toBe('original');
  });

  it('passes no typed or ownership claim from a stored message to a retry', async () => {
    const resolveRetryContext = vi.fn(() => undefined);
    const events = [acceptedInputUserEvent({ input: { id: 'original', text: '/review', leadingCommandTyped: true, allTextOwn: true } }, { receipt: 'accepted' })];
    const { result } = renderHook(() => useConversation({ transport: createFakeChatTransport(), resolveRetryContext, initialMessages: [
      { id: 'original', role: 'user', content: '/review', events },
      { id: 'failed', role: 'assistant', content: '', runStatus: 'failed' },
    ] }));
    await act(() => result.current.retry('failed'));
    expect(resolveRetryContext).toHaveBeenCalledWith({ userMessageId: 'original' }, {});
  });
});

it('retains a refused request identity and attachment grants when the composer retries it', async () => {
  const transport = createFakeChatTransport();
  const start = transport.startRun;
  const context = { attachmentGrants: ['grant-1'] };
  const refused: Parameters<typeof start>[0][] = [];
  transport.startRun = async (input, handlers) => {
    refused.push(input);
    if (refused.length === 1) throw new Error('restart not ready');
    return start(input, handlers);
  };
  const { result } = renderHook(() => useConversation({ transport }));
  const attachments = [{ path: 'attachment:one', name: 'one', kind: 'file' as const }];
  await act(() => result.current.sendMessage('same request', { attachments, context }));
  expect(result.current.messages).toEqual([]);
  await act(() => result.current.sendMessage('same request', { attachments }));
  expect(refused[1]!.userMessageId).toBe(refused[0]!.userMessageId);
  expect(refused[1]!.attemptId).not.toBe(refused[0]!.attemptId);
  expect(refused[1]!.context).toBe(context);
  expect(refused[1]!.attachments).toEqual(attachments);
});

it('a terminal receipt releases Send now even while the stop acknowledgement waits on cleanup', async () => {
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useRunStream({ transport }));
  await act(() => result.current.start({ history: [] }));
  let dispose!: () => void;
  transport.stopRun = vi.fn(() => new Promise<void>(resolve => { dispose = resolve; }));
  let stopping!: Promise<void>;
  act(() => { stopping = result.current.cancelAndWait(); });
  await act(async () => {
    await Promise.resolve();
    transport.calls[0]!.handlers.onTerminal!({ status: 'succeeded', events: reply });
    await stopping;
  });
  expect(result.current.status).toBe('done');
  expect(transport.stopRun).toHaveBeenCalledTimes(1);
  await act(async () => { dispose(); });
});

it('keeps a completed reply successful when Send now was waiting for cancellation', async () => {
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useChatPane({ transport, agents: [{ id: 'engine', name: 'Engine' }] }));
  act(() => result.current.composer.setDraft('first'));
  await act(() => result.current.send());
  act(() => result.current.composer.setDraft('queued'));
  await act(() => result.current.send());
  let dispose!: () => void;
  transport.stopRun = () => new Promise<void>(resolve => { dispose = resolve; });
  let sending!: Promise<void>;
  act(() => { sending = result.current.sendQueuedMessageNow({ id: result.current.queuedMessages[0]!.id }); });
  await act(async () => {
    await Promise.resolve();
    transport.calls[0]!.handlers.onTerminal!({ status: 'succeeded', events: reply });
    await sending;
  });
  expect(transport.calls).toHaveLength(2);
  expect(result.current.conversation.messages.find(message => message.runId === 'run-1'))
    .toMatchObject({ content: 'Finished answer', runStatus: 'succeeded' });
  await act(async () => { dispose(); });
});

it('ignores cleanup rejection and terminal callbacks from a superseded attempt', async () => {
  const transport = createFakeChatTransport();
  const start = transport.startRun;
  let rejectCleanup!: (error: Error) => void;
  const cleanup = new Promise<{ runId: string }>((_resolve, reject) => { rejectCleanup = reject; });
  transport.startRun = (input, handlers) => { void start(input, handlers); return cleanup; };
  const { result } = renderHook(() => useRunStream({ transport }));
  let sending!: ReturnType<typeof result.current.start>;
  act(() => { sending = result.current.start({ history: [] }); });
  await act(async () => {
    transport.calls[0]!.handlers.onTerminal!({ runId: 'run-1', status: 'succeeded', events: reply });
    await sending;
    rejectCleanup(new Error('disposal failed'));
    await Promise.resolve();
  });
  expect(result.current.status).toBe('done');
  expect(result.current.error).toBeNull();
  transport.startRun = start;
  await act(() => result.current.start({ history: [] }));
  act(() => transport.calls[0]!.handlers.onTerminal!({ status: 'failed', events: [] }));
  expect(result.current.runId).toBe('run-2');
  expect(result.current.isStreaming).toBe(true);
  expect(result.current.events).toEqual([]);
});

it('does not retry or consume the original attachments while readiness is resolving', async () => {
  const transport = createFakeChatTransport();
  const attachments = [{ path: 'attachment:one', name: 'one', kind: 'file' as const }];
  const { result, rerender } = renderHook(({ turnReady }) => useConversation({ transport, turnReady, initialMessages: [
    { id: 'original', role: 'user', content: 'original', attachments },
    { id: 'failed', role: 'assistant', content: '', runStatus: 'failed' },
  ] }), { initialProps: { turnReady: false } });
  await act(() => result.current.retry('failed'));
  expect(transport.calls).toHaveLength(0);
  expect(result.current.messages[0]!.attachments).toEqual(attachments);
  rerender({ turnReady: true });
  await act(() => result.current.retry('failed'));
  expect(transport.calls[0]!.input.userMessageId).toBe('original');
  expect(transport.calls[0]!.input.attachments).toEqual(attachments);
});

it('does not resurrect original grant context after the host removes it', async () => {
  const transport = createFakeChatTransport();
  const resolveRetryContext = vi.fn(() => undefined);
  const { result } = renderHook(() => useConversation({ transport, resolveRetryContext }));
  await act(() => result.current.sendMessage('original', { context: { attachmentGrants: ['revoked'] } }));
  act(() => transport.fail(new Error('failed')));
  await act(() => result.current.retry(result.current.messages[1]!.id));
  expect(transport.calls[1]!.input.context).toBeUndefined();
  expect(resolveRetryContext).toHaveBeenCalledWith({ userMessageId: transport.calls[0]!.input.userMessageId }, {});
  expect(JSON.stringify(result.current.messages)).not.toContain('revoked');
});

it('keeps an accepted terminal reply when disposal throws before startRun returns', async () => {
  const transport = createFakeChatTransport();
  transport.startRun = (_input, handlers) => {
    handlers.onTerminal!({ runId: 'accepted', status: 'succeeded', events: reply });
    throw new Error('synchronous disposal failure');
  };
  const { result } = renderHook(() => useConversation({ transport }));
  await act(() => result.current.sendMessage('original'));
  expect(result.current.messages).toHaveLength(2);
  expect(result.current.messages[1]).toMatchObject({ runId: 'accepted', runStatus: 'succeeded', content: 'Finished answer' });
  expect(result.current.sendError).toBeNull();
});
