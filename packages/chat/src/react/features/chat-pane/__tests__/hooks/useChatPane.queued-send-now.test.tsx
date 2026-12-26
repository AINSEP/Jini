import type { ChatPaneAttachmentUploadOptions } from '../../types.js';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { createChatQueueMemory } from '../../hooks/queue-memory.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';
import { useQueuedMessages, type UseQueuedMessagesOptions } from '../../hooks/useQueuedMessages.hooks.js';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const agents = [{ id: 'codex', name: 'Codex', available: true }];
const attachment = { path: 'attachment:queued', name: 'queued.txt', kind: 'file' as const };

async function queuedPane({ reporter }: { reporter?: Pick<ErrorReporter, 'record'> } = {}) {
  const transport = createFakeChatTransport();
  const view = renderHook(({ conversationId }) => useChatPane({ transport, agents, conversationId, ...(reporter ? { reporter } : {}) }),
    { initialProps: { conversationId: 'chat-a' } });
  act(() => view.result.current.composer.setDraft('original'));
  await act(() => view.result.current.send());
  act(() => {
    view.result.current.composer.setDraft('first queued');
    view.result.current.composer.addAttachment(attachment);
    view.result.current.composer.addFolders({ folders: ['/queued-folder'] });
  });
  await act(() => view.result.current.send());
  act(() => view.result.current.composer.setDraft('second queued'));
  await act(() => view.result.current.send());
  act(() => view.result.current.composer.setDraft('third queued'));
  await act(() => view.result.current.send());
  act(() => view.result.current.composer.setDraft('still composing'));
  return { transport, ...view };
}

