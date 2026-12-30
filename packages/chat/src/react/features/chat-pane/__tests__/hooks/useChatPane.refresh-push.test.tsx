import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { peerChatMessage, type ChatMessage } from '../../../../../core/index.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const peer = (id: string) => peerChatMessage({ id, sender: 'terminal', uuid: id, runId: 'earlier', text: id });

function host() {
  const saved: ChatMessage[] = [];
  const pending: (() => void)[] = [];
  const listeners = new Set<() => void>();
  const held = { loads: false };
  const loadMessages = vi.fn(async () => {
    const snapshot = [...saved];
    if (held.loads) await new Promise<void>(resolve => { pending.push(resolve); });
    return snapshot;
  });
  const refreshSignal = {
    loadMessages,
    subscribe: ({ onChange }: { onChange: () => void }) => { listeners.add(onChange); return () => { listeners.delete(onChange); }; },
    visibility: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    focus: new EventTarget(),
  };
  const save = (message: ChatMessage) => { saved.push(message); for (const listener of listeners) listener(); };
  return { refreshSignal, loadMessages, save, held, pending, listeners };
}

it('does not reload an idle chat whose host announces changes, and loads an announced one at once', async () => {
  const h = host();
  const transport = createFakeChatTransport();
  const hook = renderHook(() => useChatPane({ transport, agents: [], refreshSignal: h.refreshSignal }));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(h.loadMessages).not.toHaveBeenCalled();
  await act(async () => { h.save(peer('one')); });
  expect(hook.result.current.conversation.messages.map(message => message.id)).toEqual(['one']);
  h.refreshSignal.visibility.visibilityState = 'hidden';
  await act(async () => { h.save(peer('two')); });
  expect(h.loadMessages).toHaveBeenCalledTimes(1);
  hook.unmount();
  expect(h.listeners.size).toBe(0);
});

it('reads again when a change is announced during a read', async () => {
  const h = host();
  h.held.loads = true;
  const transport = createFakeChatTransport();
  const hook = renderHook(() => useChatPane({ transport, agents: [], refreshSignal: h.refreshSignal }));
  await act(async () => { h.save(peer('one')); h.save(peer('two')); });
  await act(async () => { h.pending.shift()!(); });
  await act(async () => { h.pending.shift()!(); });
  expect(h.loadMessages).toHaveBeenCalledTimes(2);
  expect(hook.result.current.conversation.messages.map(message => message.id)).toEqual(['one', 'two']);
  hook.unmount();
});
