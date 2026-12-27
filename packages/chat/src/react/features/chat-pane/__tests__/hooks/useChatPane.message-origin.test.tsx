import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

const agents = [{ id: 'codex', name: 'Codex', available: true }];

beforeEach(() => __resetComposerDraftCacheForTests());

function renderOriginPane() {
  const transport = createFakeChatTransport();
  const origins: (string | undefined)[] = [];
  const view = renderHook(() => useChatPane({ transport, agents, runContext: ({ origin }) => { origins.push(origin); return {}; } }));
  return { transport, origins, ...view };
}

it("marks sendPrompt as 'programmatic', even over a typed draft", async () => {
  const { origins, result } = renderOriginPane();
  act(() => result.current.composer.typeDraft!('typed but not sent'));
  await act(() => result.current.sendPrompt('from a button'));
  expect(origins).toEqual(['programmatic']);
});

it('keeps a typed queued message typed through Send now', async () => {
  const { transport, origins, result } = renderOriginPane();
  act(() => result.current.composer.typeDraft!('first'));
  await act(() => result.current.send());
  act(() => result.current.composer.typeDraft!('queued'));
  await act(() => result.current.send());
  transport.fetchRunStatus = async () => 'canceled';
  await act(() => result.current.sendQueuedMessageNow({ id: result.current.queuedMessages[0]!.id }));
  expect(origins).toEqual(['composer', 'composer']);
});

it("keeps a refused typed send 'composer' when it is retried", async () => {
  const { transport, origins, result } = renderOriginPane();
  const start = transport.startRun;
  transport.startRun = vi.fn<typeof start>().mockRejectedValueOnce(new Error('Start refused')).mockImplementation(start);
  act(() => result.current.composer.typeDraft!('typed'));
  await act(() => result.current.send());
  expect(result.current.composer.draft).toBe('typed');
  act(() => result.current.composer.typeDraft!('something new'));
  await act(() => result.current.retrySend());
  expect(origins).toEqual(['composer', 'composer']);
});

it("puts a refused typed message back as 'composer'", async () => {
  const { transport, result } = renderOriginPane();
  transport.startRun = vi.fn<typeof transport.startRun>().mockRejectedValue(new Error('Start refused'));
  act(() => result.current.composer.typeDraft!('typed'));
  await act(() => result.current.send());
  expect(result.current.composer.draft).toBe('typed');
  expect(result.current.composer.readDraftOrigin!()).toBe('composer');
});

it.each([
  { write: 'typeDraft', origin: 'composer' },
  { write: 'setDraft', origin: 'programmatic' },
] as const)("puts a refused queued message back with its own origin ($origin)", async ({ write, origin }) => {
  const { transport, result } = renderOriginPane();
  const start = transport.startRun;
  transport.startRun = vi.fn<typeof start>().mockImplementationOnce(start).mockRejectedValue(new Error('Start refused'));
  act(() => result.current.composer.typeDraft!('first'));
  await act(() => result.current.send());
  act(() => result.current.composer[write]!('queued'));
  await act(() => result.current.send());
  await act(async () => transport.finish());
  expect(result.current.composer.draft).toBe('queued');
  expect(result.current.composer.readDraftOrigin!()).toBe(origin);
});

it('sends a pasted command as composer input that claims nothing, alone or first in a joined send', async () => {
  const transport = createFakeChatTransport();
  const contexts: unknown[] = [];
  const { result } = renderHook(() => useChatPane({
    transport, agents, conversationId: 'pasted', runContext: input => { contexts.push(input); return {}; },
  }));
  act(() => result.current.composer.typeDraft!('/review this', { source: 'external' }));
  await act(() => result.current.send());
  expect(contexts.at(-1)).toMatchObject({ origin: 'composer', leadingCommandTyped: false, allTextOwn: false });
  act(() => result.current.composer.typeDraft!('/review that', { source: 'external' }));
  await act(() => result.current.send());
  act(() => result.current.composer.typeDraft!('typed after'));
  await act(() => result.current.send());
  await act(async () => transport.finish());
  expect(contexts.at(-1)).toMatchObject({
    prompt: '/review that\n\ntyped after', origin: 'composer', leadingCommandTyped: false, allTextOwn: false,
  });
});

