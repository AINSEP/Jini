import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatPaneAgent, ChatPaneRuntimeAccess } from '../../types.js';
import { useChatPaneRuntimeInventory } from '../../hooks/useChatPaneRuntimeInventory.hooks.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const RETRY_20_40 = [20, 40];

function sleep(ms: number): Promise<void> {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

function runtimeAccess(
  overrides: Partial<ChatPaneRuntimeAccess> = {},
): ChatPaneRuntimeAccess {
  return {
    listAgents: vi.fn(async () => []),
    rescanAgents: vi.fn(async () => []),
    daemonOnline: vi.fn(async () => true),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
});

/** Overrides jsdom's `document.visibilityState` (an own property shadowing the prototype getter,
 *  removed again in `afterEach`); `dispatch` also fires `visibilitychange`. */
function setVisibility(state: DocumentVisibilityState, dispatch = true): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  if (dispatch) document.dispatchEvent(new Event('visibilitychange'));
}

describe('useChatPaneRuntimeInventory', () => {
  it('loads inventory, polls health, and exposes explicit rescan state', async () => {
    vi.useFakeTimers();
    const initial: ChatPaneAgent[] = [{ id: 'codex', name: 'Codex' }];
    const rescanned: ChatPaneAgent[] = [{ id: 'claude', name: 'Claude' }];
    const access = runtimeAccess({
      listAgents: vi.fn(async () => initial),
      rescanAgents: vi.fn(async () => rescanned),
    });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      pollIntervalMs: 100,
    }));

    await act(async () => {});
    expect(result.current.agents).toEqual(initial);
    expect(result.current.daemonOnline).toBe(true);

    await act(() => result.current.rescanAgents());
    expect(result.current.agents).toEqual(rescanned);
    expect(result.current.scanningAgents).toBe(false);

    await act(async () => vi.advanceTimersByTime(100));
    expect(access.daemonOnline).toHaveBeenCalledTimes(2);
  });

  it('refreshes an answered model list when due without blocking the picker or overlapping reads', async () => {
    vi.useFakeTimers();
    const chosen = { id: 'chosen', label: 'Chosen' };
    const added = { id: 'added', label: 'Added' };
    const agent = { id: 'codex', name: 'Codex', models: [chosen] };
    const next = deferred<readonly ChatPaneAgent[]>();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce([agent]).mockReturnValueOnce(next.promise);
    let refreshAt = Date.now() + 200;
    const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => refreshAt });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.agents).toEqual([agent]);
    expect(result.current.scanningAgents).toBe(false);
    refreshAt = Date.now() + 500;
    await act(async () => next.resolve([{ ...agent, models: [added, chosen] }]));
    expect(result.current.agents[0]?.models).toEqual([added, chosen]);
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('lets pending discovery finish on its own backoff after a healthy tick finds a new scan', async () => {
    vi.useFakeTimers();
    const agent = { id: 'codex', name: 'Codex', models: [{ id: 'old', label: 'Old' }] };
    const fresh = { ...agent, models: [{ id: 'new', label: 'New' }] };
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce([agent])
      .mockResolvedValueOnce([{ ...agent, discoveryPending: true }])
      .mockResolvedValue([fresh]);
    const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => Date.now() - 1 });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({
      access, pollIntervalMs: 100, retryDelaysMs: [150],
    }));
    await act(async () => {});
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenNthCalledWith(2, { fresh: true });
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.agents[0]?.discoveryPending).toBe(true);
    await act(async () => vi.advanceTimersByTime(50));
    expect(listAgents).toHaveBeenNthCalledWith(3, { fresh: true });
    expect(result.current.agents).toEqual([fresh]);
    unmount();
  });

  it('leaves a list without a host deadline to Rescan instead of re-reading it every tick', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValue([{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'M' }] }]);
    // Built once, outside the render callback: a new `access` each render is a new host, which
    // reloads on every render and never settles (55K listAgents calls before this assertion).
    const access = runtimeAccess({ listAgents });
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(300));
    expect(listAgents).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('picks up a replacement in the shared cache before the old deadline', async () => {
    vi.useFakeTimers();
    const agent = { id: 'codex', name: 'Codex', models: [{ id: 'old', label: 'Old' }] };
    const fresh = { ...agent, models: [{ id: 'new', label: 'New' }] };
    let refreshAt = Date.now() + 1_000;
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce([agent]).mockResolvedValue([fresh]);
    const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => refreshAt });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    refreshAt += 500;
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenNthCalledWith(2);
    expect(result.current.agents).toEqual([fresh]);
    unmount();
  });

  it('remains live after StrictMode replays the mount effect', async () => {
    const access = runtimeAccess({
      listAgents: vi.fn(async () => [{ id: 'codex', name: 'Codex' }]),
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    );
    const { result } = renderHook(
      () => useChatPaneRuntimeInventory({ access }),
      { wrapper },
    );

    await act(async () => {});
    expect(result.current.agents[0]?.id).toBe('codex');
  });

  it('ignores a stale capability response after switching to injected agents', async () => {
    const first = deferred<readonly ChatPaneAgent[]>();
    const access = runtimeAccess({ listAgents: vi.fn(() => first.promise) });
    const staticAgents: ChatPaneAgent[] = [{ id: 'antigravity', name: 'Antigravity' }];
    const { result, rerender } = renderHook(
      ({ currentAccess }: { currentAccess: ChatPaneRuntimeAccess | undefined }) =>
        useChatPaneRuntimeInventory({
          ...(currentAccess === undefined ? {} : { access: currentAccess }),
          initialAgents: staticAgents,
        }),
      { initialProps: { currentAccess: access as ChatPaneRuntimeAccess | undefined } },
    );

    rerender({ currentAccess: undefined });
    await act(async () => first.resolve([{ id: 'stale', name: 'Stale' }]));
    expect(result.current.agents).toEqual(staticAgents);
  });

  it('preserves prior inventory on rescan failure and ignores work after unmount', async () => {
    const pending = deferred<readonly ChatPaneAgent[]>();
    const access = runtimeAccess({
      listAgents: vi.fn(async () => [{ id: 'codex', name: 'Codex' }]),
      rescanAgents: vi
        .fn()
        .mockRejectedValueOnce('scan failed')
        .mockImplementationOnce(() => pending.promise),
    });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access }));
    await act(async () => {});

    await act(() => result.current.rescanAgents());
    expect(result.current.agents[0]?.id).toBe('codex');
    expect(result.current.runtimeInventoryError?.message).toBe('scan failed');

    let late!: Promise<void>;
    act(() => {
      late = result.current.rescanAgents();
    });
    unmount();
    await act(async () => pending.resolve([{ id: 'late', name: 'Late' }]));
    await late;
  });

  it('fails closed when initial inventory and daemon health requests reject', async () => {
    const access = runtimeAccess({
      listAgents: vi.fn(async () => {
        throw new Error('inventory unavailable');
      }),
      daemonOnline: vi.fn(async () => {
        throw new Error('daemon unavailable');
      }),
    });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      initialAgents: [{ id: 'stale', name: 'Stale' }],
    }));
    await act(async () => {});
    expect(result.current.agents).toEqual([]);
    expect(result.current.daemonOnline).toBe(false);
    expect(result.current.runtimeInventoryError?.message).toBe('inventory unavailable');
    expect(result.current.connectingAgents).toBe(true);
  });

  // 2026-09-28: a failed first load used to be final for the life of the pane — the daemon
  // restarting under an open chat left it on "No usable CLI is selected" until a hard reload.
  it('retries a failed initial load with backoff and reports connecting until an answer arrives', async () => {
    // Control each retry deadline so a slow CI worker cannot observe the third reply during the second retry.
    vi.useFakeTimers();
    const listAgents = vi
      .fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockRejectedValueOnce(new Error('GET /api/agents answered 500'))
      .mockRejectedValueOnce(new Error('GET /api/agents answered 502'))
      .mockResolvedValueOnce([{ id: 'claude', name: 'Claude' }]);
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      pollIntervalMs: 60_000,
      retryDelaysMs: RETRY_20_40,
    }));

    await act(async () => {});
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(result.current.connectingAgents).toBe(true);
    expect(result.current.agents).toEqual([]);

    await act(async () => vi.advanceTimersByTimeAsync(19));
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.connectingAgents).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(39));
    expect(listAgents).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(listAgents).toHaveBeenCalledTimes(3);
    expect(result.current.agents).toEqual([{ id: 'claude', name: 'Claude' }]);
    expect(result.current.connectingAgents).toBe(false);
    expect(result.current.runtimeInventoryError).toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(listAgents).toHaveBeenCalledTimes(3);
  });

  it('keeps retrying at the last backoff step while the daemon stays unreachable', async () => {
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>(async () => {
      throw new Error('GET /api/agents answered 500');
    });
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      pollIntervalMs: 60_000,
      retryDelaysMs: [5, 10],
    }));

    await waitFor(() => expect(listAgents.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(result.current.connectingAgents).toBe(true);
  });

  it('refetches the inventory as soon as the daemon comes back online', async () => {
    const listAgents = vi
      .fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockRejectedValueOnce(new Error('GET /api/agents answered 500'))
      .mockResolvedValueOnce([{ id: 'claude', name: 'Claude' }]);
    let online = false;
    const access = runtimeAccess({ listAgents, daemonOnline: vi.fn(async () => online) });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      pollIntervalMs: 10,
      retryDelaysMs: [60_000],
    }));

    await act(async () => {});
    expect(result.current.daemonOnline).toBe(false);
    expect(listAgents).toHaveBeenCalledTimes(1);

    online = true;
    await waitFor(() => expect(result.current.agents).toEqual([{ id: 'claude', name: 'Claude' }]));
    expect(result.current.daemonOnline).toBe(true);
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.connectingAgents).toBe(false);
  });

  it('does not refetch on the first online report, only on an offline-to-online transition', async () => {
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>(async () => {
      throw new Error('GET /api/agents answered 500');
    });
    const daemonOnline = vi.fn(async () => true);
    const access = runtimeAccess({ listAgents, daemonOnline });
    renderHook(() => useChatPaneRuntimeInventory({
      access,
      pollIntervalMs: 10,
      retryDelaysMs: [60_000],
    }));

    await waitFor(() => expect(daemonOnline.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(listAgents).toHaveBeenCalledTimes(1);
  });

  it('refetches on window focus and on the tab becoming visible while no answer has arrived', async () => {
    const listAgents = vi
      .fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockRejectedValueOnce(new Error('GET /api/agents answered 500'))
      .mockRejectedValueOnce(new Error('GET /api/agents answered 500'))
      .mockResolvedValue([{ id: 'claude', name: 'Claude' }]);
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      retryDelaysMs: [60_000],
    }));
    await act(async () => {});
    expect(listAgents).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(listAgents).toHaveBeenCalledTimes(2);

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(listAgents).toHaveBeenCalledTimes(3);
    expect(result.current.agents).toEqual([{ id: 'claude', name: 'Claude' }]);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(listAgents).toHaveBeenCalledTimes(3);
  });

  it('polls health only while the tab is visible, checking once when it is shown again', async () => {
    vi.useFakeTimers();
    const access = runtimeAccess();
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    expect(access.daemonOnline).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTime(100));
    expect(access.daemonOnline).toHaveBeenCalledTimes(2);

    await act(async () => setVisibility('hidden'));
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(2);

    await act(async () => setVisibility('visible'));
    expect(access.daemonOnline).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTime(100));
    expect(access.daemonOnline).toHaveBeenCalledTimes(4);

    unmount();
    await act(async () => setVisibility('visible'));
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(4);
  });

  it('starts no health interval when mounted in a hidden tab, but still checks once', async () => {
    vi.useFakeTimers();
    setVisibility('hidden', false);
    const access = runtimeAccess();
    renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(1);
  });

  it('skips a health tick while the previous status call is still in flight', async () => {
    vi.useFakeTimers();
    const pending = deferred<boolean>();
    const daemonOnline = vi.fn<ChatPaneRuntimeAccess['daemonOnline']>().mockReturnValueOnce(pending.promise).mockResolvedValue(true);
    const access = runtimeAccess({ daemonOnline });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});

    await act(async () => vi.advanceTimersByTime(300));
    expect(daemonOnline).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(true));
    expect(result.current.daemonOnline).toBe(true);
    await act(async () => vi.advanceTimersByTime(100));
    expect(daemonOnline).toHaveBeenCalledTimes(2);
  });

  it('treats a resolved empty list as a finished answer, not something to retry', async () => {
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>(async () => []);
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      access,
      retryDelaysMs: [5],
    }));
    await act(async () => {});
    await sleep(50);
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(result.current.connectingAgents).toBe(false);
  });

  it('starts scanningAgents true synchronously when access is supplied at mount', async () => {
    // The load effect only flips `scanningAgents` to `true` once it runs, which is after the
    // first paint. If the initial state were `false` there would be one rendered frame where
    // detection is neither loaded nor marked as loading — the frame that used to make
    // `ChatPane`'s "No usable CLI" banner flash on reload. Asserted with no `act()` in between so
    // this reads the very first synchronous render, before the effect has any chance to run.
    const access = runtimeAccess({
      listAgents: vi.fn(() => new Promise<ChatPaneAgent[]>(() => {})),
    });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({ access }));
    expect(result.current.scanningAgents).toBe(true);
  });

  it('starts scanningAgents false synchronously when no access is supplied at mount', () => {
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      initialAgents: [{ id: 'static', name: 'Static' }],
    }));
    expect(result.current.scanningAgents).toBe(false);
  });

  it('safely no-ops explicit inventory actions when runtime access is absent', async () => {
    const { result } = renderHook(() => useChatPaneRuntimeInventory({
      initialAgents: [{ id: 'static', name: 'Static' }],
    }));
    await act(() => result.current.rescanAgents());
    expect(result.current.agents[0]?.id).toBe('static');
    expect(result.current.daemonOnline).toBe(false);
  });
});

