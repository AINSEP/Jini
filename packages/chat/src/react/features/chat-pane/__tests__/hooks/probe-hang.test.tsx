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

describe('probe', () => {
  it('no deadline, 300 at once (original)', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValue([{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'M' }] }]);
    const daemonOnline = vi.fn(async () => true);
    console.log('A render');
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access: runtimeAccess({ listAgents, daemonOnline }), pollIntervalMs: 100 }));
    console.log('B first act');
    await act(async () => {});
    console.log('C advance', listAgents.mock.calls.length, daemonOnline.mock.calls.length);
    await act(async () => { vi.advanceTimersByTime(300); });
    console.log('D after advance', listAgents.mock.calls.length, daemonOnline.mock.calls.length);
    expect(listAgents).toHaveBeenCalledTimes(1);
    unmount();
    console.log('E done');
  });
  it('no deadline, 100 x3', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValue([{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'M' }] }]);
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access: runtimeAccess({ listAgents }), pollIntervalMs: 100 }));
    await act(async () => {});
    for (let i = 0; i < 3; i++) { console.log('tick', i); await act(async () => { vi.advanceTimersByTime(100); }); }
    expect(listAgents).toHaveBeenCalledTimes(1);
    unmount();
  });
  it('no models, 300 at once', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>().mockResolvedValue([{ id: 'codex', name: 'Codex' }]);
    const { unmount } = renderHook(() => useChatPaneRuntimeInventory({ access: runtimeAccess({ listAgents }), pollIntervalMs: 100 }));
    await act(async () => {});
    console.log('no-models advance');
    await act(async () => { vi.advanceTimersByTime(300); });
    console.log('no-models after');
    unmount();
  });
});
