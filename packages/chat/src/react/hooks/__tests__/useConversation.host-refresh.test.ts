// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';
import { useConversation } from '../useConversation.js';

const earlier: ChatMessage = { id: 'earlier', role: 'assistant', content: 'Draft answer', createdAt: 1 };
const elsewhere: ChatMessage = { id: 'elsewhere', role: 'assistant', content: 'From another window', createdAt: 2 };

function host() {
  let saved: ChatMessage[] = [];
  const listeners = new Set<() => void>();
  const refreshSignal = {
    loadMessages: async () => saved,
    subscribe: ({ onChange }: { onChange: () => void }) => { listeners.add(onChange); return () => { listeners.delete(onChange); }; },
    visibility: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    focus: new EventTarget(),
  };
  const announce = async (next: ChatMessage[]) => {
    saved = next;
    await act(async () => { for (const listener of listeners) listener(); });
  };
  return { refreshSignal, announce };
}

describe.each(['claude', 'codex', undefined])('a host history announcement (agent %s)', (agentId) => {
  function mount() {
    const h = host();
    const transport = createFakeChatTransport();
    const hook = renderHook(() => useConversation({
      transport, initialMessages: [earlier], refreshSignal: h.refreshSignal, ...(agentId ? { agentId } : {}),
    }));
    return { ...h, transport, messages: () => hook.result.current.messages, hook };
  }

  it('refreshes the whole saved history', async () => {
    const f = mount();
    await f.announce([{ ...earlier, content: 'Edited elsewhere' }, elsewhere]);
    expect(f.messages().map(message => message.content)).toEqual(['Edited elsewhere', 'From another window']);
  });

  it('never lets an older snapshot overwrite or drop the person\'s own turn', async () => {
    const f = mount();
    let start!: (value: { runId: string }) => void;
    const startRun = f.transport.startRun;
    f.transport.startRun = async (input, handlers) => {
      await startRun(input, handlers);
      return new Promise(resolve => { start = resolve; });
    };
    let sent!: Promise<void>;
    act(() => { sent = f.hook.result.current.sendMessage('My question'); });
    const [, user, reply] = f.messages() as [ChatMessage, ChatMessage, ChatMessage];

    // Still unsent: a saved copy of the same row must not replace it.
    await f.announce([earlier, { ...user, content: '', inputPending: false }, elsewhere]);
    expect(f.messages().map(message => message.content)).toEqual(['Draft answer', 'My question', '', 'From another window']);

    await act(async () => { start({ runId: 'run-1' }); await sent; });
    act(() => { f.transport.emit({ kind: 'text', text: 'Half an answer' }); });
    const snapshot = [earlier, { ...user, inputPending: false }, { ...reply, content: 'Half', runStatus: 'running' as const }];
    await f.announce(snapshot);
    expect(f.messages()[2]).toMatchObject({ content: 'Half an answer', runStatus: 'running' });

    act(() => { f.transport.finish(); });
    await f.announce(snapshot);
    expect(f.messages().map(message => message.content)).toEqual(['Draft answer', 'My question', 'Half an answer', 'From another window']);
    expect(f.messages()[2]!.runStatus).toBe('succeeded');

    // A snapshot that has caught up, with a later change, is taken.
    const done = f.messages()[2]!;
    await f.announce([{ ...done, content: 'Half an answer, then a note' }]);
    expect(f.messages()[2]!.content).toBe('Half an answer, then a note');
    expect(f.messages()).toHaveLength(4);
  });
});