it('shows cached models immediately and refreshes while the host probe is pending', async () => {
  vi.useFakeTimers();
  let calls = 0;
  const access: ChatPaneRuntimeAccess = {
    daemonOnline: async () => true,
    rescanAgents: async () => [],
    listAgents: async () => {
      calls++;
      return [{ id: 'claude', name: 'Claude', discoveryPending: calls === 1,
        models: [{ id: calls === 1 ? 'previous-v1' : 'exact-model-v2', label: calls === 1 ? 'previous-v1' : 'exact-model-v2' }] }];
    },
  };
  const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
  await act(async () => {});
  expect(result.current.agents[0]?.models?.[0]?.id).toBe('previous-v1');
  expect(result.current.scanningAgents).toBe(false);
  await act(async () => vi.advanceTimersByTime(20));
  expect(result.current.agents[0]?.models?.[0]?.id).toBe('exact-model-v2');
  expect(calls).toBe(2);
  await act(async () => vi.advanceTimersByTime(100));
  expect(calls).toBe(2);
  unmount();
});

it('backs off through the finite host sweep window and then stops across focus and health ticks', async () => {
  vi.useFakeTimers();
  const pending: ChatPaneAgent[] = [{ id: 'codex', name: 'Codex', discoveryPending: true }];
  const listAgents = vi.fn(async () => pending);
  const access = runtimeAccess({ listAgents });
  const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access }));
  await act(async () => {});
  expect(listAgents).toHaveBeenCalledTimes(1);
  for (const [step, delay] of [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 120_000, 240_000, 420_000].entries()) {
    const calls = step + 2;
    await act(async () => vi.advanceTimersByTime(delay - 1));
    expect(listAgents).toHaveBeenCalledTimes(calls - 1);
    await act(async () => vi.advanceTimersByTime(1));
    expect(listAgents).toHaveBeenCalledTimes(calls);
  }
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(result.current.catalogStalled).toBe(true);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  // Behaviour change (catalogStalled): a focus on a stalled inventory makes ONE fresh attempt (was 11, none).
  expect(listAgents).toHaveBeenCalledTimes(12);
  expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
  expect(result.current.catalogStalled).toBe(true);
  expect(result.current.agents).toEqual(pending);
  expect(result.current.scanningAgents).toBe(false);
  unmount();
});

