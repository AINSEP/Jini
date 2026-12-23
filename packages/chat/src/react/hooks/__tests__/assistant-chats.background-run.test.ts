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
    const fetchRunStatus = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('succeeded');
    const { client } = makeClient();
    const { result, unmount } = renderHook(() => client.useAssistantChats({ port }, {
      backgroundRuns: { fetchRunStatus, onRunFinished },
    }));
    act(() => result.current.select({ id: 'a' }));
    await settle();
    act(() => result.current.select({ id: 'b' }));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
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
    expect(fetchRunStatus.mock.calls).toEqual([['live-run'], ['live-run']]);
    expect(onRunFinished).toHaveBeenCalledTimes(1);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