describe('queued Send now', () => {
  beforeEach(() => __resetComposerDraftCacheForTests());

  it('awaits stop and terminal status, sends only the selection once, and preserves draft and queue order', async () => {
    const { transport, result } = await queuedPane();
    const stop = deferred<void>();
    transport.stopRun = vi.fn(() => stop.promise);
    transport.fetchRunStatus = vi.fn(async () => 'canceled' as const);
    const selected = result.current.queuedMessages[0]!;
    let sending!: Promise<void>;
    act(() => { sending = result.current.sendQueuedMessageNow({ id: selected.id }); });
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    await waitFor(() => expect(transport.stopRun).toHaveBeenCalledTimes(1));
    expect(transport.calls).toHaveLength(1);
    await act(async () => { stop.resolve(); await sending; });
    expect(transport.fetchRunStatus).toHaveBeenCalledWith('run-1');
    expect(transport.calls).toHaveLength(2);
    const input = transport.calls[1]!.input;
    expect(input.history.at(-1)).toMatchObject({ id: selected.id, content: 'first queued' });
    expect(input.attachments).toEqual([attachment]);
    expect(input.folders).toEqual(['/queued-folder']);
    expect(result.current.queuedMessages.map(message => message.text)).toEqual(['second queued', 'third queued']);
    expect(result.current.composer.draft).toBe('still composing');
  });

  it('reserves synchronously against natural completion and a second selection', async () => {
    const { transport, result } = await queuedPane();
    const stop = deferred<void>();
    transport.stopRun = vi.fn(() => stop.promise);
    const [first, second, third] = result.current.queuedMessages;
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendQueuedMessageNow({ id: second!.id });
      transport.finish();
    });
    await act(() => result.current.sendQueuedMessageNow({ id: first!.id }));
    expect(transport.calls).toHaveLength(1);
    await act(async () => { stop.resolve(); await sending; });
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('second queued');
    expect(result.current.queuedMessages.map(message => message.id)).toEqual([first!.id, third!.id]);
    expect(result.current.conversation.messages.find(message => message.runId === 'run-1')?.runStatus).toBe('succeeded');
  });

  it.each(['stop', 'send'] as const)('retains selected input and draft after %s failure and allows retry', async failure => {
    const { transport, result } = await queuedPane();
    const selected = result.current.queuedMessages[0]!;
    const start = transport.startRun;
    if (failure === 'stop') transport.stopRun = vi.fn().mockRejectedValueOnce(new Error('stop refused')).mockResolvedValue(undefined);
    else transport.startRun = vi.fn().mockRejectedValueOnce(new Error('send refused')).mockImplementation(start);
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    expect(result.current.queuedMessages[0]).toEqual(selected);
    expect(result.current.queuedMessageError).toBeInstanceOf(Error);
    expect(result.current.composer.draft).toBe('still composing');
    expect(transport.calls).toHaveLength(1);
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    expect(transport.calls).toHaveLength(2);
    expect(result.current.queuedMessageError).toBeNull();
    expect(result.current.queuedMessages.map(message => message.text)).toEqual(['second queued', 'third queued']);
  });

  it('does not send into a conversation switched during cancellation', async () => {
    const { transport, result, rerender } = await queuedPane();
    const stop = deferred<void>();
    transport.stopRun = () => stop.promise;
    let sending!: Promise<void>;
    act(() => { sending = result.current.sendQueuedMessageNow({ id: result.current.queuedMessages[0]!.id }); });
    rerender({ conversationId: 'chat-b' });
    await act(async () => { stop.resolve(); await sending; });
    expect(transport.calls).toHaveLength(1);
    expect(result.current.queuedMessages).toEqual([]);
  });

  it('gives waiting messages back to their own chat, with their files', async () => {
    const { transport, result, rerender } = await queuedPane();
    const waiting = result.current.queuedMessages;
    act(() => rerender({ conversationId: 'chat-b' }));
    expect(result.current.queuedMessages).toEqual([]);
    act(() => rerender({ conversationId: 'chat-a' }));
    expect(result.current.queuedMessages).toEqual(waiting);
    expect(transport.calls).toHaveLength(1);
  });

  it('keeps a waiting message in host memory across a per-chat remount', async () => {
    const transport = createFakeChatTransport();
    const queueMemory = createChatQueueMemory();
    const mount = (conversationId: string) => renderHook(() => useChatPane({ transport, agents, conversationId, queueMemory }));
    const first = mount('chat-a');
    act(() => first.result.current.composer.setDraft('original'));
    await act(() => first.result.current.send());
    act(() => first.result.current.composer.setDraft('waiting'));
    await act(() => first.result.current.send());
    first.unmount();
    mount('chat-b').unmount();
    expect(transport.calls).toHaveLength(1);
    mount('chat-a');
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]!.input.conversationId).toBe('chat-a');
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('waiting');
  });

  it('removal while cancellation waits cannot send the removed input or remove its neighbor', async () => {
    const { transport, result } = await queuedPane();
    const stop = deferred<void>();
    transport.stopRun = () => stop.promise;
    const [selected, ...remaining] = result.current.queuedMessages;
    let sending!: Promise<void>;
    act(() => { sending = result.current.sendQueuedMessageNow({ id: selected!.id }); });
    act(() => result.current.cancelQueuedMessage({ id: selected!.id }));
    expect(result.current.queuedMessages.map(message => message.id)).toEqual(remaining.map(message => message.id));
    await act(async () => { stop.resolve(); await sending; });
    // The remaining input may flush normally, but the removed input must never be sent.
    expect(transport.calls.slice(1).flatMap(call => call.input.history.filter(message => message.role === 'user'))
      .some(message => message.id === selected!.id)).toBe(false);
  });

  it('keeps sanitized metadata on the same accepted input', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents,
      redactUserText: ({ text }) => ({ text: text.replace('secret', '[redacted]'), secretRedacted: text.includes('secret'), count: text.includes('secret') ? 1 : 0 }),
    }));
    act(() => result.current.composer.setDraft('original'));
    await act(() => result.current.send());
    act(() => result.current.composer.setDraft('secret queued'));
    await act(() => result.current.send());
    const selected = result.current.queuedMessages[0]!;
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    expect(transport.calls[1]!.input.history.at(-1)).toMatchObject({ id: selected.id,
      content: '[redacted] queued', secretRedaction: { secretRedacted: true, count: 1 } });
  });
});

