import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/messages.js';
import type { ComposerHistoryStoragePort } from '../../../core/composer-history.js';
import { useComposer } from '../useComposer.js';

function user(id: string, content: string): ChatMessage { return { id, role: 'user', content }; }
const up = { key: 'ArrowUp', text: 'working draft', selectionStart: 0, selectionEnd: 0 };

describe('composer history hook', () => {
  it('combines persisted recent prompts with current user text, excluding assistant and attachment-only turns', async () => {
    const write = vi.fn(async () => {});
    const storage: ComposerHistoryStoragePort = { read: async () => ['earlier chat'], write };
    const messages: ChatMessage[] = [user('a', 'sent here'), { id: 'b', role: 'assistant', content: 'answer' }, { ...user('c', ''), attachments: [{ path: '/file', name: 'file', kind: 'file' }] }];
    const { result } = renderHook(() => useComposer({ historyScope: 'alice', historyStorage: storage, historyMessages: messages, initialDraft: 'working draft' }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    act(() => { expect(result.current.history?.navigate(up)).toBe(true); });
    expect(result.current.draft).toBe('sent here');
    act(() => { result.current.history?.navigate({ ...up, text: result.current.draft }); });
    expect(result.current.draft).toBe('earlier chat');
    act(() => { result.current.history?.navigate({ ...up, key: 'Escape', text: result.current.draft }); });
    expect(result.current.draft).toBe('working draft');
  });

  it('preserves sends arriving during async hydration and serializes storage writes', async () => {
    let finishRead!: (entries: string[]) => void;
    const read = new Promise<string[]>((resolve) => { finishRead = resolve; });
    const mutableWrites: string[][] = [];
    const storage: ComposerHistoryStoragePort = {
      read: () => read,
      write: async ({ entries }) => { mutableWrites.push([...entries]); },
    };
    const { result, rerender } = renderHook(({ messages }: { messages: ChatMessage[] }) => useComposer({ historyScope: 'alice', historyStorage: storage, historyMessages: messages }), { initialProps: { messages: [] as ChatMessage[] } });
    rerender({ messages: [user('new', 'new send')] });
    await act(async () => { finishRead(['older']); await read; });
    await waitFor(() => expect(mutableWrites.at(-1)).toEqual(['older', 'new send']));
    act(() => { result.current.history?.navigate({ ...up, text: '' }); });
    expect(result.current.draft).toBe('new send');
    act(() => { result.current.history?.navigate({ ...up, text: result.current.draft }); });
    expect(result.current.draft).toBe('older');
  });

  it('queues a later write behind a slow earlier write so older prompts cannot overwrite it', async () => {
    let finishFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => { finishFirst = resolve; });
    const snapshots: string[][] = [];
    const storage: ComposerHistoryStoragePort = {
      read: async () => ['older'],
      write: async ({ entries }) => {
        snapshots.push([...entries]);
        if (snapshots.length === 1) await firstWrite;
      },
    };
    const { rerender } = renderHook(({ messages }: { messages: ChatMessage[] }) => useComposer({ historyStorage: storage, historyMessages: messages }), { initialProps: { messages: [] as ChatMessage[] } });
    await waitFor(() => expect(snapshots).toEqual([['older']]));
    rerender({ messages: [user('new', 'new send')] });
    await act(async () => { await Promise.resolve(); });
    expect(snapshots).toEqual([['older']]);
    await act(async () => { finishFirst(); await firstWrite; });
    await waitFor(() => expect(snapshots).toEqual([['older'], ['older', 'new send']]));
  });

  it('does not persist a recalled view over the original cached draft', async () => {
    const storage: ComposerHistoryStoragePort = { read: async () => [], write: async () => {} };
    const options = { conversationId: 'history-draft-contract', historyStorage: storage, historyMessages: [user('a', 'sent')], initialDraft: '  working draft  ' };
    const first = renderHook(() => useComposer(options));
    act(() => { first.result.current.setDraft('  working draft  '); });
    act(() => { first.result.current.history?.navigate(up); });
    expect(first.result.current.draft).toBe('sent');
    first.unmount();
    const second = renderHook(() => useComposer({ conversationId: options.conversationId, historyStorage: storage }));
    expect(second.result.current.draft).toBe('  working draft  ');
    act(() => { second.result.current.reset(); });
  });

  it('persists the first send when a new conversation adopts its server id', async () => {
    const write = vi.fn(async () => {});
    const storage: ComposerHistoryStoragePort = { read: async () => [], write };
    const { rerender } = renderHook(({ messages, conversationId }: { messages: ChatMessage[]; conversationId: string | null }) => useComposer({ historyStorage: storage, historyMessages: messages, conversationId }), { initialProps: { messages: [] as ChatMessage[], conversationId: null as string | null } });
    await waitFor(() => expect(write).toHaveBeenCalled());
    rerender({ messages: [user('first', 'first send')], conversationId: 'adopted' });
    await waitFor(() => expect(write).toHaveBeenLastCalledWith({ scope: 'default', entries: ['first send'] }, {}));
  });

  it('continues editing and recalling current turns when an injected port fails', async () => {
    const read = vi.fn(async () => { throw new Error('offline'); });
    const write = vi.fn(async () => { throw new Error('offline'); });
    const storage: ComposerHistoryStoragePort = { read, write };
    const { result } = renderHook(() => useComposer({ historyStorage: storage, historyMessages: [user('a', 'sent')] }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    act(() => { result.current.history?.navigate(up); });
    expect(result.current.draft).toBe('sent');
    act(() => { result.current.setDraft('edited'); });
    act(() => { result.current.history?.navigate({ ...up, key: 'Escape', text: 'edited' }); });
    expect(result.current.draft).toBe('edited');
  });
});


describe('accepted input history projection', () => {
  it('honors a caller cap while keeping consecutive duplicate collapse', async () => {
    const write = vi.fn(async () => {});
    const messages = [user('a', 'one'), user('b', 'two'), user('c', 'two'), user('d', 'three')];
    const storage = { read: async () => [], write };
    const { result } = renderHook(() => useComposer({ historyMessages: messages, historyCap: 2, historyStorage: storage }));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith({ scope: 'default', entries: ['two', 'three'] }, { cap: 2 }));
    act(() => { result.current.history?.navigate(up); });
    expect(result.current.draft).toBe('three');
    act(() => { result.current.history?.navigate(up); });
    expect(result.current.draft).toBe('two');
    act(() => { result.current.history?.navigate(up); });
    expect(result.current.draft).toBe('two');
  });
});


it('retains transcript recall when a queued acceptance arrives before history hydration', async () => {
  let finish!: (entries: readonly string[]) => void;
  const read = new Promise<readonly string[]>(resolve => { finish = resolve; });
  const write = vi.fn(async () => {});
  const storage = { read: () => read, write };
  const messages = [user('existing', 'current conversation')];
  const { result } = renderHook(() => useComposer({ historyStorage: storage, historyMessages: messages }));
  act(() => result.current.history?.record({ inputs: [{ id: 'queued', text: 'accepted queue' }] }));
  await act(async () => { finish(['earlier conversation']); await read; });
  await waitFor(() => expect(write).toHaveBeenLastCalledWith({ scope: 'default', entries: ['earlier conversation', 'current conversation', 'accepted queue'] }, {}));
  act(() => { result.current.history?.navigate(up); });
  expect(result.current.draft).toBe('accepted queue');
  act(() => { result.current.history?.navigate(up); });
  expect(result.current.draft).toBe('current conversation');
});

it('reports a failing history store once per failure streak, without any prompt text', async () => {
  const report = { error: vi.fn() };
  let failWrites = true;
  const write = vi.fn(async () => { if (failWrites) throw new Error('could not store: secret prompt'); });
  const storage: ComposerHistoryStoragePort = { read: async () => { throw new Error('denied'); }, write };
  const { rerender } = renderHook(({ messages }: { messages: ChatMessage[] }) => useComposer({ historyStorage: storage, historyMessages: messages, report }), { initialProps: { messages: [] as ChatMessage[] } });
  const send = async (messages: ChatMessage[]) => {
    const before = write.mock.calls.length;
    rerender({ messages });
    await waitFor(() => expect(write.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { await Promise.resolve(); });
  };
  const first = user('a', 'secret prompt');
  await send([first]);
  await send([first, user('b', 'two')]);
  expect(report.error.mock.calls).toEqual([
    [{ message: '[@jini-ai/chat] composer history read failed:' }, { meta: { errorName: 'Error' } }],
    [{ message: '[@jini-ai/chat] composer history write failed:' }, { meta: { errorName: 'Error' } }],
  ]);
  failWrites = false;
  await send([first, user('c', 'three')]);
  failWrites = true;
  await send([first, user('d', 'four')]);
  expect(report.error).toHaveBeenCalledTimes(3);
});