it('stops pending retries when a slow response outlives the discovery deadline', async () => {
  vi.useFakeTimers();
  const pending: ChatPaneAgent[] = [{ id: 'codex', name: 'Codex', discoveryPending: true }];
  const slow = deferred<readonly ChatPaneAgent[]>();
  const listAgents = vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending).mockResolvedValueOnce(pending).mockReturnValueOnce(slow.promise).mockResolvedValue(pending);
  const access = runtimeAccess({ listAgents });
  const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access }));
  await act(async () => {});
  for (const delay of [1_000, 2_000, 4_000, 8_000]) {
    await act(async () => vi.advanceTimersByTime(delay));
  }
  expect(listAgents).toHaveBeenCalledTimes(5);
  await act(async () => vi.advanceTimersByTime(15 * 60_000));
  await act(async () => slow.resolve(pending));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(listAgents).toHaveBeenCalledTimes(5);
  unmount();
});

it('waits for the host cache refresh deadline when it is later than the pending backoff step', async () => {
  vi.useFakeTimers();
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
    .mockResolvedValueOnce([{ id: 'codex', name: 'Codex', discoveryPending: true }])
    .mockResolvedValue([{ id: 'codex', name: 'Codex' }]);
  const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => Date.now() + 30_000 });
  const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTime(29_999));
  expect(listAgents).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(1));
  expect(listAgents).toHaveBeenCalledTimes(2);
  unmount();
});