it('keeps a typed command distinct from pasted text through queue storage and a joined send', async () => {
  const transport = createFakeChatTransport();
  const contexts: unknown[] = [];
  const slot = new Map<string, string>();
  const queueStorage = {
    read: ({ conversationId }: { conversationId: string }) => slot.get(conversationId) ?? null,
    write: ({ conversationId, value }: { conversationId: string; value: string | null }) => {
      if (value === null) slot.delete(conversationId);
      else slot.set(conversationId, value);
    },
  };
  const open = () => renderHook(() => useChatPane({
    transport, agents, conversationId: 'provenance', queueStorage,
    runContext: input => { contexts.push(input); return {}; },
  }));
  const first = open();
  act(() => first.result.current.composer.typeDraft!('start'));
  await act(() => first.result.current.send());
  act(() => {
    first.result.current.composer.typeDraft!('/review ');
    first.result.current.composer.typeDraft!('/review reference', { source: 'external', caret: 17, editStart: 8 });
  });
  await act(() => first.result.current.send());
  act(() => first.result.current.composer.typeDraft!('follow up'));
  await act(() => first.result.current.send());
  const saved = slot.get('provenance')!;
  expect(JSON.parse(saved)[0]).toMatchObject({ leadingCommandTyped: true });
  await act(async () => transport.finish());
  expect(contexts.at(-1)).toMatchObject({ prompt: '/review reference\n\nfollow up', leadingCommandTyped: true, allTextOwn: false });
  first.unmount();

  slot.set('provenance', saved);
  const next = open();
  const queued = next.result.current.queuedMessages[0]!;
  await act(() => next.result.current.sendQueuedMessageNow({ id: queued.id }));
  // Recovery from storage restores the words, never the claims.
  expect(contexts.at(-1)).toMatchObject({ prompt: '/review reference', leadingCommandTyped: false, allTextOwn: false });
});

it('restores trusted drafts per conversation and delivers their original authorship to run context', async () => {
  const transport = createFakeChatTransport();
  const contexts: unknown[] = [];
  const saved = new Map<string, import('../../../../hooks/composer-draft-storage.js').ComposerDraftSnapshot>();
  const options = {
    transport,
    agents,
    draftStorage: {
      read: ({ conversationId }: { conversationId: string }) => saved.get(conversationId) ?? null,
      write: ({ conversationId, value }: Parameters<import('../../../../hooks/composer-draft-storage.js').TrustedComposerDraftStorage['write']>[0]) => {
        if (value === null) saved.delete(conversationId);
        else saved.set(conversationId, structuredClone(value));
      },
    },
    runContext: (input: unknown) => { contexts.push(input); return {}; },
  };
  const open = (conversationId: string) => renderHook(({ id }) => useChatPane({ ...options, conversationId: id }), {
    initialProps: { id: conversationId },
  });

  const first = open('first');
  act(() => {
    first.result.current.composer.typeDraft!('/review ');
    first.result.current.composer.typeDraft!('/review reference', { source: 'external', caret: 17, editStart: 8 });
  });
  first.rerender({ id: 'second' });
  act(() => first.result.current.composer.typeDraft!('/review again'));
  first.unmount();
  __resetComposerDraftCacheForTests({ keepStorage: true });

  const second = open('second');
  expect(second.result.current.composer.draft).toBe('/review again');
  second.rerender({ id: 'first' });
  await act(() => second.result.current.send());
  expect(contexts.at(-1)).toMatchObject({ prompt: '/review reference', leadingCommandTyped: true, allTextOwn: false });
  expect(saved.has('first')).toBe(false);
  second.unmount();

  const third = open('second');
  await act(() => third.result.current.send());
  expect(contexts.at(-1)).toMatchObject({ prompt: '/review again', leadingCommandTyped: true, allTextOwn: true });
});

it('preserves the text of an invalid trusted mask without granting either provenance claim', () => {
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useChatPane({
    transport, agents, conversationId: 'bad-mask',
    draftStorage: { read: () => ({ draft: '/go', origin: 'composer', typed: 'bad' }), write: () => {} },
  }));
  expect(result.current.composer.draft).toBe('/go');
  expect(result.current.composer.readDraftProvenance!()).toEqual({ leadingCommandTyped: false, allTextOwn: false });
});

it('clears trusted claims when a scripted submit leaves a draft behind', () => {
  const transport = createFakeChatTransport();
  const value = { draft: '/go', origin: 'composer', typed: '111' } as const;
  const write = vi.fn();
  const { result } = renderHook(() => useChatPane({
    transport, agents, conversationId: 'scripted',
    draftStorage: { read: () => value, write },
  }));
  act(() => {
    result.current.composer.markDraftProgrammatic!();
    result.current.composer.flushDraft!();
  });
  expect(result.current.composer.readDraftOrigin!()).toBe('programmatic');
  expect(result.current.composer.readDraftProvenance!()).toEqual({ leadingCommandTyped: false, allTextOwn: false });
  expect(write).toHaveBeenCalledWith({
    conversationId: 'scripted', value: { draft: '/go', origin: 'programmatic', typed: '' },
  });
});
