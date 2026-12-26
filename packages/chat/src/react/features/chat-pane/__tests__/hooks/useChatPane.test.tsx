import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import {
  __resetAttachmentPreviewCacheForTests,
  getAttachmentPreviewSource,
} from '../../../../hooks/attachment-preview-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import type { ChatPaneAgent } from '../../types.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

const agents: ChatPaneAgent[] = [
  { id: 'codex', name: 'Codex CLI', available: true },
  { id: 'antigravity', name: 'Antigravity', available: true },
];

describe('useChatPane', () => {
  beforeEach(() => {
    __resetComposerDraftCacheForTests();
    __resetAttachmentPreviewCacheForTests();
  });

  it('dispatches the discovered concrete Claude default through the host run-context boundary', async () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const claude: ChatPaneAgent = { id: 'claude', name: 'Claude Code', available: true, models: [
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { id: 'claude-opus-5-5[1m]', label: 'Default (recommended)' },
    ], defaultModelResolution: { status: 'resolved', id: 'claude-opus-5-5[1m]', source: 'rpc', resolvedAt: '2026-10-08T00:00:00.000Z', launchFingerprint: 'fixture' } };
    const { result, rerender } = renderHook(() => useChatPane({
      transport, agents: [claude], selection: { agentId: 'claude' }, initialDraft: 'Hello',
      onSelectionChange,
      runContext: ({ selection }) => ({ model: selection.model }),
    }));
    expect(result.current.selection).toEqual({ agentId: 'claude', model: 'claude-opus-5-5[1m]' });
    const normalizedSelection = result.current.selection;
    // The controlled request still omits its model after normalization; ordinary renders must
    // neither normalize it again nor write a fresh object into composer state indefinitely.
    act(() => result.current.composer.setDraft('Hello again'));
    rerender();
    expect(result.current.selection).toBe(normalizedSelection);
    expect(result.current.composer.agent).toEqual(normalizedSelection);
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith(normalizedSelection);
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.input.agentId).toBe('claude');
    expect(transport.calls[0]?.input.context).toEqual({ model: 'claude-opus-5-5[1m]' });
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
  });

  it('emits a normalized selection once when the resolver permanently drops the requested reasoning', () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const agent = (): ChatPaneAgent => ({ id: 'codex', name: 'Codex', available: true, models: [{ id: 'm1', label: 'M1' }, { id: 'm2', label: 'M2' }] });
    const { result, rerender } = renderHook(({ model }) => useChatPane({
      transport, agents: [agent()], selection: { agentId: 'codex', model, reasoning: 'default' },
      // A fresh callback every render, as an inline host handler is: it re-runs the sync effect each time.
      onSelectionChange: (next) => onSelectionChange(next),
    }), { initialProps: { model: 'm1' } });
    expect(result.current.selection.reasoning).toBeUndefined();
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ agentId: 'codex', model: 'm1' });
    rerender({ model: 'm1' });
    rerender({ model: 'm1' });
    act(() => result.current.composer.setDraft('typing'));
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    // A real change in the resolved value still emits.
    rerender({ model: 'm2' });
    expect(onSelectionChange).toHaveBeenCalledTimes(2);
    expect(onSelectionChange).toHaveBeenLastCalledWith({ agentId: 'codex', model: 'm2' });
    rerender({ model: 'm2' });
    expect(onSelectionChange).toHaveBeenCalledTimes(2);
  });

  it('keeps the latest pick through stale normalization and an earlier acknowledgment', () => {
    const transport = createFakeChatTransport();
    const onChange = vi.fn();
    const agents = [{ id: 'agent', name: 'Agent', models: ['a', 'b', 'c'].map(id => ({ id, label: id })) }];
    const { result, rerender } = renderHook(({ model }) => useChatPane({
      transport, agents, selection: { agentId: 'agent', model }, onSelectionChange: next => onChange(next.model),
    }), { initialProps: { model: 'missing' } });
    const pick = (model: string) => act(() => result.current.setSelection({ agentId: 'agent', model }));
    pick('b');
    rerender({ model: 'missing' });
    pick('c');
    rerender({ model: 'b' });
    pick('c');
    expect(onChange.mock.calls.slice(-2)).toEqual([['b'], ['c']]);
    expect(onChange.mock.calls.filter(([model]) => model === 'c')).toHaveLength(1);
  });

  it('emits one change for a repeated model pick before and after the host stores it', () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const inventory = [{ id: 'agent', name: 'Agent', models: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }];
    const { result, rerender } = renderHook(({ model }) => useChatPane({
      transport, agents: inventory, selection: { agentId: 'agent', model }, onSelectionChange,
    }), { initialProps: { model: 'a' } });
    const pick = (model: string) => act(() => result.current.setSelection({ agentId: 'agent', model }));
    pick('a');
    expect(onSelectionChange).not.toHaveBeenCalled();
    pick('b');
    pick('b');
    rerender({ model: 'b' });
    pick('b');
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ agentId: 'agent', model: 'b' });
    pick('a');
    expect(onSelectionChange).toHaveBeenCalledTimes(2);
  });

  it('allows a pending model choice to be made in a different conversation', () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const inventory = [{ id: 'agent', name: 'Agent', models: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }];
    const selection = { agentId: 'agent', model: 'a' };
    const chosen = { ...selection, model: 'b' };
    const { result, rerender } = renderHook(({ conversationId }) => useChatPane({
      transport, agents: inventory, selection, conversationId, onSelectionChange,
    }), { initialProps: { conversationId: 'first' } });

    act(() => result.current.setSelection(chosen));
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(chosen);
    rerender({ conversationId: 'second' });
    act(() => result.current.setSelection(chosen));
    act(() => result.current.setSelection(chosen));
    expect(onSelectionChange.mock.calls).toEqual([[chosen], [chosen]]);
  });

  it('waits for a settled catalog before replacing a model missing from provisional rows', () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const previous = { id: 'previous', label: 'Previous' };
    const chosen = { id: 'chosen', label: 'Chosen' };
    const selection = { agentId: 'codex', model: chosen.id };
    const { result, rerender } = renderHook(({ discoveryPending, models }) => useChatPane({
      transport, initialSelection: selection, onSelectionChange,
      agents: [{ id: 'codex', name: 'Codex', discoveryPending, models }],
    }), { initialProps: { discoveryPending: true, models: [previous] } });
    expect(result.current.sendBlocker).toBe('model-resolving');
    expect(onSelectionChange).not.toHaveBeenCalled();
    rerender({ discoveryPending: false, models: [previous, chosen] });
    expect(result.current.selection).toEqual(selection);
    expect(result.current.composer.agent).toEqual(selection);
    expect(onSelectionChange).not.toHaveBeenCalled();
    rerender({ discoveryPending: false, models: [previous] });
    expect(result.current.selection).toEqual({ agentId: 'codex', model: previous.id });
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(result.current.selection);
  });

  it('requires a concrete choice when discovery supplies only unresolved aliases', async () => {
    const transport = createFakeChatTransport();
    const claude: ChatPaneAgent = { id: 'claude', name: 'Claude Code', available: true,
      models: [{ id: 'sonnet', label: 'Sonnet', identityKind: 'alias' }],
      defaultModelResolution: { status: 'unresolved', reason: 'Native metadata did not resolve a default.' },
      modelCatalog: { source: 'offline-fallback', freshness: 'offline-fallback', fetchedAt: '2026-10-08T00:00:00.000Z', expiresAt: '2026-10-08T00:15:00.000Z', coverage: 'configured', launchFingerprint: 'fixture' },
    };
    const { result } = renderHook(() => useChatPane({ transport, agents: [claude], initialDraft: 'Hello' }));
    expect(result.current.selection).toEqual({ agentId: 'claude' });
    expect(result.current.sendBlocker).toBe('model-unresolved');
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(0);
  });

  it('threads conversationId into the composer so a draft round-trips a conversation switch', () => {
    // Reproduces the owner-reported bug: `useChatPane` used to call `useComposer` with only
    // `initialDraft`/`initialAgent` (never `conversationId`), so nothing survived a host remounting
    // `ChatPane` on switch (a conversation-keyed `key`).
    const transport = createFakeChatTransport();
    const first = renderHook(() => useChatPane({ transport, agents, conversationId: 'chat-1' }));
    act(() => first.result.current.composer.setDraft('remember to follow up with the vendor'));
    first.unmount();

    const other = renderHook(() => useChatPane({ transport, agents, conversationId: 'chat-2' }));
    expect(other.result.current.composer.draft).toBe('');
    other.unmount();

    const back = renderHook(() => useChatPane({ transport, agents, conversationId: 'chat-1' }));
    expect(back.result.current.composer.draft).toBe('remember to follow up with the vendor');
  });

  it('owns uncontrolled selection changes and ignores invalid sends', async () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      onSelectionChange,
    }));

    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(0);

    act(() => result.current.setSelection({ agentId: 'antigravity' }));
    expect(result.current.selection).toEqual({ agentId: 'antigravity' });
    expect(result.current.composer.agent).toEqual({ agentId: 'antigravity' });
    expect(onSelectionChange).toHaveBeenCalledWith({ agentId: 'antigravity' });
  });

  it('sends staged attachments with controlled selection and resets empty state', async () => {
    const transport = createFakeChatTransport();
    const onActivityChange = vi.fn();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      conversationId: null,
      initialDraft: 'Attached context',
      onActivityChange,
    }));

    act(() => result.current.composer.addAttachment({
      path: '/tmp/example.txt',
      name: 'example.txt',
      kind: 'file',
    }));
    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input).toMatchObject({
      agentId: 'codex',
      conversationId: null,
      attachments: [{
        path: '/tmp/example.txt',
        name: 'example.txt',
        kind: 'file',
      }],
    });
    expect(transport.calls[0]?.input).not.toHaveProperty('context');
    expect(onActivityChange).toHaveBeenCalledWith('queued');

    act(() => result.current.reset());
    expect(result.current.conversation.messages).toEqual([]);
    expect(result.current.composer.draft).toBe('');
  });

  it('reports the live message list via onMessagesChange as the conversation grows', async () => {
    const transport = createFakeChatTransport();
    const onMessagesChange = vi.fn();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'Hello there',
      onMessagesChange,
    }));

    expect(onMessagesChange).toHaveBeenCalledWith([]);

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));

    const lastCallMessages = onMessagesChange.mock.calls.at(-1)?.[0];
    expect(lastCallMessages).toHaveLength(2);
    expect(lastCallMessages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Hello there' }));
    expect(result.current.conversation.messages).toBe(lastCallMessages);
  });

  it('normalizes attachment failures and accepts controlled working-directory state', async () => {
    const transport = createFakeChatTransport();
    const uploadAttachments = vi.fn(async () => {
      throw 'upload bridge failed';
    });
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      workingDirectory: '/work/controlled',
      uploadAttachments,
    }));

    await act(() => result.current.addAttachments([]));
    expect(uploadAttachments).not.toHaveBeenCalled();
    await act(() => result.current.addAttachments([
      new File(['content'], 'notes.txt', { type: 'text/plain' }),
    ]));
    expect(result.current.attachmentError?.message).toBe('upload bridge failed');
    expect(result.current.workingDirectory).toBe('/work/controlled');
  });

  it('clears a failed-upload error once the user removes an attachment (a "total too large" error stays otherwise)', async () => {
    const transport = createFakeChatTransport();
    let fail = false;
    const uploadAttachments = vi.fn(async (files: File[]) => {
      if (fail) throw new Error('Attachments for one message must total 100 MB or less.');
      return files.map((file) => ({ path: `attachment:${file.name}`, name: file.name, kind: 'file' as const }));
    });
    const { result } = renderHook(() => useChatPane({ transport, agents, uploadAttachments }));

    await act(() => result.current.addAttachments([new File(['a'], 'a.txt', { type: 'text/plain' })]));
    fail = true;
    await act(() => result.current.addAttachments([new File(['b'], 'b.txt', { type: 'text/plain' })]));
    expect(result.current.attachmentError).not.toBeNull();

    act(() => result.current.composer.removeAttachment('attachment:a.txt'));
    expect(result.current.attachmentError).toBeNull();
  });

  it('populates the attachment preview cache through the real attach path (drag-drop/file-picker), not just when the cache function is called directly', async () => {
    // Reproduces the owner-reported bug: `AttachmentPreviewModal` always says "a preview is not
    // available" because ChatPane's actual attach path (this hook's own `addAttachments`, which
    // both drag-drop and the file picker call — see `ChatPane.tsx`'s `resolveDropTargetProps`/
    // `resolveComposerAttachmentPicker`) never wrote to `attachment-preview-cache.ts`. Only
    // `useComposer.ts`'s OWN `addAttachments` did that, and nothing in production calls it. A test
    // that called `cacheAttachmentPreviewSource` directly would pass whether or not this hook wires
    // it up at all, so this asserts through `pane.addAttachments` instead — the same function
    // `ChatPane` hands to both real entry points.
    const transport = createFakeChatTransport();
    const uploadAttachments = vi.fn(async (files: File[]) => files.map((file, index) => ({
      path: `attachment:${index}`,
      name: file.name,
      kind: 'file' as const,
    })));
    const { result } = renderHook(() => useChatPane({ transport, agents, uploadAttachments }));

    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await act(() => result.current.addAttachments([file]));

    expect(getAttachmentPreviewSource({ path: 'attachment:0' })).toBe(file);
  });

  it('requires text with an attachment after the directory is ready', async () => {
    let resolveExists!: (exists: boolean) => void;
    const exists = new Promise<boolean>((resolve) => {
      resolveExists = resolve;
    });
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      initialWorkingDirectory: '/work/pending',
      workingDirectoryAccess: {
        pickWorkingDirectory: async () => null,
        recentDirectories: async () => [],
        directoryExists: async () => exists,
      },
    }));
    act(() => result.current.composer.addAttachment({
      path: '/tmp/example.txt',
      name: 'example.txt',
      kind: 'file',
    }));

    expect(result.current.workingDirectoryPending).toBe(true);
    expect(result.current.canSend).toBe(false);
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(0);

    await act(async () => resolveExists(true));
    expect(result.current.canSend).toBe(false);
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(0);

    act(() => result.current.composer.setDraft('Check this file.'));
    expect(result.current.canSend).toBe(true);
    await act(() => result.current.send());
    expect(transport.calls[0]?.input.history.at(-1)?.content)
      .toBe('Check this file.');
    expect(transport.calls[0]?.input.attachments).toEqual([{ path: '/tmp/example.txt', name: 'example.txt', kind: 'file' }]);
  });

  it('tracks overlapping uploads and ignores late results after reset or unmount', async () => {
    const pending: Array<{
      resolve: (attachments: Array<{ path: string; name: string; kind: 'file' }>) => void;
      signal: AbortSignal;
      batchId: string;
    }> = [];
    const uploadAttachments = vi.fn((
      _files: File[],
      options?: { signal: AbortSignal; batchId: string },
    ) => new Promise<Array<{ path: string; name: string; kind: 'file' }>>((resolve) => {
      pending.push({
        resolve,
        signal: options!.signal,
        batchId: options!.batchId,
      });
    }));
    const transport = createFakeChatTransport();
    const { result, unmount } = renderHook(() => useChatPane({
      transport,
      agents,
      uploadAttachments,
    }));

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.addAttachments([new File(['a'], 'a.txt')]);
      second = result.current.addAttachments([new File(['b'], 'b.txt')]);
    });
    expect(result.current.isUploadingAttachments).toBe(true);
    expect(result.current.canSend).toBe(false);
    expect(pending[0]?.batchId).toBe(pending[1]?.batchId);

    await act(async () => {
      pending[0]?.resolve([{ path: '/tmp/a', name: 'a.txt', kind: 'file' }]);
      await first;
    });
    expect(result.current.isUploadingAttachments).toBe(true);
    expect(result.current.composer.attachments).toHaveLength(1);

    act(() => result.current.reset());
    expect(pending[1]?.signal.aborted).toBe(true);
    await act(async () => {
      pending[1]?.resolve([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
      await second;
    });
    expect(result.current.isUploadingAttachments).toBe(false);
    expect(result.current.composer.attachments).toEqual([]);

    let third!: Promise<void>;
    act(() => {
      third = result.current.addAttachments([new File(['c'], 'c.txt')]);
    });
    const thirdSignal = pending[2]!.signal;
    unmount();
    expect(thirdSignal.aborted).toBe(true);
    pending[2]?.resolve([{ path: '/tmp/c', name: 'c.txt', kind: 'file' }]);
    await third;
  });

  it('creates a fallback attachment batch id when randomUUID is unavailable', () => {
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {},
    });
    try {
      const { result } = renderHook(() => useChatPane({
        transport: createFakeChatTransport(),
        agents,
      }));
      expect(result.current.isUploadingAttachments).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: originalCrypto,
      });
    }
  });

  it('rejects an agent-driven send for an empty or whitespace-only prompt', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents }));

    await expect(result.current.sendPrompt('   ')).rejects.toThrow('cannot send: the prompt is empty');
    expect(transport.calls).toHaveLength(0);
  });

  it('queues an Enter sent while streaming, capturing attachments and clearing the composer', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'first turn',
    }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(result.current.conversation.isStreaming).toBe(true);

    act(() => {
      result.current.composer.setDraft('second turn');
      result.current.composer.addAttachment({ path: '/tmp/b.txt', name: 'b.txt', kind: 'file' });
    });
    await act(() => result.current.send());

    expect(result.current.queuedPrompt).toBe('second turn');
    expect(result.current.composer.draft).toBe('');
    // MOVE: The queue owns this file until flush; the next composer message starts without it.
    expect(result.current.composer.attachments).toEqual([]);
    expect(result.current.queuedMessages).toMatchObject([{ text: 'second turn',
      attachments: [{ path: '/tmp/b.txt', name: 'b.txt', kind: 'file' }] }]);
    // Nothing was sent yet — the second turn is only queued while the first is still streaming.
    expect(transport.calls).toHaveLength(1);
  });

  it('flushes the queued prompt exactly once when the run finishes, and never double-sends on extra renders', async () => {
    const transport = createFakeChatTransport();
    const { result, rerender } = renderHook(
      (props: { title?: string }) => useChatPane({ transport, agents, selection: { agentId: 'codex' }, initialDraft: 'first turn', ...props }),
      { initialProps: {} },
    );

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    act(() => result.current.composer.setDraft('second turn'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('second turn');

    await act(async () => {
      transport.finish();
    });

    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('second turn');
    expect(result.current.queuedPrompt).toBeNull();

    // Force a few extra re-renders after the flush — the queue slot was cleared before the send
    // was awaited, so a stray re-render must not resend the same prompt a second time.
    rerender({ title: 'a' });
    rerender({ title: 'b' });
    await waitFor(() => expect(result.current.conversation.isStreaming).toBe(true));
    expect(transport.calls).toHaveLength(2);
  });

  it('does NOT flush a queued prompt merely because streaming ended — an unrelated blocker (uploads-pending) still holds it', async () => {
    // Pins the ordering trap documented on `isChatPaneQueueableBlocker`: `findChatPaneSendBlocker`
    // reports 'streaming' ahead of 'uploads-pending', so a queueing decision made off 'streaming'
    // alone does not prove uploads have cleared. The flush effect must wait for a fully-null
    // blocker, not merely for `isStreaming` to flip false.
    let resolveUpload!: (attachments: Array<{ path: string; name: string; kind: 'file' }>) => void;
    const uploadAttachments = vi.fn(() => new Promise<Array<{ path: string; name: string; kind: 'file' }>>((resolve) => {
      resolveUpload = resolve;
    }));
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'first turn',
      uploadAttachments,
    }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));

    // Start an upload that never resolves on its own, then queue a second turn behind streaming.
    act(() => {
      void result.current.addAttachments([new File(['b'], 'b.txt')]);
    });
    expect(result.current.isUploadingAttachments).toBe(true);
    act(() => result.current.composer.setDraft('second turn'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('second turn');

    // End the run. Streaming clears, but the upload is still in flight, so `sendBlocker` becomes
    // 'uploads-pending', not null — the queued prompt must stay put.
    await act(async () => {
      transport.finish();
    });
    expect(result.current.conversation.isStreaming).toBe(false);
    expect(result.current.queuedPrompt).toBe('second turn');
    expect(transport.calls).toHaveLength(1);

    // Only once the upload itself resolves does the blocker go fully null and the flush fire.
    await act(async () => {
      resolveUpload([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
    });
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('second turn');
    expect(result.current.queuedPrompt).toBeNull();
  });

  // host stuck-chat investigation, 2026-09-27: a queued prompt that flushes in the SAME commit its
  // run finished in replaced the transcript with the pre-terminal render's snapshot, so the finished
  // assistant turn kept `runStatus: 'running'` forever. Hosts persist only terminal turns, so its
  // answer never reached durable storage and the row reloaded as an endless spinner.
  it('keeps the finished turn succeeded, with its answer, when a queued prompt flushes as the run ends', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents, selection: { agentId: 'codex' }, initialDraft: 'first turn' }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    await act(async () => {
      transport.emit({ kind: 'text', text: 'answer one' });
    });
    act(() => result.current.composer.setDraft('second turn'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('second turn');

    await act(async () => {
      transport.finish();
    });
    await waitFor(() => expect(transport.calls).toHaveLength(2));

    const messages = result.current.conversation.messages;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages[1]?.runStatus).toBe('succeeded');
    expect(messages[1]?.content).toBe('answer one');
    expect(messages[1]?.runId).toBe('run-1');
    expect(messages[3]?.runStatus).toBe('running');
  });

  it('waits for completion before the send shortcut flushes a turn without live delivery', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents, selection: { agentId: 'codex' }, initialDraft: 'first turn' }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    await act(async () => {
      transport.emit({ kind: 'text', text: 'partial' });
    });
    act(() => result.current.composer.setDraft('next turn'));
    await act(async () => { result.current.interruptSend(); });
    expect(transport.stoppedRunIds).toEqual([]);
    expect(transport.calls).toHaveLength(1);
    expect(result.current.conversation.isStreaming).toBe(true);
    act(() => transport.finish());
    await waitFor(() => expect(transport.calls).toHaveLength(2));

    const messages = result.current.conversation.messages;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages[1]?.runStatus).toBe('succeeded');
    expect(messages[1]?.content).toBe('partial');
  });

  it('the send shortcut queues the draft behind uploads and the active run without cancelling', async () => {
    let resolveUpload!: (attachments: Array<{ path: string; name: string; kind: 'file' }>) => void;
    const uploadAttachments = vi.fn(() => new Promise<Array<{ path: string; name: string; kind: 'file' }>>((resolve) => {
      resolveUpload = resolve;
    }));
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'first turn',
      uploadAttachments,
    }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));

    // Keep an upload in flight so the interrupt's own queued turn cannot flush immediately —
    // this is what proves interruptSend goes through the SAME queue path as a plain queued
    // `send()`, rather than some separate cancel-then-send-directly branch.
    act(() => {
      void result.current.addAttachments([new File(['b'], 'b.txt')]);
    });
    act(() => result.current.composer.setDraft('next turn'));
    await act(async () => { result.current.interruptSend(); });

    expect(transport.stoppedRunIds).toEqual([]);
    expect(result.current.conversation.isStreaming).toBe(true);
    expect(result.current.queuedPrompt).toBe('next turn');
    expect(result.current.composer.draft).toBe('');
    expect(transport.calls).toHaveLength(1);

    await act(async () => {
      resolveUpload([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
    });
    expect(transport.calls).toHaveLength(1);
    act(() => transport.finish());
    await waitFor(() => expect(transport.calls).toHaveLength(2));
    expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('next turn');
  });

  it('cancelQueued drops the queued prompt without ever sending it', async () => {
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'first turn',
    }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    act(() => result.current.composer.setDraft('never sent'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('never sent');

    act(() => result.current.cancelQueued());
    expect(result.current.queuedPrompt).toBeNull();

    await act(async () => {
      transport.finish();
    });
    // Give the flush effect a chance to run — it must find nothing queued.
    await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));
    expect(transport.calls).toHaveLength(1);
  });

  it('drops a queued prompt on reset instead of flushing it into the freshly reset conversation', async () => {
    // Reproduces the owner-reported bug: `reset()` never cleared `queuedPrompt`, so a prompt
    // queued behind a streaming run survived the reset. `conversation.cancel()` (inside `reset`)
    // clears the 'streaming' blocker synchronously, so the flush effect fired right after,
    // silently sending the stale queued turn into the just-reset conversation.
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({
      transport,
      agents,
      selection: { agentId: 'codex' },
      initialDraft: 'first turn',
    }));

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    act(() => result.current.composer.setDraft('second turn'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('second turn');

    act(() => result.current.reset());

    expect(result.current.queuedPrompt).toBeNull();
    expect(result.current.conversation.messages).toEqual([]);
    // Give any (buggy) flush effect a full macrotask to fire — `startRun` and its state updates
    // settle asynchronously, so asserting immediately after `reset()` would pass even on the
    // unfixed code for the wrong reason (the send hadn't landed in `transport.calls` yet).
    await new Promise((resolve) => setTimeout(resolve, 0));
    await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));
    expect(transport.calls).toHaveLength(1);
  });

  it('drops a queued prompt instead of misrouting it into a conversation switched to mid-flight', async () => {
    // Reproduces the owner-reported bug: `queuedPrompt` was not scoped to the conversation it was
    // queued against. A turn queued behind a streaming run in conversation A stayed queued (the
    // underlying run instance keeps streaming regardless of the `conversationId` prop), then flushed
    // into conversation B — the conversation the caller had since switched to — once that run ended.
    const transport = createFakeChatTransport();
    const { result, rerender } = renderHook(
      (props: { conversationId: string }) => useChatPane({
        transport,
        agents,
        selection: { agentId: 'codex' },
        initialDraft: 'first turn',
        ...props,
      }),
      { initialProps: { conversationId: 'conv-a' } },
    );

    await act(() => result.current.send());
    await waitFor(() => expect(transport.calls).toHaveLength(1));
    expect(transport.calls[0]?.input.conversationId).toBe('conv-a');
    expect(result.current.conversation.isStreaming).toBe(true);

    act(() => result.current.composer.setDraft('second turn'));
    await act(() => result.current.send());
    expect(result.current.queuedPrompt).toBe('second turn');

    // Switch conversations WHILE the first run is still streaming — a same-instance ChatPane
    // moving between conversations without unmounting, e.g. a sidebar switch.
    rerender({ conversationId: 'conv-b' });
    expect(result.current.conversation.conversationId).toBe('conv-b');
    // The underlying run instance is unaffected by the conversationId prop, so it is still the
    // same in-flight run from conversation A.
    expect(result.current.conversation.isStreaming).toBe(true);

    await act(async () => {
      transport.finish();
    });
    await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));

    expect(result.current.queuedPrompt).toBeNull();
    expect(transport.calls).toHaveLength(1);
  });

  it('ignores a stale upload failure raised after a reset already started a fresh batch', async () => {
    const pending: Array<{
      resolve: (attachments: Array<{ path: string; name: string; kind: 'file' }>) => void;
      reject: (error: unknown) => void;
    }> = [];
    const uploadAttachments = vi.fn(() => new Promise<Array<{ path: string; name: string; kind: 'file' }>>(
      (resolve, reject) => {
        pending.push({ resolve, reject });
      },
    ));
    const transport = createFakeChatTransport();
    const { result } = renderHook(() => useChatPane({ transport, agents, uploadAttachments }));

    act(() => {
      void result.current.addAttachments([new File(['a'], 'a.txt')]);
    });

    act(() => result.current.reset());

    let second!: Promise<void>;
    act(() => {
      second = result.current.addAttachments([new File(['b'], 'b.txt')]);
    });
    await act(async () => {
      pending[1]?.resolve([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
      await second;
    });
    expect(result.current.composer.attachments).toEqual([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
    expect(result.current.attachmentError).toBeNull();

    await act(async () => {
      pending[0]?.reject(new Error('stale upload failed'));
    });
    expect(result.current.attachmentError).toBeNull();
    expect(result.current.composer.attachments).toEqual([{ path: '/tmp/b', name: 'b.txt', kind: 'file' }]);
  });

  describe('attachment batch id follows the staged attachments it belongs to', () => {
    // The daemon refuses a turn whose attachments span batch directories ("Attachments must belong
    // to one batch", 2026-10-06): a restored attachment from an earlier batch plus a fresh upload
    // under a new batch id made every such turn fail before the agent started.
    function recordingUploader() {
      const batchIds: string[] = [];
      const uploadAttachments = async (
        files: File[],
        options?: { signal?: AbortSignal; batchId?: string },
      ) => {
        batchIds.push(options!.batchId!);
        return files.map((file) => ({ path: `/uploads/${options!.batchId}/${file.name}`, name: file.name, kind: 'image' as const }));
      };
      return { batchIds, uploadAttachments };
    }
    // Liveness check that keeps every reference: restoration is on, nothing is pruned.
    const validateAttachments = async (attachments: readonly import('@jini-ai/chat').ChatAttachment[]) => attachments;

    it('reuses the restored attachments\' batch id after the pane remounts', async () => {
      const { batchIds, uploadAttachments } = recordingUploader();
      const transport = createFakeChatTransport();
      const options = { transport, agents, conversationId: 'chat-1', uploadAttachments, validateAttachments };

      const first = renderHook(() => useChatPane(options));
      await act(() => first.result.current.addAttachments([new File(['a'], 'a.png')]));
      expect(first.result.current.composer.attachments).toHaveLength(1);
      first.unmount();

      const second = renderHook(() => useChatPane(options));
      await waitFor(() => expect(second.result.current.composer.attachments).toHaveLength(1));
      await act(() => second.result.current.addAttachments([new File(['b'], 'b.png')]));

      expect(second.result.current.composer.attachments.map((attachment) => attachment.name)).toEqual(['a.png', 'b.png']);
      expect(batchIds).toHaveLength(2);
      expect(batchIds[1]).toBe(batchIds[0]);
    });

    it('reuses the restored attachments\' batch id after a page reload', async () => {
      const { batchIds, uploadAttachments } = recordingUploader();
      const transport = createFakeChatTransport();
      const options = { transport, agents, conversationId: 'chat-1', uploadAttachments, validateAttachments };

      const first = renderHook(() => useChatPane(options));
      await act(() => first.result.current.addAttachments([new File(['a'], 'a.png')]));
      first.unmount();
      __resetComposerDraftCacheForTests({ keepStorage: true });

      const second = renderHook(() => useChatPane(options));
      await waitFor(() => expect(second.result.current.composer.attachments).toHaveLength(1));
      await act(() => second.result.current.addAttachments([new File(['b'], 'b.png')]));

      expect(batchIds).toHaveLength(2);
      expect(batchIds[1]).toBe(batchIds[0]);
    });

    it('switches to each conversation\'s own batch on an in-place conversation switch', async () => {
      const { batchIds, uploadAttachments } = recordingUploader();
      const transport = createFakeChatTransport();
      const { result, rerender } = renderHook(
        ({ conversationId }: { conversationId: string }) => useChatPane({
          transport,
          agents,
          selection: { agentId: 'codex' },
          conversationId,
          uploadAttachments,
          validateAttachments,
        }),
        { initialProps: { conversationId: 'chat-1' } },
      );
      await act(() => result.current.addAttachments([new File(['a'], 'a.png')]));

      rerender({ conversationId: 'chat-2' });
      await waitFor(() => expect(result.current.composer.attachments).toEqual([]));
      await act(() => result.current.addAttachments([new File(['b'], 'b.png')]));
      act(() => result.current.composer.setDraft('Review b.png'));
      await act(() => result.current.send());
      await waitFor(() => expect(transport.calls).toHaveLength(1));

      rerender({ conversationId: 'chat-1' });
      await waitFor(() => expect(result.current.composer.attachments).toHaveLength(1));
      await act(() => result.current.addAttachments([new File(['c'], 'c.png')]));

      expect(batchIds).toHaveLength(3);
      // chat-2 never shares chat-1's batch: the agent is granted the whole batch directory.
      expect(batchIds[1]).not.toBe(batchIds[0]);
      expect(batchIds[2]).toBe(batchIds[0]);
    });

    it('keeps the batch when a new conversation is first given its id', async () => {
      const { batchIds, uploadAttachments } = recordingUploader();
      const transport = createFakeChatTransport();
      const { result, rerender } = renderHook(
        ({ conversationId }: { conversationId: string | null }) => useChatPane({
          transport,
          agents,
          conversationId,
          initialDraft: 'look at these',
          uploadAttachments,
          validateAttachments,
        }),
        { initialProps: { conversationId: null as string | null } },
      );
      await act(() => result.current.addAttachments([new File(['a'], 'a.png')]));

      rerender({ conversationId: 'chat-new' });
      await act(() => result.current.addAttachments([new File(['b'], 'b.png')]));

      expect(result.current.composer.attachments.map((attachment) => attachment.name)).toEqual(['a.png', 'b.png']);
      expect(batchIds).toHaveLength(2);
      expect(batchIds[1]).toBe(batchIds[0]);
    });

    it('starts a fresh batch for the next turn once the staged attachments are sent', async () => {
      const { batchIds, uploadAttachments } = recordingUploader();
      const transport = createFakeChatTransport();
      const options = {
        transport,
        agents,
        selection: { agentId: 'codex' },
        conversationId: 'chat-1',
        uploadAttachments,
        validateAttachments,
      };

      const first = renderHook(() => useChatPane(options));
      await act(() => first.result.current.addAttachments([new File(['a'], 'a.png')]));
      act(() => first.result.current.composer.setDraft('Review a.png'));
      await act(() => first.result.current.send());
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      first.unmount();

      const second = renderHook(() => useChatPane(options));
      expect(second.result.current.composer.attachments).toEqual([]);
      await act(() => second.result.current.addAttachments([new File(['b'], 'b.png')]));

      expect(batchIds).toHaveLength(2);
      expect(batchIds[1]).not.toBe(batchIds[0]);
    });
  });

  describe('typed answers to a question the running agent is waiting on', () => {
    type Delivery = 'delivered' | 'not-pending' | 'failed';

    type Deliver = ((input: { text: string }) => Promise<Delivery>) & { readonly toolName: string };

    /** A hand-written `deliverTypedAnswer` fake for the `assistant_ask_choice` tool: records each text and answers with `outcome`. */
    function fakeDeliverer(outcome: () => Promise<Delivery>) {
      const texts: string[] = [];
      const deliver: Deliver = Object.assign((input: { text: string }) => {
        texts.push(input.text);
        return outcome();
      }, { toolName: 'assistant_ask_choice' });
      return { texts, deliver };
    }

    /**
     * Starts a run and has it raise a surface inside a still-open tool call — by default the
     * question tool; `surfaceToolName` raises it from another tool instead (e.g. a delete confirm).
     */
    async function startRunAwaitingAnswer(options: {
      deliverTypedAnswer?: Deliver;
      settled?: boolean;
      surfaceToolName?: string;
    }) {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport,
        agents,
        selection: { agentId: 'codex' },
        initialDraft: 'ship the post',
        ...(options.deliverTypedAnswer === undefined ? {} : { deliverTypedAnswer: options.deliverTypedAnswer }),
      }));
      await act(() => result.current.send());
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      act(() => {
        transport.emit({ kind: 'tool_use', id: 'ask-1', name: options.surfaceToolName ?? 'assistant_ask_choice', input: {} });
        transport.emit({ kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask/1' } });
        if (options.settled) {
          transport.emit({ kind: 'tool_result', toolUseId: 'ask-1', content: 'Answered: Draft', isError: false });
        }
      });
      expect(result.current.conversation.isStreaming).toBe(true);
      return { transport, result };
    }

    it('delivers the typed text to the waiting question exactly once, and never starts a second run', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

      act(() => result.current.composer.setDraft('  publish it now  '));
      await act(() => result.current.send());

      expect(deliverer.texts).toEqual(['publish it now']);
      expect(result.current.queuedPrompt).toBeNull();
      expect(result.current.composer.draft).toBe('');
      expect(result.current.typedAnswerNotice).toBeNull();

      await act(async () => {
        transport.finish();
      });
      await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));
      expect(transport.calls).toHaveLength(1);
    });

    it('automatically queues a not-pending answer once as a normal message', async () => {
      const deliverer = fakeDeliverer(async () => 'not-pending');
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => result.current.composer.setDraft('publish it now'));
      await act(async () => { await Promise.all([result.current.send(), result.current.send()]); });
      expect(deliverer.texts).toEqual(['publish it now']);
      expect(result.current.queuedPrompt).toBe('publish it now');
      expect(result.current.typedAnswerNotice).toBeNull();
      expect(result.current.composer.draft).toBe('');
      act(() => transport.finish());
      await waitFor(() => expect(transport.calls).toHaveLength(2));
      expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('publish it now');
      expect(result.current.conversation.messages.filter(m => m.role === 'user' && m.content === 'publish it now')).toHaveLength(1);
    });

    it('reports a failed or throwing delivery without queueing the text behind the run', async () => {
      for (const outcome of [async (): Promise<Delivery> => 'failed', async (): Promise<Delivery> => { throw new Error('offline'); }]) {
        const deliverer = fakeDeliverer(outcome);
        const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

        act(() => result.current.composer.setDraft('publish it now'));
        await act(() => result.current.send());

        expect(result.current.queuedPrompt).toBeNull();
        expect(result.current.typedAnswerNotice).toBe('failed');
        expect(result.current.composer.draft).toBe('publish it now');
        expect(transport.calls).toHaveLength(1);
      }
    });

    it('ignores a second Enter while the first delivery is still in flight', async () => {
      let release!: (outcome: Delivery) => void;
      const deliverer = fakeDeliverer(() => new Promise<Delivery>((resolve) => { release = resolve; }));
      const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

      act(() => result.current.composer.setDraft('publish it now'));
      let first!: Promise<void>;
      act(() => {
        first = result.current.send();
      });
      await act(() => result.current.send());
      await act(async () => {
        release('delivered');
        await first;
      });

      expect(deliverer.texts).toEqual(['publish it now']);
      expect(result.current.queuedPrompt).toBeNull();
    });

    it('clears a failed delivery notice on the next send and on reset', async () => {
      let outcome: Delivery = 'failed';
      const deliverer = fakeDeliverer(async () => outcome);
      const { result, transport } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => result.current.composer.setDraft('publish it now'));
      await act(() => result.current.send());
      expect(result.current.typedAnswerNotice).toBe('failed');
      outcome = 'delivered';
      await act(() => result.current.send());
      expect(result.current.typedAnswerNotice).toBeNull();
      outcome = 'failed';
      act(() => {
        transport.emit({ kind: 'tool_use', id: 'ask-2', name: 'assistant_ask_choice', input: {} });
        transport.emit({ kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask/2' } });
        result.current.composer.setDraft('again');
      });
      await act(() => result.current.send());
      expect(result.current.typedAnswerNotice).toBe('failed');
      act(() => result.current.reset());
      expect(result.current.typedAnswerNotice).toBeNull();
    });

    it.each(['succeeded', 'failed', 'canceled'] as const)('sends a normal message after reloading an unanswered %s run', async (runStatus) => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport, agents, initialDraft: 'new request', deliverTypedAnswer: deliverer.deliver,
        initialMessages: [{ id: 'saved', role: 'assistant', content: '', runId: 'finished', runStatus, events: [
          { kind: 'tool_use', id: 'ask-1', name: deliverer.deliver.toolName, input: {} },
          { kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://ask/1' } },
        ] }],
      }));
      await act(() => result.current.send());
      expect(deliverer.texts).toEqual([]);
      expect(transport.reattachCalls).toEqual([]);
      expect(transport.calls).toHaveLength(1);
      expect(transport.calls[0]?.input.history.at(-1)?.content).toBe('new request');
      expect(result.current.typedAnswerNotice).toBeNull();
    });

    it('queues as before when no question is waiting: the surface call already returned', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver, settled: true });

      act(() => result.current.composer.setDraft('one more thing'));
      await act(() => result.current.send());

      expect(deliverer.texts).toEqual([]);
      expect(result.current.queuedPrompt).toBe('one more thing');
    });

    it('queues as before when the turn carries attachments, which a typed answer cannot', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

      act(() => {
        result.current.composer.setDraft('see attached');
        result.current.composer.addAttachment({ path: '/tmp/a.txt', name: 'a.txt', kind: 'file' });
      });
      await act(() => result.current.send());

      expect(deliverer.texts).toEqual([]);
      expect(result.current.queuedPrompt).toBe('see attached');
    });

    it('queues as before when the pending card belongs to another tool (a delete confirm): the poster is never called, no notice', async () => {
      const deliverer = fakeDeliverer(async () => 'not-pending');
      const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver, surfaceToolName: 'content_post_delete' });

      act(() => result.current.composer.setDraft('actually, keep it'));
      await act(() => result.current.send());

      expect(deliverer.texts).toEqual([]);
      expect(result.current.queuedPrompt).toBe('actually, keep it');
      expect(result.current.typedAnswerNotice).toBeNull();
      expect(result.current.composer.draft).toBe('');
    });

    it('sends normally when a run ends with an unanswered question and an existing draft', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => result.current.composer.setDraft('a new message'));
      act(() => transport.finish());
      await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));
      await act(() => result.current.send());
      expect(deliverer.texts).toEqual([]);
      expect(transport.calls).toHaveLength(2);
      expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('a new message');
      expect(result.current.typedAnswerNotice).toBeNull();
    });

    it('queues text normally when the question closes while the person is typing', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => result.current.composer.setDraft('use opt'));
      act(() => transport.emit({ kind: 'tool_result', toolUseId: 'ask-1', content: 'Expired', isError: false }));
      act(() => result.current.composer.setDraft('use option B'));
      await act(() => result.current.send());
      expect(deliverer.texts).toEqual([]);
      expect(result.current.queuedPrompt).toBe('use option B');
      expect(result.current.typedAnswerNotice).toBeNull();
      act(() => transport.finish());
      await waitFor(() => expect(transport.calls).toHaveLength(2));
      expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('use option B');
    });

    it('preserves newer draft text when a late 409 falls back after the run finishes', async () => {
      let release!: (outcome: Delivery) => void;
      const deliverer = fakeDeliverer(() => new Promise<Delivery>(resolve => { release = resolve; }));
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => result.current.composer.setDraft('use option B'));
      let pending!: Promise<void>;
      act(() => { pending = result.current.send(); });
      act(() => { result.current.composer.setDraft('next draft'); transport.finish(); });
      await waitFor(() => expect(result.current.conversation.isStreaming).toBe(false));
      await act(async () => { release('not-pending'); await pending; });
      await waitFor(() => expect(transport.calls).toHaveLength(2));
      expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('use option B');
      expect(result.current.composer.draft).toBe('next draft');
      expect(result.current.typedAnswerNotice).toBeNull();
    });

    it('sends a fresh draft normally after a question closes', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { transport, result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

      act(() => result.current.composer.setDraft('use option B'));
      act(() => {
        transport.emit({ kind: 'tool_result', toolUseId: 'ask-1', content: 'Expired', isError: false });
      });
      act(() => result.current.composer.setDraft(''));
      act(() => result.current.composer.setDraft('one more thing'));
      await act(() => result.current.send());

      expect(result.current.queuedPrompt).toBe('one more thing');
      expect(result.current.typedAnswerNotice).toBeNull();
    });

    it('a successful delivery keeps text typed while it was in flight', async () => {
      let release!: (outcome: Delivery) => void;
      const deliverer = fakeDeliverer(() => new Promise<Delivery>((resolve) => { release = resolve; }));
      const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

      act(() => result.current.composer.setDraft('publish it'));
      let first!: Promise<void>;
      act(() => {
        first = result.current.send();
      });
      act(() => result.current.composer.setDraft('also update the homepage'));
      await act(async () => {
        release('delivered');
        await first;
      });

      expect(deliverer.texts).toEqual(['publish it']);
      expect(result.current.composer.draft).toBe('also update the homepage');
    });

    it('ignores a delivery that settles after reset: the fresh draft and notice stay as they are', async () => {
      for (const outcome of ['delivered', 'not-pending'] as const) {
        let release!: (value: Delivery) => void;
        const deliverer = fakeDeliverer(() => new Promise<Delivery>((resolve) => { release = resolve; }));
        const { result } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });

        act(() => result.current.composer.setDraft('publish it'));
        let first!: Promise<void>;
        act(() => {
          first = result.current.send();
        });
        act(() => result.current.reset());
        act(() => result.current.composer.setDraft('publish it'));
        await act(async () => {
          release(outcome);
          await first;
        });

        expect(result.current.composer.draft).toBe('publish it');
        expect(result.current.typedAnswerNotice).toBeNull();
      }
    });

    it('routes a message normally after a decline receipt, before tool_result', async () => {
      const deliverer = fakeDeliverer(async () => 'delivered');
      const { result, transport } = await startRunAwaitingAnswer({ deliverTypedAnswer: deliverer.deliver });
      act(() => transport.emit({ kind: 'ext', name: 'user_message', data: { id: 'answer:ask-1', text: 'Declined', toolUseId: 'ask-1' } }));
      act(() => result.current.composer.setDraft('use this instead'));
      await act(() => result.current.send());
      expect(deliverer.texts).toEqual([]);
      expect(result.current.queuedPrompt).toBe('use this instead');
      expect(result.current.typedAnswerNotice).toBeNull();
      act(() => transport.finish());
      await waitFor(() => expect(transport.calls).toHaveLength(2));
      expect(transport.calls[1]?.input.history.at(-1)?.content).toBe('use this instead');
    });

    it('queues as before when the host supplies no deliverTypedAnswer', async () => {
      const { result } = await startRunAwaitingAnswer({});

      act(() => result.current.composer.setDraft('publish it now'));
      await act(() => result.current.send());

      expect(result.current.queuedPrompt).toBe('publish it now');
      expect(result.current.typedAnswerNotice).toBeNull();
    });
  });

  describe('pane state and guarded entry points', () => {
    it('reports activity failed when the run fails', async () => {
      const transport = createFakeChatTransport();
      const onActivityChange = vi.fn();
      const { result } = renderHook(() => useChatPane({
        transport, agents, selection: { agentId: 'codex' }, initialDraft: 'ship it', onActivityChange,
      }));
      await act(() => result.current.send());
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      await act(async () => { transport.fail(new Error('run crashed')); });

      await waitFor(() => expect(result.current.activity).toBe('failed'));
      expect(onActivityChange).toHaveBeenLastCalledWith('failed');
    });

    it('lets a configured API mode send with no CLI agent selected', () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({ transport, agents: [], apiModeConfigured: true }));
      expect(result.current.sendBlocker).toBeNull();
    });

    it('refuses an agent-driven send while a blocker stands, naming the blocker', async () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({ transport, agents: [] }));
      await expect(result.current.sendPrompt('ship it')).rejects.toThrow('cannot send: Choose an agent to send.');
      await expect(result.current.sendAsNewMessage('ship it')).rejects.toThrow('cannot send: Choose an agent to send.');
      expect(transport.calls).toHaveLength(0);
    });

    it('sendAsNewMessage does nothing for an empty draft', async () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({ transport, agents, selection: { agentId: 'codex' } }));
      await act(() => result.current.sendAsNewMessage());
      expect(transport.calls).toHaveLength(0);
    });

    it('sendAsNewMessage sends an ordinary turn when no answer is held', async () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport, agents, selection: { agentId: 'codex' }, initialDraft: 'ship it',
      }));
      await act(() => result.current.sendAsNewMessage());
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      expect(transport.calls[0]?.input.history.at(-1)?.content).toBe('ship it');
    });

    it('sends or queues supplied text without taking the draft or staged attachments', async () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport, agents, selection: { agentId: 'codex' }, initialDraft: 'keep this draft',
      }));
      const attachment = { path: '/example.txt', name: 'example.txt', kind: 'file' as const };
      act(() => result.current.composer.addAttachment(attachment));

      await act(() => result.current.sendAsNewMessage(' retry the step '));
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      expect(transport.calls[0]?.input.history.at(-1)?.content).toBe('retry the step');
      expect(transport.calls[0]?.input.attachments).toBeUndefined();

      await act(() => result.current.sendAsNewMessage('do the next step'));
      expect(result.current.queuedPrompt).toBe('do the next step');
      expect(result.current.composer.draft).toBe('keep this draft');
      expect(result.current.composer.attachments).toEqual([attachment]);
});

    it.each([false, true])('sends explicit text without taking the draft or staged files (streaming: %s)', async streaming => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport, agents, selection: { agentId: 'codex' }, initialDraft: 'first message',
      }));
      if (streaming) {
        await act(() => result.current.send());
        await waitFor(() => expect(transport.calls).toHaveLength(1));
      }
      const file = { path: 'staged.txt', name: 'staged.txt', kind: 'file' as const };
      act(() => {
        result.current.composer.setDraft('unfinished draft');
        result.current.composer.addAttachment(file);
      });

      await act(() => result.current.sendAsNewMessage('repeat this step'));
      if (streaming) {
        expect(result.current.queuedMessages.map(message => message.text)).toEqual(['repeat this step']);
        expect(transport.calls).toHaveLength(1);
        act(() => transport.finish());
      }
      await waitFor(() => expect(transport.calls).toHaveLength(streaming ? 2 : 1));
      expect(transport.calls.at(-1)?.input.history.at(-1)).toMatchObject({ content: 'repeat this step' });
      expect(transport.calls.at(-1)?.input.history.at(-1)?.attachments).toBeUndefined();
      expect(result.current.composer.draft).toBe('unfinished draft');
      expect(result.current.composer.attachments).toEqual([file]);
    });

    it('interruptSend leaves the running turn alone when there is nothing to send', async () => {
      const transport = createFakeChatTransport();
      const { result } = renderHook(() => useChatPane({
        transport, agents, selection: { agentId: 'codex' }, initialDraft: 'ship it',
      }));
      await act(() => result.current.send());
      await waitFor(() => expect(transport.calls).toHaveLength(1));
      act(() => result.current.interruptSend());
      expect(transport.stoppedRunIds).toEqual([]);
      expect(result.current.conversation.isStreaming).toBe(true);
      expect(result.current.queuedPrompt).toBeNull();
    });
  });
});


