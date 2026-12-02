import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatTransport, RunHandlers } from '../../../core/index.js';
import { useConversation } from '../useConversation.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';

describe('useConversation', () => {
  it('builds content from merged events so a locally accepted follow-up preserves paragraph order', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(async () => { await result.current.sendMessage('Start'); });
    act(() => transport.emit({ kind: 'text', text: 'Initial work.' }));
    act(() => result.current.setMessages(messages => messages.map(message => message.role === 'assistant' ? {
      ...message, events: [...(message.events ?? []), { kind: 'ext', name: 'user_message',
        data: { id: 'local', text: 'Follow up', optimistic: true, deliveryState: 'queued' } }],
    } : message)));
    act(() => transport.emit({ kind: 'text', text: 'Reply to follow-up.' }));
    expect(result.current.messages.at(-1)?.content).toBe('Initial work.\n\nReply to follow-up.');
    act(() => transport.emit({ kind: 'ext', name: 'user_message', data: { id: 'wire', text: 'Follow up', deliveryState: 'consumed' } }));
    const assistant = result.current.messages.at(-1)!;
    expect(assistant.content).toBe('Initial work.\n\nReply to follow-up.');
    expect(assistant.events?.map(event => event.kind)).toEqual(['text', 'ext', 'text']);
    expect(assistant.events?.[1]).toMatchObject({ data: { id: 'local', deliveryState: 'consumed' } });
  });

  it('appends an optimistic user message and a placeholder assistant message on sendMessage', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));

    await act(async () => {
      await result.current.sendMessage('hi there');
    });

    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[0]).toMatchObject({ role: 'user', content: 'hi there' });
    // By the time the `sendMessage` promise settles, `useRunStream` has
    // already transitioned to 'streaming' and the reconciliation effect has
    // flushed (act() awaits effects too), so the placeholder's initial
    // 'queued' status is immediately superseded by 'running'.
    expect(result.current.messages[1]).toMatchObject({ role: 'assistant', runStatus: 'running' });
    expect(result.current.isStreaming).toBe(true);
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.input.history.map((m) => m.content)).toEqual(['hi there']);
  });

  it('reconciles streamed events onto the assistant message content and finalizes on done', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));

    await act(async () => {
      await result.current.sendMessage('write a haiku');
    });

    act(() => transport.emit({ kind: 'text', text: 'old pond' }));
    act(() => transport.emit({ kind: 'text', text: '...frog leaps in' }));

    const assistant = result.current.messages[1]!;
    expect(assistant.content).toBe('old pond...frog leaps in');
    expect(assistant.events).toHaveLength(2);
    expect(assistant.runStatus).toBe('running');

    act(() => transport.finish());
    expect(result.current.messages[1]!.runStatus).toBe('succeeded');
    expect(result.current.isStreaming).toBe(false);
  });

  it('marks the assistant message failed and surfaces the error on transport failure', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(async () => {
      await result.current.sendMessage('do a thing');
    });
    act(() => transport.fail(new Error('daemon disconnected')));
    expect(result.current.messages[1]!.runStatus).toBe('failed');
    expect(result.current.error?.message).toBe('daemon disconnected');
  });

  it('cancel() marks the in-flight assistant message canceled', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(async () => {
      await result.current.sendMessage('long task');
    });
    act(() => result.current.cancel());
    expect(result.current.messages[1]!.runStatus).toBe('canceled');
    expect(transport.stoppedRunIds).toEqual(['run-1']);
  });

  it('retry() re-sends history up to (and including) the prior user turn, replacing the failed assistant message', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(async () => {
      await result.current.sendMessage('first attempt');
    });
    act(() => transport.fail(new Error('network blip')));
    const failedId = result.current.messages[1]!.id;

    await act(async () => {
      await result.current.retry(failedId);
    });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]?.input.history.map((m) => m.content)).toEqual(['first attempt']);
    expect(result.current.messages).toHaveLength(2);
    // A retry is a new reply: it must not inherit the failed one's id (hosts key persisted turns by it).
    expect(result.current.messages[1]!.id).not.toBe(failedId);
    expect(transport.calls[1]?.input.assistantMessageId).toBe(result.current.messages[1]!.id);
    expect(result.current.messages[1]!.content).toBe('');
    expect(result.current.messages[1]!.runStatus).toBe('running');

    act(() => transport.emit({ kind: 'text', text: 'recovered' }));
    expect(result.current.messages[1]!.content).toBe('recovered');
  });

  /**
   * `retry` located the prior user turn and then used it only for the role guard, so its
   * attachments never went back out — `sendMessage` forwards them to `start`, this path did not.
   * Retrying an image prompt re-sent the text ALONE, and the model answered about a picture it
   * could no longer see, while the transcript still rendered the attachment beside the user turn.
   */
  it('retry() re-sends the prior user turn’s attachments, not just its text', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    const attachments = [{ path: '/tmp/shot.png', name: 'shot.png', kind: 'image' as const }];
    await act(async () => {
      await result.current.sendMessage('what is wrong with this?', { attachments });
    });
    expect(transport.calls[0]?.input.attachments).toEqual(attachments);

    act(() => transport.fail(new Error('network blip')));
    const failedId = result.current.messages[1]!.id;
    await act(async () => {
      await result.current.retry(failedId);
    });

    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]?.input.attachments).toEqual(attachments);
  });

  it('setMessages accepts both a plain array and an updater function', () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));

    act(() => result.current.setMessages([{ id: 'x1', role: 'user', content: 'direct set' }]));
    expect(result.current.messages).toEqual([{ id: 'x1', role: 'user', content: 'direct set' }]);

    act(() => result.current.setMessages((prev) => [...prev, { id: 'x2', role: 'user', content: 'via updater' }]));
    expect(result.current.messages.map((m) => m.content)).toEqual(['direct set', 'via updater']);
  });

  it('falls back to a decimal id when crypto.randomUUID is unavailable', async () => {
    vi.stubGlobal('crypto', undefined);
    try {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useConversation({ transport }));
      await act(async () => {
        await result.current.sendMessage('no crypto here');
      });
      expect(result.current.messages[0]!.id).toMatch(/^msg-\d+-\d+$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('threads attachments/context/a per-send agentId override through to the transport and the assistant message', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport, agentId: 'default-agent' }));
    const attachments = [{ path: '/a.png', name: 'a.png', kind: 'image' as const }];
    const context = { projectId: 'p1' };

    await act(async () => {
      await result.current.sendMessage('with extras', { attachments, context, agentId: 'override-agent' });
    });

    expect(transport.calls[0]?.input.attachments).toEqual(attachments);
    expect(transport.calls[0]?.input.context).toEqual(context);
    expect(transport.calls[0]?.input.agentId).toBe('override-agent');
    expect(result.current.messages[0]).toMatchObject({ attachments });
    expect(result.current.messages[1]).toMatchObject({ agentId: 'override-agent' });
  });

  it('falls back to the hook-level agentId when sendMessage/retry are not given a per-call override', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport, agentId: 'hook-level-agent' }));

    await act(async () => {
      await result.current.sendMessage('no override');
    });
    expect(transport.calls[0]?.input.agentId).toBe('hook-level-agent');

    act(() => transport.fail(new Error('boom')));
    const failedId = result.current.messages[1]!.id;
    await act(async () => {
      await result.current.retry(failedId);
    });
    expect(transport.calls[1]?.input.agentId).toBe('hook-level-agent');
  });

  it('retry() no-ops for an unknown message id (idx <= 0 guard)', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(async () => {
      await result.current.sendMessage('first');
    });
    const before = result.current.messages;
    await act(async () => {
      await result.current.retry('does-not-exist');
    });
    expect(result.current.messages).toBe(before);
    expect(transport.calls).toHaveLength(1);
  });

  it('retry() no-ops when the preceding message is not a user turn', async () => {
    const transport = createFakeChatTransport();
    const seed = [
      { id: 'sys-1', role: 'assistant' as const, content: 'system-ish preamble' },
      { id: 'asst-1', role: 'assistant' as const, content: 'broken', runStatus: 'failed' as const },
    ];
    const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));
    await act(async () => {
      await result.current.retry('asst-1');
    });
    expect(result.current.messages).toEqual(seed);
    expect(transport.calls).toHaveLength(0);
  });

  it('an event arriving before start() resolves its runId leaves the brand-new assistant message without a runId until the promise settles', async () => {
    let resolveStart!: (v: { runId: string }) => void;
    const startPromise = new Promise<{ runId: string }>((resolve) => {
      resolveStart = resolve;
    });
    let capturedHandlers: RunHandlers | undefined;
    const transport = {
      startRun: vi.fn((_input: unknown, handlers: RunHandlers) => {
        capturedHandlers = handlers;
        return startPromise;
      }),
      reattachRun: vi.fn(),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useConversation({ transport }));

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = result.current.sendMessage('hi');
    });
    // `run.runId` is still null (startRun hasn't resolved yet) and the
    // freshly-created assistant message never had one either — the `runId`
    // field must simply be omitted, not set to `undefined`.
    act(() => capturedHandlers?.onEvent({ kind: 'text', text: 'partial' }));
    expect(result.current.messages[1]!.runId).toBeUndefined();
    expect(result.current.messages[1]!.content).toBe('partial');

    resolveStart({ runId: 'run-1' });
    await act(async () => {
      await sendPromise;
    });
    expect(result.current.messages[1]!.runId).toBe('run-1');
  });

  it('an event arriving before retry() resolves its runId does not carry the failed attempt\'s run id', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));

    await act(async () => {
      await result.current.sendMessage('first attempt');
    });
    act(() => transport.fail(new Error('network blip')));
    const failedId = result.current.messages[1]!.id;
    expect(result.current.messages[1]!.runId).toBe('run-1');

    let resolveRetry!: (v: { runId: string }) => void;
    const retryPromise = new Promise<{ runId: string }>((resolve) => {
      resolveRetry = resolve;
    });
    let capturedHandlers: RunHandlers | undefined;
    (transport as unknown as { startRun: unknown }).startRun = vi.fn((_input: unknown, handlers: RunHandlers) => {
      capturedHandlers = handlers;
      return retryPromise;
    });

    let retryDone!: Promise<void>;
    act(() => {
      retryDone = result.current.retry(failedId);
    });
    // `run.runId` is still null (the new startRun hasn't resolved yet). The retried reply is a new
    // message, so it must not point at the failed attempt's run (`run-1`) in the meantime.
    act(() => capturedHandlers?.onEvent({ kind: 'text', text: 'still going' }));
    expect(result.current.messages[1]!.runId).toBeUndefined();

    resolveRetry({ runId: 'run-2' });
    await act(async () => {
      await retryDone;
    });
    expect(result.current.messages[1]!.runId).toBe('run-2');
  });

  it('seeds from initialMessages and preserves them across a new turn', async () => {
    const transport = createFakeChatTransport();
    const seed = [{ id: 'seed-1', role: 'user' as const, content: 'earlier turn' }];
    const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));
    expect(result.current.messages).toEqual(seed);

    await act(async () => {
      await result.current.sendMessage('follow up');
    });
    expect(result.current.messages).toHaveLength(3);
    expect(transport.calls[0]?.input.history.map((m) => m.content)).toEqual(['earlier turn', 'follow up']);
  });

  /**
   * Regression suite for the 2026-09-11 reattach investigation: `run.reattach` existed, fully
   * implemented, with zero callers anywhere in this package or any host — see
   * `ADS-memory/reports/2026-09-11-wire-reattach.md` (host repo). These prove the user-visible
   * outcome the mount effect exists for: a subscription that was torn down (browser reload, pane
   * remount, HMR) resumes streaming into the SAME message instead of staying frozen — not merely
   * that `transport.reattachRun` was called.
   */
  describe('mount-time reattach of an interrupted run', () => {
    it('reattaches automatically when initialMessages\' last message is a non-terminal assistant run carrying a runId', async () => {
      const transport = createFakeChatTransport();
      const seed = [
        { id: 'u1', role: 'user' as const, content: 'earlier turn' },
        { id: 'a1', role: 'assistant' as const, content: 'partial reply so far', events: [{ kind: 'text' as const, text: 'partial reply so far' }], runId: 'run-9', runStatus: 'running' as const },
      ];
      const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));

      expect(transport.reattachCalls).toHaveLength(1);
      expect(transport.reattachCalls[0]?.runId).toBe('run-9');
      // Not a fresh run — `startRun` must never fire for an interrupted one this hook is resuming.
      expect(transport.calls).toHaveLength(0);

      // The reattached stream resumes into the SAME message the seed named, not a new one.
      act(() => transport.emit({ kind: 'text', text: ' — and more' }));
      expect(result.current.messages).toHaveLength(2);
      // Durable reattachment extends saved text instead of replacing it with the latest delta.
      expect(result.current.messages[1]).toMatchObject({ id: 'a1', content: 'partial reply so far — and more', runStatus: 'running' });
      expect(result.current.messages[1]!.events).toEqual([
        { kind: 'text', text: 'partial reply so far' },
        { kind: 'text', text: ' — and more' },
      ]);

      act(() => transport.finish());
      expect(result.current.messages[1]!.runStatus).toBe('succeeded');
      expect(result.current.messages[1]!.content).toBe('partial reply so far — and more');
    });

    it('preserves content-only saved text when a reattached delta and completion are shorter', () => {
      const transport = createFakeChatTransport();
      const seed = [{ id: 'a1', role: 'assistant' as const, content: 'partial reply so far', runId: 'run-9', runStatus: 'running' as const }];
      const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));

      // Older checkpoints may have content without events; a shorter replay must not erase it.
      act(() => transport.emit({ kind: 'text', text: ' — and more' }));
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0]).toMatchObject({ id: 'a1', content: 'partial reply so far', runStatus: 'running' });
      expect(result.current.messages[0]!.events).toEqual([{ kind: 'text', text: ' — and more' }]);

      act(() => transport.finish());
      expect(result.current.messages[0]).toMatchObject({ id: 'a1', content: 'partial reply so far', runStatus: 'succeeded' });
      expect(result.current.messages[0]!.events).toEqual([{ kind: 'text', text: ' — and more' }]);
    });

    it('seeds state from the stub\'s own events before any new event arrives', () => {
      const transport = createFakeChatTransport();
      const seed = [
        { id: 'u1', role: 'user' as const, content: 'earlier turn' },
        {
          id: 'a1',
          role: 'assistant' as const,
          content: 'so far',
          events: [{ kind: 'text' as const, text: 'so far' }],
          runId: 'run-9',
          runStatus: 'running' as const,
        },
      ];
      const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));

      expect(transport.reattachCalls[0]?.runId).toBe('run-9');
      // Reconciled from the seeded events immediately, before any live delta — otherwise the pane
      // would flash empty for a beat between mount and the first new event.
      expect(result.current.messages[1]).toMatchObject({ content: 'so far' });
    });

    it.each(['succeeded', 'failed', 'canceled'] as const)(
      'does NOT reattach once the run has already reached a terminal status (%s)',
      (runStatus) => {
        const transport = createFakeChatTransport();
        const seed = [
          { id: 'u1', role: 'user' as const, content: 'earlier turn' },
          { id: 'a1', role: 'assistant' as const, content: 'done', runId: 'run-9', runStatus },
        ];
        renderHook(() => useConversation({ transport, initialMessages: seed }));
        expect(transport.reattachCalls).toHaveLength(0);
      },
    );

    it('does NOT reattach when there is no runId, no runStatus, an empty transcript, or the last message is a user turn', () => {
      const cases: (Parameters<typeof useConversation>[0]['initialMessages'] & object)[] = [
        [],
        [{ id: 'u1', role: 'user', content: 'hi' }],
        [{ id: 'a1', role: 'assistant', content: 'queued but no id yet', runStatus: 'queued' }],
        [{ id: 'a1', role: 'assistant', content: 'id but no status at all', runId: 'run-9' }],
      ];
      for (const initialMessages of cases) {
        const transport = createFakeChatTransport();
        renderHook(() => useConversation({ transport, initialMessages }));
        expect(transport.reattachCalls, JSON.stringify(initialMessages)).toHaveLength(0);
      }
    });

    it('fires at most once per mount, even across re-renders', () => {
      const transport = createFakeChatTransport();
      const seed = [{ id: 'a1', role: 'assistant' as const, content: '', runId: 'run-9', runStatus: 'running' as const }];
      const { rerender } = renderHook(
        (props: { agentId?: string }) => useConversation({ transport, initialMessages: seed, ...props }),
        { initialProps: {} },
      );
      rerender({ agentId: 'some-agent' });
      rerender({ agentId: 'a-different-agent' });
      expect(transport.reattachCalls).toHaveLength(1);
    });

    it('a rejected reattach marks the message failed with the real error, same as a failed fresh run', async () => {
      const seed = [{ id: 'a1', role: 'assistant' as const, content: '', runId: 'run-9', runStatus: 'running' as const }];
      const transport = {
        startRun: vi.fn(),
        reattachRun: vi.fn().mockRejectedValue(new Error('daemon lost this run — 404')),
        stopRun: vi.fn(),
        fetchRunStatus: vi.fn(),
      } as unknown as ChatTransport;
      const { result } = renderHook(() => useConversation({ transport, initialMessages: seed }));

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(result.current.messages[0]).toMatchObject({ id: 'a1', runStatus: 'failed' });
      expect(result.current.error?.message).toBe('daemon lost this run — 404');
    });
  });
});

