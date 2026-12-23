import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { createBrowserChatQueueStorage, type ChatQueueStoragePort } from '../../hooks/queue-storage.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

function open(queueStorage: ChatQueueStoragePort) {
  const transport = createFakeChatTransport();
  const agents = [{ id: 'agent', name: 'Agent', available: true }];
  const pane = renderHook((conversationId: string) => useChatPane({ conversationId, transport, agents, queueStorage }),
    { initialProps: 'queue-a', reactStrictMode: true });
  async function send(text: string) {
    act(() => pane.result.current.composer.setDraft(text));
    await act(() => pane.result.current.send());
  }
  return { ...pane, transport, send };
}

it('restores only unsent text by conversation and never auto-flushes it, even after another run', async () => {
  const storage = createBrowserChatQueueStorage();
  const first = open(storage);
  await first.send('start');
  act(() => first.result.current.composer.addAttachment({ name: 'notes.txt', kind: 'file', path: 'attachment:temporary' }));
  await first.send('review notes');
  await first.send('another');
  first.unmount();
  expect(storage.read({ conversationId: 'queue-a' })).not.toContain('attachment:temporary');

  const next = open(storage);
  next.rerender('queue-b');
  expect(next.result.current.queuedMessages).toEqual([]);
  next.rerender('queue-a');
  const [review, another] = next.result.current.queuedMessages;
  expect(review).toMatchObject({ text: 'review notes', restored: true, needsReattach: ['notes.txt'] });
  expect(next.transport.calls).toHaveLength(0);
  await next.send('new run');
  await next.send('fresh queue');
  await act(async () => next.transport.finish());
  expect(next.transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['new run', 'fresh queue']);
  await act(async () => next.transport.finish());
  act(() => next.result.current.cancelQueuedMessage({ id: review!.id }));
  const sendNow = next.result.current.sendQueuedMessageNow;
  await act(async () => {
    await sendNow({ id: another!.id });
    await sendNow({ id: another!.id });
  });
  expect(next.transport.calls).toHaveLength(3);
  expect(next.transport.calls.at(-1)?.input.history.at(-1)?.content).toBe('another');
  expect(storage.read({ conversationId: 'queue-a' })).toBeNull();
});

it('continues sending from memory when storage reads and writes throw', async () => {
  const pane = open({ read() { throw new Error('blocked'); }, write() { throw new Error('full'); } });
  await pane.send('start');
  await pane.send('next');
  await act(async () => pane.transport.finish());
  expect(pane.transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['start', 'next']);
});
