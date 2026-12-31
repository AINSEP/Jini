import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';
import { useQueuedMessages, type UseQueuedMessagesOptions } from '../../hooks/useQueuedMessages.hooks.js';

const agents = [{ id: 'codex', name: 'Codex', available: true }];
const rows: UseQueuedMessagesOptions['inputs'] = ['first', 'second'].map(id => ({ id, text: id, attachments: [] }) as never);
const batch = new Set(rows.map(row => row.id));

function queueHook() {
  const base = {
    conversationId: 'chat-a', storageOwner: undefined, ready: () => true,
    stopCurrentReply: async () => {}, sendInput: async () => {}, removeInput: () => {},
  };
  return renderHook(({ conversationId, inputs }) => useQueuedMessages({ ...base, conversationId, inputs }),
    { initialProps: { conversationId: 'chat-a', inputs: [...rows] } });
}

describe('a flush callback offered by an earlier render', () => {
  it('still reserves after an unrelated rerender of the same conversation', () => {
    const view = queueHook();
    const offered = view.result.current.beginFlush;
    view.rerender({ conversationId: 'chat-a', inputs: [...rows] });
    expect(offered({ ids: batch })).toBeTypeOf('function');
    expect(offered({ recover: true, ids: batch })).toBeNull();
  });

  it('is refused once the conversation changes', () => {
    const view = queueHook();
    const offered = view.result.current.beginFlush;
    view.rerender({ conversationId: 'chat-b', inputs: [...rows] });
    expect(offered({ ids: batch })).toBeNull();
  });

  it.each([
    ['removed or already sent', rows.slice(1)],
    ['delivered live', [{ ...rows[0]!, liveMessageId: 'live-1' }, rows[1]!]],
  ])('is refused when a row it offered was %s', (_case, inputs) => {
    const view = queueHook();
    const offered = view.result.current.beginFlush;
    view.rerender({ conversationId: 'chat-a', inputs });
    expect(offered({ ids: batch })).toBeNull();
  });
});

async function interruptedPane() {
  const transport = createFakeChatTransport();
  const view = renderHook(({ conversationId }) => useChatPane({ transport, agents, conversationId }),
    { initialProps: { conversationId: 'chat-a' } });
  for (const draft of ['original', 'first queued', 'second queued']) {
    act(() => view.result.current.composer.setDraft(draft));
    await act(() => view.result.current.send());
  }
  act(() => transport.fail(new Error('Interrupted')));
  await waitFor(() => expect(view.result.current.continueQueue).toBeTypeOf('function'));
  return { transport, ...view };
}

describe('a Continue queue button clicked after later renders', () => {
  beforeEach(() => __resetComposerDraftCacheForTests());

  it('sends the queue once, even on a double click', async () => {
    const { transport, result, rerender } = await interruptedPane();
    const offered = result.current.continueQueue!;
    rerender({ conversationId: 'chat-a' });
    act(() => result.current.composer.setDraft('typing'));
    await act(async () => { offered(); offered(); });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('first queued\n\nsecond queued');
    await act(async () => { offered(); });
    expect(transport.calls).toHaveLength(2);
  });

  it('does nothing after the conversation changes', async () => {
    const { transport, result, rerender } = await interruptedPane();
    const offered = result.current.continueQueue!;
    rerender({ conversationId: 'chat-b' });
    await act(async () => { offered(); });
    expect(transport.calls).toHaveLength(1);
  });

  it('never sends a message removed after it was offered', async () => {
    const { transport, result } = await interruptedPane();
    const offered = result.current.continueQueue!;
    act(() => result.current.cancelQueuedMessage({ id: result.current.queuedMessages[0]!.id }));
    await act(async () => { offered(); });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('second queued');
  });

  it('keeps an offered Retry turn working, and stops it once the reply is no longer last', async () => {
    const { transport, result, rerender } = await interruptedPane();
    const offered = result.current.retryTurn!;
    rerender({ conversationId: 'chat-a' });
    await act(async () => { offered(); });
    expect(transport.calls).toHaveLength(2);
    expect(transport.calls[1]!.input.history.at(-1)?.content).toBe('original');
    await act(async () => { offered(); });
    expect(transport.calls).toHaveLength(2);
  });
});

it('keeps a replacement draft when the earlier send finishes', async () => {
  let accept!: () => void;
  const pending = new Promise<void>(resolve => { accept = resolve; });
  const sendInput = vi.fn(() => pending);
  const removeInput = vi.fn();
  const view = renderHook((inputs) => useQueuedMessages({
    conversationId: 'chat-a', inputs, ready: () => true,
    stopCurrentReply: async () => {}, sendInput, removeInput,
  }), { initialProps: [...rows] });
  let sent!: Promise<void>;
  await act(async () => { sent = view.result.current.sendNow({ id: 'first' }); });
  expect(sendInput).toHaveBeenCalledOnce();
  view.rerender([{ ...rows[0]!, text: 'revised' }, rows[1]!]);
  await act(async () => { accept(); await sent; });
  expect(removeInput).not.toHaveBeenCalled();
  expect(view.result.current.isReserved()).toBe(false);
});