it('clears pending input when an accepted checkpoint arrives before the start promise resolves', async () => {
  const transport = createFakeChatTransport();
  const startRun = transport.startRun;
  let release!: () => void;
  transport.startRun = async (input, handlers) => {
    const accepted = await startRun(input, handlers);
    await new Promise<void>(resolve => { release = resolve; });
    return accepted;
  };
  const { result } = renderHook(() => useConversation({ transport }));
  let sending!: Promise<void>;
  await act(async () => { sending = result.current.sendMessage('Publish first'); });
  expect(result.current.messages[0]!.inputPending).toBe(true);
  act(() => transport.calls[0]!.handlers.onCheckpoint?.({
    id: result.current.messages[1]!.id, role: 'assistant', content: '', runId: 'run-1', runStatus: 'running', events: [],
  }));
  expect(result.current.messages[0]!.inputPending).toBe(false);
  await act(async () => { release(); await sending; });
});


it('uses distinct supplied entropy for pending user and assistant fallback IDs', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(123);
  vi.stubGlobal('crypto', {});
  const random = vi.fn().mockReturnValueOnce(0.25).mockReturnValueOnce(0.75);
  const transport = createFakeChatTransport();
  const { result, unmount } = renderHook(() => useConversation({ transport, random }));
  try {
    await act(async () => { await result.current.sendMessage('hi'); });
    expect(result.current.messages.map(message => message.id)).toEqual([
      `msg-123-${Math.floor(0.25 * Number.MAX_SAFE_INTEGER)}`,
      `msg-123-${Math.floor(0.75 * Number.MAX_SAFE_INTEGER)}`,
    ]);
    expect(transport.calls[0]?.input.assistantMessageId).toBe(result.current.messages[1]!.id);
  } finally { unmount(); clock.mockRestore(); vi.unstubAllGlobals(); }
});