it.each([
  { cooldown: 60_000, expectedReads: 3 },
  { cooldown: 16 * 60_000, expectedReads: 2 },
])('honors a failed fresh read cooldown of $cooldown ms', async ({ cooldown, expectedReads }) => {
  vi.useFakeTimers();
  const pending = [{ id: 'codex', name: 'Codex', discoveryPending: true }];
  const ready = [{ id: 'codex', name: 'Codex' }];
  const failure = new Error('GET /api/agents answered 503');
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
    .mockResolvedValueOnce(pending).mockRejectedValueOnce(failure).mockResolvedValue(ready);
  let refreshAt = Date.now() + 16 * 60_000;
  const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => refreshAt });
  const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
  await act(async () => {});
  expect(listAgents).toHaveBeenCalledTimes(1);
  expect(result.current.catalogStalled).toBe(false);
  refreshAt = Date.now() + 5_000 + cooldown;
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(listAgents.mock.calls).toEqual([[], [{ fresh: true }]]);
  expect(result.current.runtimeInventoryError).toBe(failure);
  expect(result.current.agents).toEqual(pending);
  await act(async () => vi.advanceTimersByTimeAsync(cooldown - 1));
  expect(listAgents).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(listAgents).toHaveBeenCalledTimes(expectedReads);
  expect(result.current.catalogStalled).toBe(expectedReads === 2);
  unmount();
});