// Owner, 2026-10-27: the composer empties at send, not at acceptance; adoption must not refill it.
it('empties the draft at send and keeps it empty while the new conversation is adopted', async () => {
  const transport = createFakeChatTransport();
  const start = transport.startRun;
  let accept!: () => void;
  const accepted = new Promise<void>(resolve => { accept = resolve; });
  transport.startRun = async (input, handlers) => { const receipt = await start(input, handlers); await accepted; return receipt; };
  let saved: readonly string[] = [];
  const storage = { read: async () => saved, write: async ({ entries }: { entries: readonly string[] }) => { saved = [...entries]; } };
  const hook = renderHook(({ conversationId }: { conversationId: string | null }) => useChatPane({
    transport, agents, selection: { agentId: 'codex' }, conversationId, initialDraft: 'first accepted prompt', composerHistoryStorage: storage,
  }), { initialProps: { conversationId: null as string | null } });
  let sending!: Promise<void>;
  act(() => { sending = hook.result.current.send(); });
  hook.rerender({ conversationId: 'adopted-during-acceptance' });
  expect(hook.result.current.composer.draft).toBe('');
  expect(saved).toEqual([]);
  await act(async () => { accept(); await sending; });
  expect(hook.result.current.composer.draft).toBe('');
  await waitFor(() => expect(saved).toEqual(['first accepted prompt']));
  hook.unmount();
  const remounted = renderHook(() => useChatPane({ transport: createFakeChatTransport(), agents, conversationId: 'adopted-during-acceptance', composerHistoryStorage: storage }));
  expect(remounted.result.current.composer.draft).toBe('');
  remounted.unmount();
});