describe('queue ownership during Send now', () => {
  beforeEach(() => __resetComposerDraftCacheForTests());

  it('cannot replay or locally remove input already accepted by the running agent', async () => {
    const transport = createFakeChatTransport();
    transport.stopRun = vi.fn(async () => {});
    const deliver = vi.fn(async () => ({ delivery: 'delivered' as const, id: 'accepted-live' }));
    const { result } = renderHook(() => useChatPane({ transport, agents, deliverMidRunMessage: deliver }));
    act(() => result.current.composer.setDraft('original'));
    await act(() => result.current.send());
    act(() => result.current.composer.setDraft('accepted live'));
    await act(() => result.current.send());
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(result.current.queuedMessages).toEqual([]);
    await act(() => result.current.sendQueuedMessageNow({ id: 'accepted-live' }));
    act(() => result.current.cancelQueuedMessage({ id: 'accepted-live' }));
    expect(transport.stopRun).not.toHaveBeenCalled();
    expect(transport.calls).toHaveLength(1);
    expect(JSON.stringify(result.current.conversation.messages)).toContain('accepted live');
  });

  it('identifies which waiting message owns each active upload before switching chats', async () => {
    const transport = createFakeChatTransport();
    const pending = deferred<Array<typeof attachment>>();
    const upload = vi.fn((_files: File[], _options?: ChatPaneAttachmentUploadOptions) => pending.promise);
    const { result, rerender } = renderHook(({ conversationId }) => useChatPane({
      transport, agents, conversationId, uploadAttachments: upload,
    }), { initialProps: { conversationId: 'chat-a' } });
    act(() => result.current.composer.setDraft('original'));
    await act(() => result.current.send());
    act(() => { void result.current.addAttachments([new File(['a'], 'a.txt')]); });
    act(() => result.current.composer.setDraft('with an attachment'));
    await act(() => result.current.send());
    const owner = result.current.queuedMessages[0]!;
    const options = upload.mock.calls[0]![1]!;
    await expect(options.queueOwner).resolves.toEqual({ conversationId: 'chat-a', inputId: owner.id });
    act(() => { void result.current.addAttachments([new File(['b'], 'b.txt')]); });
    rerender({ conversationId: 'chat-b' });
    await expect(upload.mock.calls[1]![1]!.queueOwner).resolves.toBeUndefined();
    expect(options.signal.aborted).toBe(true);
    await act(async () => { pending.resolve([attachment]); await pending.promise; });
    expect(result.current.composer.attachments).toEqual([]);
  });

  it('aborts only a removed input’s uploads and ignores their late completion', async () => {
    const transport = createFakeChatTransport();
    const first = deferred<Array<typeof attachment>>();
    const second = deferred<Array<typeof attachment>>();
    const signals: AbortSignal[] = [];
    const upload = vi.fn((_files: File[], options?: { signal?: AbortSignal }) => {
      signals.push(options!.signal!);
      return signals.length === 1 ? first.promise : second.promise;
    });
    const { result } = renderHook(() => useChatPane({ transport, agents, uploadAttachments: upload }));
    act(() => result.current.composer.setDraft('original'));
    await act(() => result.current.send());
    let uploadingFirst!: Promise<void>;
    act(() => { uploadingFirst = result.current.addAttachments([new File(['a'], 'a.txt')]); });
    act(() => result.current.composer.setDraft('with a'));
    await act(() => result.current.send());
    const selected = result.current.queuedMessages[0]!;
    let uploadingSecond!: Promise<void>;
    act(() => { uploadingSecond = result.current.addAttachments([new File(['b'], 'b.txt')]); });
    act(() => result.current.composer.setDraft('with b'));
    await act(() => result.current.send());
    act(() => result.current.cancelQueuedMessage({ id: selected.id }));
    expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
    await act(async () => {
      first.resolve([{ ...attachment, path: 'attachment:a' }]);
      second.resolve([{ ...attachment, path: 'attachment:b' }]);
      await uploadingFirst; await uploadingSecond;
    });
    expect(result.current.queuedMessages).toHaveLength(1);
    expect(result.current.queuedMessages[0]!.attachments).toEqual([{ ...attachment, path: 'attachment:b' }]);
    expect(result.current.composer.attachments).toEqual([]);
  });

  it('keeps a failed send reserved and shows only fixed recovery copy', async () => {
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    const { transport, result } = await queuedPane({ reporter });
    transport.stopRun = async () => { throw new Error('Private agent stream data'); };
    const selected = result.current.queuedMessages[0]!;
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    expect(result.current.queuedMessageError?.message).toBe("Could not send the queued message. Try sending it again. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
    expect(result.current.queuedMessages.map(({ id }) => id)).toContain(selected.id);
    expect(transport.calls).toHaveLength(1);
  });

  it('does not dispatch the selected input after unmount during cancellation', async () => {
    const { transport, result, unmount } = await queuedPane();
    const stop = deferred<void>();
    transport.stopRun = () => stop.promise;
    let sending!: Promise<void>;
    act(() => { sending = result.current.sendQueuedMessageNow({ id: result.current.queuedMessages[0]!.id }); });
    unmount();
    await act(async () => { stop.resolve(); await sending; });
    expect(transport.calls).toHaveLength(1);
  });
});

describe('queue coordination injection', () => {
  beforeEach(() => __resetComposerDraftCacheForTests());

  it('uses the injected queue hook from pane options', () => {
    const injected = vi.fn((options: UseQueuedMessagesOptions) => useQueuedMessages(options));
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents, useQueuedMessagesHook: injected }));
    expect(injected).toHaveBeenCalled();
    // The pane hands the queue the unmarked Stop; the host gets a marked one (next test).
    expect(injected.mock.calls.at(-1)![0].stopCurrentReply).not.toBe(result.current.conversation.cancelAndWait);
    expect(result.current.queuedMessageBusyId).toBeNull();
    expect(result.current.queuedMessageError).toBeNull();
  });

  it.each([
    { caller: 'host', outcome: 'releases', runs: 2 },
    { caller: 'queue', outcome: 'holds', runs: 1 },
  ])('the $caller Stop $outcome a message submitted behind it', async ({ caller, runs }) => {
    const injected = vi.fn((options: UseQueuedMessagesOptions) => useQueuedMessages(options));
    const transport = createFakeChatTransport();
    let confirm!: () => void;
    transport.stopRun = vi.fn(() => new Promise<void>(resolve => { confirm = resolve; }));
    const { result } = renderHook(() => useChatPane({ transport, agents, useQueuedMessagesHook: injected }));
    act(() => result.current.composer.setDraft('start'));
    await act(() => result.current.send());
    const stop = caller === 'host'
      ? result.current.conversation.cancelAndWait
      : injected.mock.calls.at(-1)![0].stopCurrentReply;
    let stopping!: Promise<void>;
    act(() => { stopping = stop(); });
    act(() => result.current.composer.setDraft('after the stop'));
    await act(() => result.current.send());
    await act(async () => { confirm(); await stopping; });
    expect(transport.stopRun).toHaveBeenCalledOnce();
    await waitFor(() => expect(transport.calls).toHaveLength(runs));
    expect(result.current.queuedMessages).toHaveLength(2 - runs);
  });

  it('a removed failed selection cannot be sent by a stale callback in the same tick', async () => {
    const { transport, result } = await queuedPane();
    transport.stopRun = vi.fn().mockRejectedValueOnce(new Error('stop refused')).mockResolvedValue(undefined);
    const selected = result.current.queuedMessages[0]!;
    await act(() => result.current.sendQueuedMessageNow({ id: selected.id }));
    const sendNow = result.current.sendQueuedMessageNow;
    await act(async () => {
      result.current.cancelQueuedMessage({ id: selected.id });
      await sendNow({ id: selected.id });
    });
    expect(transport.stopRun).toHaveBeenCalledTimes(1);
    expect(transport.calls).toHaveLength(1);
    expect(result.current.queuedMessages.map(message => message.text)).toEqual(['second queued', 'third queued']);
  });
});

describe('automatic flush reservation', () => {
  beforeEach(() => __resetComposerDraftCacheForTests());

  it('a flush already starting cannot be interrupted by an old queued action callback', async () => {
    const { transport, result } = await queuedPane();
    const selected = result.current.queuedMessages[0]!;
    const sendNow = result.current.sendQueuedMessageNow;
    const accepted = deferred<{ runId: string }>();
    const start = transport.startRun;
    transport.startRun = (input, handlers) => { void start(input, handlers); return accepted.promise; };
    transport.stopRun = vi.fn(async () => {});
    act(() => transport.finish());
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    await act(() => sendNow({ id: selected.id }));
    expect(transport.stopRun).not.toHaveBeenCalled();
    await act(async () => { accepted.resolve({ runId: 'run-2' }); });
    expect(transport.calls).toHaveLength(2);
    expect(result.current.queuedMessages).toEqual([]);
    expect(result.current.composer.draft).toBe('still composing');
  });
});