it('schedules no pending-discovery retry when retryDelaysMs is empty', async () => {
  vi.useFakeTimers();
  const listAgents = vi.fn(async (): Promise<readonly ChatPaneAgent[]> => [
    { id: 'codex', name: 'Codex', discoveryPending: true },
  ]);
  const access = runtimeAccess({ listAgents });
  const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [] }));
  await act(async () => {});
  await act(async () => vi.advanceTimersByTime(20 * 60_000));
  expect(listAgents).toHaveBeenCalledTimes(1);
  unmount();
});

it.each([
  { delays: [], description: 'empty' },
  { delays: [0, -20, 0.5, NaN, Infinity, 2 ** 31], description: 'invalid' },
])('disables automatic failure backoff for $description delays and keeps manual recovery', async ({ delays }) => {
  vi.useFakeTimers();
  const failure = new Error('GET /api/agents answered 500');
  const ready = [{ id: 'codex', name: 'Codex' }];
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
    .mockRejectedValueOnce(failure).mockResolvedValue(ready);
  const rescanAgents = vi.fn(async () => ready);
  const access = runtimeAccess({ listAgents, rescanAgents });
  const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: delays }));
  await act(async () => {});
  expect(result.current.connectingAgents).toBe(true);
  expect(result.current.runtimeInventoryError).toBe(failure);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(listAgents).toHaveBeenCalledTimes(1);
  await act(() => result.current.rescanAgents());
  expect(rescanAgents).toHaveBeenCalledTimes(1);
  expect(result.current.agents).toEqual(ready);
  expect(result.current.runtimeInventoryError).toBeNull();
  unmount();
});

