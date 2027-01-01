import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../../core/messages.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { createBrowserChatQueueStorage, type ChatQueueStoragePort } from '../../hooks/queue-storage.js';
import { acceptedInputEvent, acceptedInputUserEvent } from '../../../../../core/accepted-input.js';
import { useChatPane, type UseChatPaneOptions } from '../../hooks/useChatPane.hooks.js';

function open(queueStorage: ChatQueueStoragePort, options: Partial<UseChatPaneOptions> = {}) {
  const transport = createFakeChatTransport();
  const agents = [{ id: 'agent', name: 'Agent', available: true }];
  const pane = renderHook(({ conversationId, storage }: { conversationId: string; storage: ChatQueueStoragePort }) =>
    useChatPane({ conversationId, transport, agents, queueStorage: storage, ...options }),
  { initialProps: { conversationId: 'queue-a', storage: queueStorage }, reactStrictMode: true });
  async function send(text: string) {
    act(() => pane.result.current.composer.setDraft(text));
    await act(() => pane.result.current.send());
  }
  return { ...pane, transport, send, rerender: (conversationId: string, storage = queueStorage) => pane.rerender({ conversationId, storage }) };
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

it('keeps a message submitted behind a host Stop held after a reload', async () => {
  const storage = createBrowserChatQueueStorage({ prefix: 'stopped-reload' });
  const first = open(storage);
  first.transport.stopRun = () => new Promise<void>(() => {});
  await first.send('start');
  act(() => { void first.result.current.conversation.cancelAndWait().catch(() => {}); });
  await first.send('after the stop');
  first.unmount();

  const next = open(storage);
  expect(next.result.current.queuedMessages).toMatchObject([{ text: 'after the stop', restored: true }]);
  expect(next.transport.calls).toHaveLength(0);
});

it.each([true, false])('continues sending from memory when storage fails (blocked read: %s)', async blocked => {
  const read = vi.fn(() => {
    if (blocked) throw new Error('blocked');
    return null;
  });
  const write = vi.fn(() => { throw new Error('full'); });
  const pane = open({ read, write });
  await pane.send('start');
  await pane.send('next');
  await act(async () => pane.transport.finish());
  expect(pane.transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['start', 'next']);
  expect(read).toHaveBeenCalled();
  if (blocked) expect(write).not.toHaveBeenCalled();
  else expect(write).toHaveBeenCalledWith(expect.objectContaining({ value: expect.stringContaining('next') }));
});

it('uses the current guard once for restored text, receipts and host context', async () => {
  const runContext = vi.fn(() => ({}));
  const redactUserText = vi.fn(({ text }: { text: string }) =>
    ({ text: text === 'stored text' ? 'clean text' : 'unexpected second pass', secretRedacted: true, count: 1 }));
  const pane = open({ read: () => JSON.stringify([{ id: 'saved', text: 'stored text' }]), write() {} }, { runContext, redactUserText });
  await act(() => pane.result.current.sendQueuedMessageNow({ id: 'saved' }));
  expect(redactUserText).toHaveBeenCalledOnce();
  expect(runContext).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'clean text' }));
  const user = pane.transport.calls[0]?.input.history.at(-1);
  expect(user?.content).toBe('clean text');
  expect(acceptedInputEvent({ event: user!.events![0]! })?.data).toMatchObject({ id: 'saved', text: 'clean text' });
});

function memoryStorage(entries: { id: string; text: string }[] = []) {
  let value: string | null = entries.length ? JSON.stringify(entries) : null;
  return {
    read: () => value,
    write: vi.fn(({ value: next }: { value: string | null }) => { value = next; }),
  };
}

it('rehydrates when the storage owner changes under the same conversation id', async () => {
  const first = memoryStorage([{ id: 'first', text: 'first owner' }]);
  const second = memoryStorage([{ id: 'second', text: 'second owner' }]);
  const pane = open(first);
  expect(pane.result.current.queuedMessages.map(input => input.id)).toEqual(['first']);
  pane.rerender('queue-a', second);
  expect(pane.result.current.queuedMessages.map(input => input.id)).toEqual(['second']);
  expect(second.write).not.toHaveBeenCalled();
  act(() => pane.result.current.cancelQueuedMessage({ id: 'second' }));
  expect(second.read()).toBeNull();
  expect(first.read()).toBe(JSON.stringify([{ id: 'first', text: 'first owner' }]));
  expect(first.write).not.toHaveBeenCalled();
});

