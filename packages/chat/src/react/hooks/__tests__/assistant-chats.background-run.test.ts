import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { conv, createFakePort, makeClient, reply, settle } from './assistant-chats.fixtures.js';

it('reports one offscreen finish after reconnect and ignores runs already saved as terminal', async () => {
  vi.useFakeTimers();
  try {
    const { port } = createFakePort({
      conversations: [conv('a'), conv('b')],
      messages: {
        a: [reply('old', { runId: 'old-run' }), reply('live', { runId: 'live-run', runStatus: 'running' }),
          { id: 'peer', role: 'assistant', content: 'A peer update' }],
        b: [{ id: 'legacy', runId: 'legacy-run', role: 'assistant', content: 'Old reply without a status' }],
      },
    });
    const onRunFinished = vi.fn();
    const fetchRunStatus = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('running').mockResolvedValue('succeeded');
    const { client } = makeClient();
    const { result, unmount } = renderHook(() => client.useAssistantChats({ port }, {
      backgroundRuns: { fetchRunStatus, onRunFinished },
    }));
    act(() => result.current.select({ id: 'a' }));
    await settle();
    act(() => result.current.select({ id: 'b' }));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(onRunFinished).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(onRunFinished).toHaveBeenCalledExactlyOnceWith({
      runId: 'live-run', conversationId: 'a', outcome: 'succeeded',
    });
    act(() => result.current.select({ id: 'a' }));
    await settle();
    act(() => result.current.select({ id: 'b' }));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(fetchRunStatus.mock.calls).toEqual([['live-run'], ['live-run'], ['live-run']]);
    expect(onRunFinished).toHaveBeenCalledTimes(1);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

/** Chat `a` holds a run its saved history calls running; chat `b` is empty. */
async function openThenHide(statuses: readonly string[]) {
  const { port } = createFakePort({
    conversations: [conv('a'), conv('b')],
    messages: { a: [reply('live', { runId: 'live-run', runStatus: 'running' })] },
  });
  const onRunFinished = vi.fn();
  const fetchRunStatus = vi.fn();
  for (const status of statuses) fetchRunStatus.mockResolvedValueOnce(status);
  fetchRunStatus.mockResolvedValue(statuses.at(-1));
  const { client } = makeClient();
  const backgroundRuns = { fetchRunStatus, onRunFinished };
  const view = renderHook(({ enabled }) => client.useAssistantChats({ port }, enabled ? { backgroundRuns } : {}),
    { initialProps: { enabled: true } });
  const show = async (id: string) => { act(() => view.result.current.select({ id })); await settle(); };
  await show('a');
  await show('b');
  return { ...view, port, show, onRunFinished };
}

it('does not report a run that had already finished when its history was loaded', async () => {
  vi.useFakeTimers();
  try {
    const { onRunFinished, unmount } = await openThenHide(['succeeded']);
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(onRunFinished).not.toHaveBeenCalled();
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('reports a run that finished while hidden when the person returns before the next poll', async () => {
  vi.useFakeTimers();
  try {
    const { port, show, onRunFinished, unmount } = await openThenHide(['running']);
    await act(() => vi.advanceTimersByTimeAsync(500));
    port.loadMessages.mockImplementationOnce(async () => [reply('live', { runId: 'live-run', endedAt: Date.now() })]);
    await show('a');
    expect(onRunFinished).toHaveBeenCalledExactlyOnceWith({ runId: 'live-run', conversationId: 'a', outcome: 'succeeded' });
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a known run while the host drops and restores the port', async () => {
  vi.useFakeTimers();
  try {
    const { rerender, onRunFinished, unmount } = await openThenHide(['running', 'succeeded']);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    rerender({ enabled: false });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    rerender({ enabled: true });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(onRunFinished).toHaveBeenCalledExactlyOnceWith({ runId: 'live-run', conversationId: 'a', outcome: 'succeeded' });
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