it('recovers on reconnect with empty backoff and stops all reads on unmount', async () => {
  vi.useFakeTimers();
  const ready = [{ id: 'codex', name: 'Codex' }];
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
    .mockRejectedValueOnce(new Error('GET /api/agents answered 503')).mockResolvedValue(ready);
  const daemonOnline = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const access = runtimeAccess({ listAgents, daemonOnline });
  const { result, unmount } = renderHook(() =>
    useChatPaneRuntimeInventory({ access, retryDelaysMs: [], pollIntervalMs: 100 }));
  await act(async () => vi.advanceTimersByTimeAsync(99));
  expect(listAgents).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(listAgents).toHaveBeenCalledTimes(2);
  expect(result.current.agents).toEqual(ready);
  unmount();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(listAgents).toHaveBeenCalledTimes(2);
  expect(daemonOnline).toHaveBeenCalledTimes(2);
});

it('cancels an armed failure backoff on unmount', async () => {
  vi.useFakeTimers();
  const listAgents = vi.fn().mockRejectedValue(new Error('GET /api/agents answered 503'));
  const access = runtimeAccess({ listAgents });
  const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
  await act(async () => vi.advanceTimersByTimeAsync(19));
  expect(listAgents).toHaveBeenCalledTimes(1);
  unmount();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(listAgents).toHaveBeenCalledTimes(1);
});

it('ignores a window focus while the tab is hidden', async () => {
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>().mockRejectedValue(new Error('GET /api/agents answered 500'));
  const daemonOnline = vi.fn(async () => true);
  const access = runtimeAccess({ listAgents, daemonOnline });
  const { unmount } = renderHook(() => useChatPaneRuntimeInventory({
    access,
    retryDelaysMs: [60_000],
  }));
  await act(async () => {});
  setVisibility('hidden', false);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(listAgents).toHaveBeenCalledTimes(1);
  expect(daemonOnline).toHaveBeenCalledTimes(1);
  unmount();
});

const CATALOG = { source: 'rpc', freshness: 'fresh', fetchedAt: 'now', expiresAt: 'later', coverage: 'account' } as const;
const mismatched: ChatPaneAgent[] = [{ id: 'codex', name: 'Codex', available: true,
  modelCatalog: { ...CATALOG, launchFingerprint: 'new' },
  defaultModelResolution: { status: 'resolved', id: 'm', source: 'rpc', resolvedAt: 'now', launchFingerprint: 'old' } }];
const settled: ChatPaneAgent[] = [{ ...mismatched[0]!, defaultModelResolution: {
  status: 'resolved', id: 'm', source: 'rpc', resolvedAt: 'now', launchFingerprint: 'new' } }];