it('persists the reserved rows until the next run is accepted', async () => {
  const storage = memoryStorage();
  const pane = open(storage);
  await pane.send('start');
  await pane.send('first queued input');
  await pane.send('second queued input');
  const saved = storage.read();
  expect(JSON.parse(saved!).map((input: { text: string }) => input.text)).toEqual(['first queued input', 'second queued input']);
  const start = pane.transport.startRun;
  let accept!: () => void;
  const pending = new Promise<void>(resolve => { accept = resolve; });
  pane.transport.startRun = vi.fn<typeof start>(async (...args) => {
    await pending;
    return start(...args);
  });
  act(() => pane.transport.finish());
  await waitFor(() => expect(pane.transport.startRun).toHaveBeenCalledOnce());
  expect(storage.read()).toBe(saved);
  const other = open(storage);
  await other.send('other run');
  await other.send('later input');
  const remaining = other.result.current.queuedMessages.find(input => input.text === 'later input');

  await act(async () => accept());
  expect(pane.transport.calls.at(-1)?.input.history.at(-1)?.content).toBe('first queued input\n\nsecond queued input');
  expect(pane.result.current.queuedMessages).toEqual([]);
  expect(JSON.parse(storage.read()!)).toEqual([{ id: remaining!.id, text: 'later input', names: [] }]);
});

it('merges additions and removals by id across two panes on the same conversation', async () => {
  const storage = memoryStorage([{ id: 'saved', text: 'earlier input' }]);
  const first = open(storage);
  const second = open(storage);
  await first.send('first run');
  await second.send('second run');
  await first.send('first pane input');
  await second.send('second pane input');
  const savedTexts = () => JSON.parse(storage.read()!).map((entry: { text: string }) => entry.text);
  expect(savedTexts()).toEqual(['earlier input', 'first pane input', 'second pane input']);
  act(() => first.result.current.cancelQueuedMessage({ id: 'saved' }));
  act(() => second.result.current.cancelQueuedMessage({ id: second.result.current.queuedMessages.find(input => input.text === 'second pane input')!.id }));
  expect(savedTexts()).toEqual(['first pane input']);
});

it('keeps the stored snapshot through read failures and hydrates once reads work again', async () => {
  const memory = memoryStorage([{ id: 'saved', text: 'stored input' }]);
  let readable = false;
  const storage = {
    read: () => {
      if (!readable) throw new Error('Read temporarily unavailable');
      return memory.read();
    },
    write: memory.write,
  };
  const pane = open(storage);
  await pane.send('start');
  await pane.send('local input');
  expect(pane.result.current.queuedMessages.map(input => input.text)).toEqual(['local input']);
  expect(memory.write).not.toHaveBeenCalled();
  expect(memory.read()).toBe(JSON.stringify([{ id: 'saved', text: 'stored input' }]));

  readable = true;
  pane.rerender('queue-a');
  expect(pane.result.current.queuedMessages.map(input => input.text)).toEqual(['stored input', 'local input']);
  expect(JSON.parse(memory.read()!).map((input: { text: string }) => input.text)).toEqual(['stored input', 'local input']);
});

it('keeps the transcript and saved queue intact when a restored id collides and the start is refused', async () => {
  const ledger: ChatMessage[] = [
    { id: 'shared', role: 'user', content: 'prior request' },
    { id: 'reply', role: 'assistant', content: 'prior reply', runStatus: 'succeeded' },
  ];
  const storage = memoryStorage([{ id: 'shared', text: 'saved input' }]);
  const pane = open(storage, { initialMessages: ledger });
  const [restored] = pane.result.current.queuedMessages;
  expect(restored?.id).not.toBe('shared');

  const start = pane.transport.startRun;
  pane.transport.startRun = vi.fn<typeof start>().mockRejectedValueOnce(new Error('Start unavailable')).mockImplementation(start);
  await act(() => pane.result.current.sendQueuedMessageNow({ id: restored!.id }));
  expect(pane.result.current.conversation.messages).toEqual(ledger);
  expect(pane.result.current.queuedMessages.map(input => input.id)).toEqual([restored!.id]);
  expect(storage.read()).toBe(JSON.stringify([{ id: 'shared', text: 'saved input' }]));

  await act(() => pane.result.current.sendQueuedMessageNow({ id: restored!.id }));
  expect(pane.transport.calls[0]?.input.history.map(input => input.id)).toEqual(['shared', 'reply', restored!.id]);
  expect(storage.read()).toBeNull();
});