describe('queued cancellation handoff', () => {
  it('settles the previous assistant before a same-batch Send now starts the next run', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('original'));
    const assistantId = result.current.messages.at(-1)!.id;
    await act(async () => {
      await result.current.cancelAndWait();
      await result.current.sendMessage('selected', { acceptedInputs: [{ id: 'queued-id', text: 'selected' }] });
    });
    expect(result.current.messages.find(message => message.id === assistantId)?.runStatus).toBe('canceled');
    expect(result.current.messages.filter(message => message.role === 'user').map(message => message.id))
      .toEqual([result.current.messages[0]!.id, 'queued-id']);
    expect(transport.stoppedRunIds).toEqual(['run-1']);
  });

  it('propagates cancellation refusal without marking the active reply canceled', async () => {
    const transport = createFakeChatTransport();
    transport.stopRun = vi.fn().mockRejectedValue(new Error('not permitted'));
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('original'));
    await act(async () => { await expect(result.current.cancelAndWait()).rejects.toThrow('not permitted'); });
    expect(result.current.messages.at(-1)?.runStatus).toBe('running');
  });
});

describe('attempt identity and duplicate settlement', () => {
  it('keeps user identity for explicit Retry after failure and allocates a new attempt each time', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('same text'));
    const userId = result.current.messages[0]!.id;
    const firstAttempt = transport.calls[0]!.input.attemptId;
    expect(transport.calls[0]!.input.userMessageId).toBe(userId);
    expect(firstAttempt).toBe(result.current.messages[1]!.id);
    act(() => transport.fail(new Error('provider failed')));
    await act(() => result.current.retry(result.current.messages[1]!.id));
    expect(transport.calls[1]!.input.userMessageId).toBe(userId);
    expect(transport.calls[1]!.input.attemptId).toBe(result.current.messages[1]!.id);
    expect(transport.calls[1]!.input.attemptId).not.toBe(firstAttempt);
    expect(result.current.messages.filter(message => message.role === 'user')).toHaveLength(1);
    act(() => transport.finish());
    await act(() => result.current.retry(result.current.messages[1]!.id));
    expect(transport.calls[2]!.input.userMessageId).toBe(userId);
    expect(new Set(transport.calls.map(call => call.input.attemptId)).size).toBe(3);
    act(() => transport.finish());
    await act(() => result.current.sendMessage('same text'));
    expect(transport.calls[3]!.input.userMessageId).not.toBe(userId);
  });

  it('removes a duplicate initial reply while retaining one accepted user and no error', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('question'));
    const user = result.current.messages[0]!;
    const handlers = transport.calls[0]!.handlers;
    act(() => handlers.onDuplicate?.({ outcome: 'duplicate' }));
    expect(result.current.messages).toEqual([{ ...user, inputPending: false }]);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.sendError).toBeNull();
    act(() => { handlers.onDuplicate?.({ outcome: 'duplicate' }); handlers.onDone([]); });
    expect(result.current.messages).toHaveLength(1);
  });

  it('restores the known reply when a speculative Retry is a duplicate and fences stale callbacks', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useConversation({ transport }));
    await act(() => result.current.sendMessage('question'));
    act(() => { transport.emit({ kind: 'text', text: 'known reply' }); transport.finish(); });
    const known = result.current.messages;
    await act(() => result.current.retry(known[1]!.id));
    const duplicate = transport.calls[1]!.handlers;
    act(() => duplicate.onDuplicate?.({ outcome: 'duplicate' }));
    expect(result.current.messages).toEqual(known);
    expect(result.current.isStreaming).toBe(false);
    await act(() => result.current.retry(known[1]!.id));
    act(() => { duplicate.onDuplicate?.({ outcome: 'duplicate' }); duplicate.onError(new Error('late')); });
    act(() => transport.emit({ kind: 'text', text: 'fresh retry' }));
    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1]!.content).toBe('fresh retry');
    expect(result.current.error).toBeNull();
  });
});

it('accepts a queued receipt once when synchronous duplicate acknowledgement detaches the start', async () => {
  const transport = createFakeChatTransport();
  transport.startRun = async (_input, handlers) => {
    handlers.onDuplicate?.({ outcome: 'duplicate' });
    handlers.onDuplicate?.({ outcome: 'duplicate' });
    throw new Error('subscription aborted');
  };
  const onAccepted = vi.fn();
  const { result } = renderHook(() => useConversation({ transport }));
  const inputs = [{ id: 'queued-id', text: 'question', folders: ['/kept'] }];
  const attachments = [{ path: '/image.png', name: 'image.png', kind: 'image' as const }];
  await act(() => result.current.sendMessage('question', { acceptedInputs: inputs, folders: ['/kept'], attachments, onAccepted }));
  expect(result.current.messages).toHaveLength(1);
  expect(result.current.messages[0]).toMatchObject({ id: 'queued-id', role: 'user', inputPending: false, folders: ['/kept'], attachments });
  expect(onAccepted).toHaveBeenCalledExactlyOnceWith({ inputs });
  expect(result.current.sendError).toBeNull();
  expect(result.current.isStreaming).toBe(false);
});