describe('catalog readiness after a daemon restart', () => {
  it('retries a launch-fingerprint mismatch with fresh reads until the catalog agrees', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce(mismatched).mockResolvedValue(settled);
    const access = runtimeAccess({ listAgents });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
    await act(async () => {});
    expect(listAgents).toHaveBeenNthCalledWith(1);
    await act(async () => vi.advanceTimersByTime(20));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
    expect(result.current.agents).toEqual(settled);
    expect(result.current.catalogStalled).toBe(false);
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(listAgents).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('reloads fresh on every offline-to-online transition even after an earlier answer', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>(async () => settled);
    const daemonOnline = vi.fn<ChatPaneRuntimeAccess['daemonOnline']>()
      .mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true);
    const access = runtimeAccess({ listAgents, daemonOnline });
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, pollIntervalMs: 100 }));
    await act(async () => {});
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(100));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
    unmount();
  });

  it('sets catalogStalled when the pending window ends, retries once on focus and visibility, and clears on an answer', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>(async () => mismatched);
    const access = runtimeAccess({ listAgents, getAgentsRefreshAt: () => Date.now() + 16 * 60_000 });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [15 * 60_000] }));
    await act(async () => {});
    expect(result.current.catalogStalled).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(15 * 60_000 - 1));
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.catalogStalled).toBe(true);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(listAgents).toHaveBeenCalledTimes(3);
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
    expect(result.current.catalogStalled).toBe(true);
    await act(async () => { setVisibility('visible'); });
    expect(listAgents).toHaveBeenCalledTimes(4);
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
    listAgents.mockResolvedValue(settled);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.catalogStalled).toBe(false);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(listAgents).toHaveBeenCalledTimes(5);
    unmount();
  });

  it('keeps retrying fresh after a failed fresh re-read that follows an answer, then stalls at the window end', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce(mismatched).mockRejectedValueOnce(new Error('daemon restarting')).mockResolvedValue(settled);
    const access = runtimeAccess({ listAgents });
    const { result, unmount } = renderHook(() => useChatPaneRuntimeInventory({ access, retryDelaysMs: [20] }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(20));
    expect(result.current.agents).toEqual(mismatched);
    await act(async () => vi.advanceTimersByTime(40));
    expect(listAgents).toHaveBeenCalledTimes(3);
    expect(result.current.agents).toEqual(settled);
    unmount();
  });
});

describe('how often the inventory is read', () => {
  const codex: ChatPaneAgent = { id: 'codex', name: 'Codex' };
  const claude: ChatPaneAgent = { id: 'claude', name: 'Claude' };

  it('does not poll health every five seconds by default', async () => {
    vi.useFakeTimers();
    const access = runtimeAccess({ listAgents: vi.fn(async () => [codex]) });
    renderHook(() => useChatPaneRuntimeInventory({ access }));
    await act(async () => {});

    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(2);
  });

  it('checks every five seconds while the daemon is offline', async () => {
    vi.useFakeTimers();
    const access = runtimeAccess({
      listAgents: vi.fn(async () => [codex]),
      daemonOnline: vi.fn(async () => false),
    });
    renderHook(() => useChatPaneRuntimeInventory({ access }));
    await act(async () => {});

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(access.daemonOnline).toHaveBeenCalledTimes(3);
  });

  it('shows a newly installed agent when the window regains focus', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>().mockResolvedValueOnce([codex]).mockResolvedValue([codex, claude]);
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({ access }));
    await act(async () => {});

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current.agents).toEqual([codex, claude]);
    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
  });

  it('shows a newly installed agent within five minutes without focus or a reload', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>().mockResolvedValueOnce([codex]).mockResolvedValue([codex, claude]);
    const access = runtimeAccess({ listAgents });
    const { result } = renderHook(() => useChatPaneRuntimeInventory({ access }));
    await act(async () => {});

    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(listAgents).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(listAgents).toHaveBeenCalledTimes(2);
    expect(result.current.agents).toEqual([codex, claude]);
  });
});