it('drops restored inputs already in the transcript and keeps a collision with different text', () => {
  const storage = memoryStorage([{ id: 'sent', text: 'already delivered' }, { id: 'collision', text: 'unsent text' }]);
  const pane = open(storage, { initialMessages: [
    { id: 'sent', role: 'user', content: 'already delivered' },
    { id: 'collision', role: 'user', content: 'different text' },
  ] });
  expect(pane.result.current.queuedMessages.map(({ id, text }) => [id, text])).toEqual([
    [expect.not.stringMatching(/^collision$/), 'unsent text'],
  ]);
  expect(JSON.parse(storage.read()!)).toEqual([{ id: 'collision', text: 'unsent text' }]);
  expect(pane.transport.calls).toHaveLength(0);
});

it('retires restored inputs that a joined send delivered under its own bubble id', () => {
  const entries = [{ id: 'one', text: 'first' }, { id: 'two', text: 'second' }];
  const storage = memoryStorage(entries);
  const pane = open(storage);
  const events = entries.map(input => acceptedInputUserEvent({ input }, { receipt: 'accepted' }));
  const bubble = { id: 'joined', role: 'user' as const, content: 'first\n\nsecond', events };
  act(() => pane.result.current.conversation.setMessages([{ ...bubble, inputPending: true }]));
  expect(pane.result.current.queuedMessages).toHaveLength(2);
  act(() => pane.result.current.conversation.setMessages([bubble]));
  expect(pane.result.current.queuedMessages).toEqual([]);
  expect(storage.read()).toBeNull();
});

it('retires a restored input when the transcript arrives after the queue', () => {
  const storage = memoryStorage([{ id: 'sent', text: 'already delivered' }]);
  const pane = open(storage);
  expect(pane.result.current.queuedMessages).toHaveLength(1);
  const message = { id: 'sent', role: 'user' as const, content: 'already delivered' };
  act(() => pane.result.current.conversation.setMessages([{ ...message, inputPending: true }]));
  expect(pane.result.current.queuedMessages).toHaveLength(1);
  expect(storage.read()).not.toBeNull();
  act(() => pane.result.current.conversation.setMessages([message]));
  expect(pane.result.current.queuedMessages).toEqual([]);
  expect(storage.read()).toBeNull();
});

it('keeps queued messages live when a browser storage adapter is recreated on render', async () => {
  const transport = createFakeChatTransport();
  const agents = [{ id: 'agent', name: 'Agent', available: true }];
  const prefix = 'queue-inline:';
  const pane = renderHook(() => useChatPane({
    conversationId: 'queue-a', transport, agents, queueStorage: createBrowserChatQueueStorage({ prefix }),
  }));
  for (const text of ['start', 'next']) {
    act(() => pane.result.current.composer.setDraft(text));
    await act(() => pane.result.current.send());
  }
  expect(pane.result.current.queuedMessages).toMatchObject([{ text: 'next' }]);
  expect(pane.result.current.queuedMessages[0]?.restored).toBeUndefined();
  await act(async () => transport.finish());
  expect(transport.calls.map(call => call.input.history.at(-1)?.content)).toEqual(['start', 'next']);
  expect(createBrowserChatQueueStorage({ prefix }).read({ conversationId: 'queue-a' })).toBeNull();
});

it.each(['cancel', 'send'])('keeps another tab’s revision after %s of the older queued message', async action => {
  const storage = createBrowserChatQueueStorage({ prefix: 'revision-' + action });
  const save = (text: string) => storage.write({ conversationId: 'queue-a', value: JSON.stringify([{ id: 'shared', text }]) });
  save('original');
  const pane = open(storage);
  expect(pane.result.current.queuedMessages).toMatchObject([{ text: 'original' }]);
  save('revised');
  if (action === 'send') {
    await act(() => pane.result.current.sendQueuedMessageNow({ id: 'shared' }));
    expect(pane.transport.calls[0]?.input.history.at(-1)?.content).toBe('original');
  } else {
    act(() => pane.result.current.cancelQueuedMessage({ id: 'shared' }));
  }
  pane.unmount();
  expect(open(storage).result.current.queuedMessages).toMatchObject([{ text: 'revised', restored: true }]);
});
