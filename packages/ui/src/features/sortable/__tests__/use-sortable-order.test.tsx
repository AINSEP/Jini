import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { emptySortableOrder, type SortableCommand, type SortableOrder } from '../index.js';
import { useSortableOrder, type SortableOrderPort } from '../react/use-sortable-order.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function order(...items: string[]): SortableOrder {
  return { version: 1, groups: [{ id: 'work', items }] };
}

function subscriptions() {
  let listener: () => void;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((onChange: () => void) => { listener = onChange; return unsubscribe; });
  return { subscribe, unsubscribe, notify: () => listener() };
}

async function mountReady(port: SortableOrderPort) {
  const view = renderHook(() => useSortableOrder({ port }));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  return view;
}

const firstMove: SortableCommand = { type: 'move-item', group: 'work', item: 'a', anchor: 'b', position: 'after' };
const secondMove: SortableCommand = { type: 'move-item', group: 'work', item: 'c', anchor: 'b', position: 'before' };

it('loads once, saves moves in order, and coalesces subscription reads until the saves settle', async () => {
  const initial = order('a', 'b', 'c');
  const first = order('b', 'a', 'c');
  const second = order('c', 'b', 'a');
  const external = order('a', 'c', 'b');
  const firstSave = deferred<void>();
  const secondSave = deferred<void>();
  const load = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(external);
  const save = vi.fn<SortableOrderPort['save']>().mockReturnValueOnce(firstSave.promise).mockReturnValueOnce(secondSave.promise);
  const { subscribe, notify, unsubscribe } = subscriptions();
  const view = await mountReady({ load, save, subscribe });
  expect(view.result.current.order).toEqual(initial);

  act(() => {
    view.result.current.onOrderChange(first, { command: firstMove });
    view.result.current.onOrderChange(second, { command: secondMove });
    notify();
    notify();
  });
  expect(view.result.current.order).toEqual(second);
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ next: first, command: firstMove }));
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => firstSave.resolve());
  expect(save).toHaveBeenNthCalledWith(2, { next: second, command: secondMove });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => secondSave.resolve());
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.result.current.order).toEqual(external);
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('reloads persisted order after a failed save even if a queued save succeeds', async () => {
  const firstSave = deferred<void>();
  const secondSave = deferred<void>();
  const load = vi.fn().mockResolvedValueOnce(order('a', 'b', 'c')).mockResolvedValueOnce(order('a', 'c', 'b'));
  const save = vi.fn<SortableOrderPort['save']>().mockReturnValueOnce(firstSave.promise).mockReturnValueOnce(secondSave.promise);
  const { result } = await mountReady({ load, save });
  act(() => {
    result.current.onOrderChange(order('b', 'a', 'c'), { command: firstMove });
    result.current.onOrderChange(order('c', 'b', 'a'), { command: secondMove });
  });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

  await act(async () => firstSave.reject(new Error('Storage unavailable')));
  expect(save).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(1);
  const saveError = result.current.saveError;

  await act(async () => secondSave.resolve());
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.current.order).toEqual(order('a', 'c', 'b'));
  expect(saveError).toBe('Could not save the order. The saved order will be loaded again.');
});

it('ignores a subscription load that resolves after a more recent save', async () => {
  const staleRead = deferred<SortableOrder>();
  const save = vi.fn<SortableOrderPort['save']>().mockResolvedValue(undefined);
  const load = vi.fn().mockResolvedValueOnce(emptySortableOrder()).mockReturnValueOnce(staleRead.promise);
  const { subscribe, notify } = subscriptions();
  const { result } = await mountReady({ load, save, subscribe });
  act(notify);
  expect(load).toHaveBeenCalledTimes(2);

  const saved = order('b', 'a', 'c');
  await act(async () => result.current.onOrderChange(saved, { command: firstMove }));
  expect(save).toHaveBeenCalledExactlyOnceWith({ next: saved, command: firstMove });

  await act(async () => staleRead.resolve(order('a', 'b', 'c')));
  expect(result.current.order).toEqual(saved);
  expect(load).toHaveBeenCalledTimes(2);
});
