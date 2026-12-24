import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatTransport } from '../../../core/index.js';
import { useRunStream } from '../useRunStream.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';

describe('useRunStream', () => {
  it('starts idle', () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    expect(result.current.status).toBe('idle');
    expect(result.current.events).toEqual([]);
    expect(result.current.runId).toBeNull();
  });

  it('streams events from start() and accumulates them in order', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.runId).toBe('run-1');
    expect(result.current.isStreaming).toBe(true);

    act(() => transport.emit({ kind: 'text', text: 'hello' }));
    expect(result.current.events).toEqual([{ kind: 'text', text: 'hello' }]);

    act(() => transport.emit({ kind: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }));
    expect(result.current.events).toHaveLength(2);

    act(() => transport.finish());
    expect(result.current.status).toBe('done');
  });

  it('buffers live tool-input deltas by tool id, ephemeral only', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(async () => {
      await result.current.start({ history: [] });
    });
    act(() => transport.emitToolInputDelta('t1', 'Write', '{"file'));
    act(() => transport.emitToolInputDelta('t1', 'Write', '_path":"a.txt"}'));
    expect(result.current.toolInputDeltas.t1).toBe('{"file_path":"a.txt"}');
    // A fresh start() must clear stale deltas from the previous run.
    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.toolInputDeltas).toEqual({});
  });

  it('surfaces transport errors via onError', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(async () => {
      await result.current.start({ history: [] });
    });
    act(() => transport.fail(new Error('boom')));
    expect(result.current.status).toBe('error');
    expect(result.current.error?.message).toBe('boom');
  });

  it('cancel() stops the run via the transport and marks status canceled', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(async () => {
      await result.current.start({ history: [] });
    });
    act(() => result.current.cancel());
    expect(result.current.status).toBe('canceled');
    expect(transport.stoppedRunIds).toEqual(['run-1']);

    // A late event from the aborted subscription must not resurrect state —
    // this is the stale-generation guard.
    act(() => transport.emit({ kind: 'text', text: 'too-late' }));
    expect(result.current.events).toEqual([]);
    expect(result.current.status).toBe('canceled');
  });

  it('cancel() reaches an accepted run before its id has committed to the Stop handler', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      const cancel = result.current.cancel;
      await result.current.start({ history: [] });
      // Start has accepted the id, but this callback came from the render with no run id.
      cancel();
    });

    expect(transport.stoppedRunIds).toEqual(['run-1']);
    expect(result.current.status).toBe('canceled');
    act(() => transport.emit({ kind: 'text', text: 'too-late' }));
    expect(result.current.events).toEqual([]);
  });

  it('reattach() resumes an existing run, seeded with prior persisted events, then keeps streaming', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    const priorEvents = [{ kind: 'text' as const, text: 'earlier' }];

    await act(async () => {
      await result.current.reattach('run-existing', priorEvents);
    });
    expect(result.current.runId).toBe('run-existing');
    expect(result.current.events).toEqual(priorEvents);
    expect(result.current.isStreaming).toBe(true);
    expect(transport.reattachCalls).toHaveLength(1);
    expect(transport.reattachCalls[0]?.runId).toBe('run-existing');

    act(() => transport.emit({ kind: 'text', text: ' more' }));
    expect(result.current.events).toEqual([...priorEvents, { kind: 'text', text: ' more' }]);

    act(() => transport.finish());
    expect(result.current.status).toBe('done');
  });

  it('a second start() supersedes the first — stale-generation events from the first are dropped', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      await result.current.start({ history: [] });
    });
    const firstRunHandlers = transport.calls[0]!.handlers;

    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.runId).toBe('run-2');

    // Simulate a straggling callback from the first (superseded) subscription.
    act(() => firstRunHandlers.onEvent({ kind: 'text', text: 'stale' }));
    expect(result.current.events).toEqual([]);

    act(() => transport.emit({ kind: 'text', text: 'fresh' }));
    expect(result.current.events).toEqual([{ kind: 'text', text: 'fresh' }]);
  });

  it('reset() clears state back to idle without calling the transport', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(async () => {
      await result.current.start({ history: [] });
    });
    act(() => transport.emit({ kind: 'text', text: 'x' }));
    act(() => result.current.reset());
    expect(result.current.status).toBe('idle');
    expect(result.current.events).toEqual([]);
    expect(result.current.runId).toBeNull();
    expect(transport.stoppedRunIds).toEqual([]);
  });

  it('start() wraps a non-Error rejection from transport.startRun via toError, and preserves a real Error message as-is', async () => {
    const transport = {
      startRun: vi.fn().mockRejectedValueOnce('boom-string').mockRejectedValueOnce(new Error('boom-error')),
      reattachRun: vi.fn(),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.status).toBe('error');
    expect(result.current.error?.message).toBe('boom-string');

    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.error?.message).toBe('boom-error');
  });

  it('reattach() uses the transport the hook was last rendered with, not the one it first saw', async () => {
    const first = createFakeChatTransport();
    const second = createFakeChatTransport();
    const { result, rerender } = renderHook(({ transport }) => useRunStream({ transport }), { initialProps: { transport: first } });
    rerender({ transport: second });
    await act(async () => {
      await result.current.reattach('run-existing');
    });
    expect(first.reattachCalls).toHaveLength(0);
    expect(second.reattachCalls).toHaveLength(1);
  });

  it('reattach() also wraps a non-Error rejection from transport.reattachRun via toError, and preserves a real Error as-is', async () => {
    const transport = {
      startRun: vi.fn(),
      reattachRun: vi.fn().mockRejectedValueOnce(404).mockRejectedValueOnce(new Error('reattach failed')),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      await result.current.reattach('run-x');
    });
    expect(result.current.status).toBe('error');
    expect(result.current.error?.message).toBe('404');

    await act(async () => {
      await result.current.reattach('run-y');
    });
    expect(result.current.error?.message).toBe('reattach failed');
  });

  it('a superseded start() whose transport promise later resolves still returns the runId, but must not clobber the newer state', async () => {
    let resolveFirst!: (v: { runId: string }) => void;
    const firstPromise = new Promise<{ runId: string }>((resolve) => {
      resolveFirst = resolve;
    });
    let callCount = 0;
    const transport = {
      startRun: vi.fn(async () => {
        callCount += 1;
        return callCount === 1 ? firstPromise : { runId: 'run-2' };
      }),
      reattachRun: vi.fn(),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    let firstCall!: Promise<{ runId: string } | null>;
    act(() => {
      firstCall = result.current.start({ history: [] });
    });
    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.runId).toBe('run-2');

    resolveFirst({ runId: 'run-1' });
    let firstResult: { runId: string } | null = null;
    await act(async () => {
      firstResult = await firstCall;
    });
    expect(firstResult).toEqual({ runId: 'run-1' });
    // The stale resolution must not have overwritten the current (run-2) state.
    expect(result.current.runId).toBe('run-2');
  });

  /**
   * The orphaned-run race. `cancel()` can only stop a run it has an id for, and while `startRun`
   * is unresolved there is no id: `state.runId` is undefined, so `stopRun` was never called, and
   * the generation bump then routed the eventual resolution down the "not current" path. The run
   * kept going on the daemon with nothing on the client able to reach it — invisibly, because the
   * UI had already said "canceled".
   *
   * Distinct from the plain supersession above, which correctly stops nothing: there a newer start
   * owns the conversation, and the older run's teardown is not a cancellation.
   */
  it('cancel() during an unresolved start() still stops the run once its id finally arrives', async () => {
    let resolveStart!: (v: { runId: string }) => void;
    const transport = {
      startRun: vi.fn(
        async () =>
          new Promise<{ runId: string }>((resolve) => {
            resolveStart = resolve;
          }),
      ),
      reattachRun: vi.fn(),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    let startCall!: Promise<{ runId: string } | null>;
    act(() => {
      startCall = result.current.start({ history: [] });
    });
    // No id yet — precisely the window the defect lived in.
    expect(result.current.runId).toBeNull();

    act(() => result.current.cancel());
    expect(result.current.status).toBe('canceled');
    expect(transport.stopRun).not.toHaveBeenCalled();

    await act(async () => {
      resolveStart({ runId: 'run-late' });
      await startCall;
    });

    expect(transport.stopRun).toHaveBeenCalledWith('run-late');
    expect(result.current.status).toBe('canceled');
  });

  it('a superseded start() whose transport promise later rejects is silently dropped (stale-generation catch guard)', async () => {
    let rejectFirst!: (err: unknown) => void;
    const firstPromise = new Promise<{ runId: string }>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let callCount = 0;
    const transport = {
      startRun: vi.fn(async () => {
        callCount += 1;
        return callCount === 1 ? firstPromise : { runId: 'run-2' };
      }),
      reattachRun: vi.fn(),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    let firstCall!: Promise<{ runId: string } | null>;
    act(() => {
      firstCall = result.current.start({ history: [] });
    });
    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.runId).toBe('run-2');

    rejectFirst(new Error('late failure'));
    let firstResult: { runId: string } | null = { runId: 'sentinel' };
    await act(async () => {
      firstResult = await firstCall;
    });
    expect(firstResult).toBeNull();
    // The stale rejection must not have flipped status to error.
    expect(result.current.status).toBe('streaming');
    expect(result.current.runId).toBe('run-2');
  });

  it('onDone after onError keeps status "error" rather than overwriting it to "done"', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(async () => {
      await result.current.start({ history: [] });
    });
    const error = new Error('boom');
    act(() => transport.fail(error));
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(error);
    expect(result.current.events).toEqual([{ kind: 'status', code: 'run_terminal', label: 'boom' }]);

    const notice = { kind: 'status', code: 'output_limit', label: 'The response reached its output limit.' } as const;
    act(() => transport.emit(notice));
    expect(result.current.status).toBe('error');
    act(() => transport.finish([notice, { kind: 'text', text: 'late final events' }]));
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe(error);
    // Completion merges final events while retaining the failure notice that belongs to this turn.
    expect(result.current.events).toEqual([
      { kind: 'status', code: 'run_terminal', label: 'boom' },
      notice,
      { kind: 'text', text: 'late final events' },
    ]);
  });

  it('stale-generation onToolInputDelta/onError/onDone callbacks from a superseded start() are all dropped', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));

    await act(async () => {
      await result.current.start({ history: [] });
    });
    const firstRunHandlers = transport.calls[0]!.handlers;

    await act(async () => {
      await result.current.start({ history: [] });
    });
    expect(result.current.runId).toBe('run-2');

    // Straggling callbacks from the first (superseded) subscription must
    // all be no-ops — each handler has its own `isStale()` early return.
    act(() => firstRunHandlers.onToolInputDelta?.('t1', 'Write', '{"stale'));
    expect(result.current.toolInputDeltas).toEqual({});

    act(() => firstRunHandlers.onError(new Error('stale error')));
    expect(result.current.status).toBe('streaming');
    expect(result.current.error).toBeNull();

    act(() => firstRunHandlers.onDone([{ kind: 'text', text: 'stale done' }]));
    expect(result.current.status).toBe('streaming');
    expect(result.current.events).toEqual([]);
  });

  it('hands reattachRun the same abort signal it already tears down, so a reattached stream can actually be detached', async () => {
    // The hook has always created a subscription AbortController for reattach() and aborted it on
    // unmount/reset/replacement — but the controller never reached the transport, so a real SSE or
    // WebSocket reattachment kept its connection and read loop alive until the run ended on its own.
    const signals: (AbortSignal | undefined)[] = [];
    const transport = {
      startRun: vi.fn(),
      reattachRun: vi.fn(async (_runId: string, _handlers: unknown, options?: { signal?: AbortSignal }) => {
        signals.push(options?.signal);
        // A long-lived reattachment: it never settles by itself, which is exactly the case that leaks.
        await new Promise<void>(() => undefined);
      }),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result, unmount } = renderHook(() => useRunStream({ transport }));

    act(() => {
      void result.current.reattach('run-a');
    });
    expect(signals).toHaveLength(1);
    const first = signals[0];
    expect(first).toBeInstanceOf(AbortSignal);
    expect(first!.aborted).toBe(false);

    // A superseding reattach retires the previous subscription…
    act(() => {
      void result.current.reattach('run-b');
    });
    expect(first!.aborted).toBe(true);
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);

    // …and unmounting retires the current one.
    unmount();
    expect(signals[1]!.aborted).toBe(true);
  });

  it('cancel() reports a rejected transport.stopRun without leaving an unhandled rejection', async () => {
    const failure = new Error('stopRun host failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transport = {
      startRun: vi.fn().mockResolvedValue({ runId: 'run-1' }),
      reattachRun: vi.fn(),
      stopRun: vi.fn().mockRejectedValue(failure),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    try {
      await act(async () => {
        await result.current.start({ history: [] });
      });
      await act(async () => {
        result.current.cancel();
        // Flush past the .catch() microtask this fix adds around transport.stopRun.
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(result.current.status).toBe('canceled');
      expect(transport.stopRun).toHaveBeenCalledWith('run-1');
      expect(consoleError).toHaveBeenCalledWith(
        '[@jini-ai/chat] useRunStream transport.stopRun (cancel) host effect failed:',
        'Error',
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('cancel() during an unresolved start() reports a rejected orphan-run transport.stopRun without an unhandled rejection', async () => {
    const failure = new Error('orphan stopRun host failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let resolveStart!: (v: { runId: string }) => void;
    const transport = {
      startRun: vi.fn(
        async () =>
          new Promise<{ runId: string }>((resolve) => {
            resolveStart = resolve;
          }),
      ),
      reattachRun: vi.fn(),
      stopRun: vi.fn().mockRejectedValue(failure),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    try {
      let startCall!: Promise<{ runId: string } | null>;
      act(() => {
        startCall = result.current.start({ history: [] });
      });

      act(() => result.current.cancel());
      expect(result.current.status).toBe('canceled');

      await act(async () => {
        resolveStart({ runId: 'run-late' });
        await startCall;
        // Flush past the .catch() microtask this fix adds around the orphaned-generation stopRun.
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(transport.stopRun).toHaveBeenCalledWith('run-late');
      expect(consoleError).toHaveBeenCalledWith(
        '[@jini-ai/chat] useRunStream transport.stopRun (orphaned generation) host effect failed:',
        'Error',
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('reset() also aborts the reattached subscription rather than leaving it running', async () => {
    const signals: AbortSignal[] = [];
    const transport = {
      startRun: vi.fn(),
      reattachRun: vi.fn(async (_runId: string, _handlers: unknown, options?: { signal?: AbortSignal }) => {
        signals.push(options!.signal!);
        await new Promise<void>(() => undefined);
      }),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    act(() => {
      void result.current.reattach('run-a');
    });
    act(() => result.current.reset());
    expect(signals[0]!.aborted).toBe(true);
  });

  it('a superseded reattach() whose transport promise later rejects is silently dropped (stale-generation catch guard)', async () => {
    let rejectFirst!: (err: unknown) => void;
    const firstPromise = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });
    let callCount = 0;
    const transport = {
      startRun: vi.fn(),
      reattachRun: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) return firstPromise;
        return undefined;
      }),
      stopRun: vi.fn(),
      fetchRunStatus: vi.fn(),
    } as unknown as ChatTransport;
    const { result } = renderHook(() => useRunStream({ transport }));

    act(() => {
      void result.current.reattach('run-a');
    });
    await act(async () => {
      await result.current.reattach('run-b');
    });
    expect(result.current.runId).toBe('run-b');

    rejectFirst(new Error('late reattach failure'));
    // Flush microtasks so the superseded reattach()'s catch runs.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.status).toBe('streaming');
    expect(result.current.runId).toBe('run-b');
  });
});

function cancellationDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

describe('awaitable cancellation', () => {
  it('awaits stop, polls authoritative terminal status, and fences late events', async () => {
    vi.useFakeTimers();
    try {
      const transport = createFakeChatTransport();
      const stop = cancellationDeferred<void>();
      transport.stopRun = vi.fn(() => stop.promise);
      transport.fetchRunStatus = vi.fn().mockResolvedValueOnce('running').mockResolvedValue('canceled');
      const { result } = renderHook(() => useRunStream({ transport }));
      await act(() => result.current.start({ history: [] }));
      let settled = false;
      let canceling!: Promise<void>;
      act(() => { canceling = result.current.cancelAndWait().then(() => { settled = true; }); });
      expect(settled).toBe(false);
      await act(async () => { stop.resolve(); await Promise.resolve(); });
      expect(settled).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); await canceling; });
      act(() => transport.emit({ kind: 'text', text: 'late' }));
      expect(settled).toBe(true);
      expect(result.current.status).toBe('canceled');
      expect(result.current.events).toEqual([]);
      expect(transport.fetchRunStatus).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('waits for a late start acknowledgement and stops the acknowledged run once', async () => {
    const transport = createFakeChatTransport();
    const acceptance = cancellationDeferred<{ runId: string }>();
    let pendingInput!: Parameters<ChatTransport['startRun']>[0];
    transport.startRun = vi.fn(input => { pendingInput = input; return acceptance.promise; });
    transport.stopRun = vi.fn(async () => {});
    const { result } = renderHook(() => useRunStream({ transport }));
    let starting!: ReturnType<typeof result.current.start>;
    act(() => { starting = result.current.start({ history: [] }); });
    let settled = false;
    let canceling!: Promise<void>;
    act(() => { canceling = result.current.cancelAndWait().then(() => { settled = true; }); });
    expect(settled).toBe(false);
    expect(pendingInput.signal.aborted).toBe(false);
    expect(pendingInput.cancelSignal?.aborted).toBe(false);
    await act(async () => { acceptance.resolve({ runId: 'late-run' }); await starting; await canceling; });
    expect(transport.stopRun).toHaveBeenCalledExactlyOnceWith('late-run');
    expect(result.current.status).toBe('canceled');
  });

  it('propagates rejected stop and permits an explicit retry', async () => {
    const transport = createFakeChatTransport();
    transport.stopRun = vi.fn().mockRejectedValueOnce(new Error('stop refused')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(() => result.current.start({ history: [] }));
    await act(async () => { await expect(result.current.cancelAndWait()).rejects.toThrow('stop refused'); });
    expect(result.current.status).toBe('streaming');
    act(() => transport.emit({ kind: 'text', text: 'still running after refused stop' }));
    expect(result.current.events).toEqual([{ kind: 'text', text: 'still running after refused stop' }]);
    await act(() => result.current.cancelAndWait());
    expect(result.current.status).toBe('canceled');
    expect(transport.stopRun).toHaveBeenCalledTimes(2);
  });

  it('bounds an unknown daemon status instead of treating it as cancellation', async () => {
    vi.useFakeTimers();
    try {
      const transport = { ...createFakeChatTransport(), requiresTerminalConfirmation: () => true };
      const { result } = renderHook(() => useRunStream({ transport }, { cancellationTimeoutMs: 100 }));
      await act(() => result.current.start({ history: [] }));
      let canceling!: Promise<void>;
      act(() => { canceling = result.current.cancelAndWait(); });
      const assertion = expect(canceling).rejects.toThrow('Timed out');
      await act(async () => { await vi.advanceTimersByTimeAsync(100); await assertion; });
      expect(result.current.status).toBe('streaming');
    } finally { vi.useRealTimers(); }
  });

  it('bounds pending acceptance but still stops a run acknowledged after timeout', async () => {
    vi.useFakeTimers();
    try {
      const transport = createFakeChatTransport();
      const acceptance = cancellationDeferred<{ runId: string }>();
      transport.startRun = () => acceptance.promise;
      transport.stopRun = vi.fn(async () => {});
      const { result } = renderHook(() => useRunStream({ transport }, { cancellationTimeoutMs: 100 }));
      let starting!: ReturnType<typeof result.current.start>;
      act(() => { starting = result.current.start({ history: [] }); });
      let canceling!: Promise<void>;
      act(() => { canceling = result.current.cancelAndWait(); });
      const assertion = expect(canceling).rejects.toThrow('Timed out');
      await act(async () => { await vi.advanceTimersByTimeAsync(100); await assertion; });
      await act(async () => { acceptance.resolve({ runId: 'late-after-timeout' }); await starting; });
      expect(transport.stopRun).toHaveBeenCalledExactlyOnceWith('late-after-timeout');
    } finally { vi.useRealTimers(); }
  });
});

describe('cancellation acknowledgement identity', () => {
  it('uses a checkpoint identity without waiting for the original start response', async () => {
    const transport = createFakeChatTransport();
    const acceptance = cancellationDeferred<{ runId: string }>();
    let checkpoint!: NonNullable<import('../../../core/index.js').RunHandlers['onCheckpoint']>;
    transport.startRun = (_input, handlers) => { checkpoint = handlers.onCheckpoint!; return acceptance.promise; };
    transport.stopRun = vi.fn(async () => {});
    const { result } = renderHook(() => useRunStream({ transport }));
    let starting!: ReturnType<typeof result.current.start>;
    act(() => { starting = result.current.start({ history: [] }); });
    act(() => checkpoint({ id: 'reply', role: 'assistant', content: '', runId: 'checkpoint-run', runStatus: 'running' }));
    await act(() => result.current.cancelAndWait());
    expect(transport.stopRun).toHaveBeenCalledExactlyOnceWith('checkpoint-run');
    await act(async () => { acceptance.resolve({ runId: 'checkpoint-run' }); await starting; });
    expect(transport.stopRun).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('canceled');
  });

  it('a cancellation finishing after a new run starts cannot cancel the new stream', async () => {
    const transport = createFakeChatTransport();
    const stop = cancellationDeferred<void>();
    transport.stopRun = () => stop.promise;
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(() => result.current.start({ history: [] }));
    let canceling!: Promise<void>;
    act(() => { canceling = result.current.cancelAndWait(); });
    await act(() => result.current.start({ history: [] }));
    await act(async () => { stop.resolve(); await canceling; });
    act(() => transport.emit({ kind: 'text', text: 'new stream' }));
    expect(result.current.runId).toBe('run-2');
    expect(result.current.status).toBe('streaming');
    expect(result.current.events).toEqual([{ kind: 'text', text: 'new stream' }]);
  });
});

it('cancels the latest checkpoint run when a durable reply advances to another segment', async () => {
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useRunStream({ transport }));
  await act(() => result.current.start({ history: [] }));
  act(() => transport.calls[0]!.handlers.onCheckpoint!({
    id: 'reply', role: 'assistant', content: '', runId: 'next-segment', runStatus: 'running',
  }));
  await act(() => result.current.cancelAndWait());
  expect(transport.stoppedRunIds).toEqual(['next-segment']);
});

describe('duplicate attempt settlement', () => {
  it('settles once without an empty successful reply and ignores all later callbacks', async () => {
    const transport = createFakeChatTransport();
    const onDuplicate = vi.fn();
    const { result } = renderHook(() => useRunStream({ transport }, { onDuplicate }));
    await act(() => result.current.start({ history: [], userMessageId: 'user-1', attemptId: 'attempt-1' }));
    const { handlers, input } = transport.calls[0]!;
    act(() => handlers.onDuplicate?.({ outcome: 'duplicate' }));
    expect(result.current.status).toBe('duplicate');
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.events).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.runId).toBeNull();
    expect(input.signal.aborted).toBe(true);
    act(() => {
      handlers.onDuplicate?.({ outcome: 'duplicate' });
      handlers.onDone([]);
      handlers.onError(new Error('late error'));
      handlers.onEvent({ kind: 'text', text: 'late reply' });
      handlers.onToolInputDelta?.('tool', 'name', 'late');
      handlers.onCheckpoint?.({ id: 'reply', role: 'assistant', content: 'late', runId: 'late', runStatus: 'running' });
    });
    expect(result.current.status).toBe('duplicate');
    expect(result.current.events).toEqual([]);
    expect(result.current.toolInputDeltas).toEqual({});
    expect(onDuplicate).toHaveBeenCalledExactlyOnceWith({ outcome: 'duplicate', attemptId: 'attempt-1' });
    await act(() => result.current.cancelAndWait());
    expect(transport.stoppedRunIds).toEqual([]);
  });

  it('reports the typed duplicate outcome even if detaching rejects a pending start', async () => {
    const transport = createFakeChatTransport();
    transport.startRun = async (_input, handlers) => {
      handlers.onDuplicate?.({ outcome: 'duplicate' });
      throw new Error('subscription aborted');
    };
    const onDuplicate = vi.fn();
    const { result } = renderHook(() => useRunStream({ transport }, { onDuplicate }));
    await act(async () => {
      expect(await result.current.start({ history: [], attemptId: 'attempt-1' })).toBeNull();
    });
    expect(onDuplicate).toHaveBeenCalledExactlyOnceWith({ outcome: 'duplicate', attemptId: 'attempt-1' });
    expect(result.current.status).toBe('duplicate');
    expect(result.current.error).toBeNull();
  });

  it('does not let an old duplicate callback settle a new start or a reset', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useRunStream({ transport }));
    await act(() => result.current.start({ history: [] }));
    const old = transport.calls[0]!.handlers;
    await act(() => result.current.start({ history: [] }));
    act(() => old.onDuplicate?.({ outcome: 'duplicate' }));
    expect(result.current.status).toBe('streaming');
    const current = transport.calls[1]!.handlers;
    act(() => result.current.reset());
    act(() => current.onDuplicate?.({ outcome: 'duplicate' }));
    expect(result.current.status).toBe('idle');
  });
});

it('ignores a compatibility runId returned after synchronous duplicate settlement', async () => {
  const transport = createFakeChatTransport();
  transport.startRun = async (_input, handlers) => {
    handlers.onDuplicate?.({ outcome: 'duplicate' });
    return { runId: 'already-admitted-attempt' };
  };
  const { result } = renderHook(() => useRunStream({ transport }));
  await act(async () => { expect(await result.current.start({ history: [] })).toBeNull(); });
  expect(result.current.status).toBe('duplicate');
  expect(result.current.runId).toBeNull();
  expect(result.current.error).toBeNull();
});

it('ignores duplicate settlement from an unmounted subscription', async () => {
  const transport = createFakeChatTransport();
  const onDuplicate = vi.fn();
  const { result, unmount } = renderHook(() => useRunStream({ transport }, { onDuplicate }));
  await act(() => result.current.start({ history: [] }));
  unmount();
  transport.calls[0]!.handlers.onDuplicate?.({ outcome: 'duplicate' });
  expect(onDuplicate).not.toHaveBeenCalled();
});

it('keeps a pending duplicate outcome local when a newer start supersedes it', async () => {
  const transport = createFakeChatTransport();
  const first = cancellationDeferred<{ runId: string }>();
  const startRun = transport.startRun;
  let calls = 0;
  transport.startRun = async (input, handlers) => {
    if (++calls === 1) {
      handlers.onDuplicate?.({ outcome: 'duplicate' });
      return first.promise;
    }
    return startRun(input, handlers);
  };
  const { result } = renderHook(() => useRunStream({ transport }));
  let firstStart!: ReturnType<typeof result.current.start>;
  act(() => { firstStart = result.current.start({ history: [], attemptId: 'old' }); });
  await act(() => result.current.start({ history: [], attemptId: 'new' }));
  await act(async () => { first.resolve({ runId: 'ignored' }); expect(await firstStart).toBeNull(); });
  expect(result.current.status).toBe('streaming');
  expect(result.current.runId).toBe('run-1');
  expect(transport.stoppedRunIds).toEqual([]);
});
