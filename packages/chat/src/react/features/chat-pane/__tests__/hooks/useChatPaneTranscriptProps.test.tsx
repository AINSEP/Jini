import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useChatPaneTranscriptProps } from '../../components/ChatPaneLayout.js';
import type { UseChatPaneResult } from '../../hooks/useChatPane.hooks.js';

function transcriptPane(_required: {}, _options = {}) {
  return {
    queuedMessages: [{ id: 'first', text: 'first', attachments: [{ path: 'attachment:a', name: 'a.png', kind: 'image' }],
      folders: ['/work'], secretRedaction: { secretRedacted: true, count: 1 } }, { id: 'second', text: 'second' }],
    sendQueuedMessageNow: vi.fn(async () => {}), cancelQueuedMessage: vi.fn(),
    queuedMessageBusyId: null, queuedMessageActionsDisabled: false,
  } as unknown as UseChatPaneResult;
}

describe('useChatPaneTranscriptProps queued actions', () => {
  it('binds Send now and remove by input id, retains metadata, and memoizes callbacks across draft updates', () => {
    const pane = transcriptPane({});
    const projectFileNames = new Set(['readme.md']);
    const { result, rerender } = renderHook(({ pane }) => useChatPaneTranscriptProps({ pane }, { projectFileNames }),
      { initialProps: { pane } });
    const prompts = result.current.pendingPrompts;
    expect(prompts[0]).toMatchObject(pane.queuedMessages[0]!);
    prompts[1]!.onSendNow();
    expect(pane.sendQueuedMessageNow).toHaveBeenCalledWith({ id: 'second' });
    expect(pane.cancelQueuedMessage).not.toHaveBeenCalled();
    prompts[0]!.onCancel();
    expect(pane.cancelQueuedMessage).toHaveBeenCalledWith({ id: 'first' });
    rerender({ pane: { ...pane } });
    expect(result.current.pendingPrompts).toBe(prompts);
    expect(result.current.projectFileNameSet).toEqual(new Set(projectFileNames));
  });

  it('marks only the selected row busy and disables sending across the queue during its action', () => {
    const pane = transcriptPane({});
    const { result, rerender } = renderHook(({ pane }) => useChatPaneTranscriptProps({ pane }, {}), { initialProps: { pane } });
    const initial = result.current.pendingPrompts;
    rerender({ pane: { ...pane, queuedMessageBusyId: 'second', queuedMessageActionsDisabled: true } });
    expect(result.current.pendingPrompts.map(prompt => ({ busy: prompt.busy, disabled: prompt.disabled })))
      .toEqual([{ busy: false, disabled: true }, { busy: true, disabled: true }]);
    expect(result.current.pendingPrompts).not.toBe(initial);
    rerender({ pane });
    expect(result.current.pendingPrompts.map(prompt => ({ busy: prompt.busy, disabled: prompt.disabled })))
      .toEqual([{ busy: false, disabled: false }, { busy: false, disabled: false }]);
  });
});
