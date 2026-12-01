// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDismissOnOutsideOrEscape } from '../browser/useDismissOnOutsideOrEscape.js';
import type { DismissSubscriptionPort } from '../browser/useDismissOnOutsideOrEscape.js';
import { resolveGlobalKeydownTarget, useGlobalKeydown } from '../browser/useGlobalKeydown.js';
import { copyToClipboard } from '../utils/copy-to-clipboard.js';

describe('object arguments and injected ui ports', () => {
  it('writes through an injected clipboard without touching browser globals', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    await expect(copyToClipboard({ text: 'copied' }, { clipboard })).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith({ text: 'copied' });
  });

  it('uses the injected document for fallback and restores its prior focus', async () => {
    const focus = vi.fn();
    const prior = { isConnected: true, focus };
    const textarea = { value: '', style: {}, select: vi.fn() };
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const document = {
      activeElement: prior,
      createElement: vi.fn(() => textarea),
      body: { appendChild, removeChild },
      execCommand: vi.fn(() => true),
    } as unknown as Document;
    const clipboard = { writeText: vi.fn().mockRejectedValue(new Error('locked')) };
    const isHTMLElement = vi.fn(() => true);

    await expect(copyToClipboard({ text: 'fallback' }, { clipboard, document, isHTMLElement })).resolves.toBe(true);
    expect(textarea.value).toBe('fallback');
    expect(textarea.select).toHaveBeenCalledOnce();
    expect(appendChild).toHaveBeenCalledWith(textarea);
    expect(removeChild).toHaveBeenCalledWith(textarea);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(isHTMLElement).toHaveBeenCalledWith({ value: prior });
  });

  it('keeps a subscription stable while its latest dismissal callback changes', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn<DismissSubscriptionPort['subscribe']>(() => unsubscribe);
    const subscription: DismissSubscriptionPort = { subscribe };
    const { rerender, unmount } = renderHook(
      ({ onDismiss }) => useDismissOnOutsideOrEscape({ onDismiss }, { subscription }),
      { initialProps: { onDismiss: first } },
    );
    const args = subscribe.mock.calls[0]![0];
    expect(args.containerRef).toBeUndefined();
    args.onDismiss();
    expect(first).toHaveBeenCalledOnce();
    rerender({ onDismiss: second });
    args.onDismiss();
    expect(second).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('resolves injected keydown targets and handles an unavailable target', () => {
    const eventTarget = new EventTarget();
    expect(resolveGlobalKeydownTarget({ target: 'document' }, { globals: { document: eventTarget } })).toBe(eventTarget);
    expect(resolveGlobalKeydownTarget({ target: 'window' }, { globals: {} })).toBeUndefined();
    const handler = vi.fn();
    const resolveTarget = vi.fn(() => eventTarget);
    const { unmount } = renderHook(() => useGlobalKeydown({ handler }, { resolveTarget, capture: true }));
    expect(resolveTarget).toHaveBeenCalledWith({ target: 'window' });
    const event = new KeyboardEvent('keydown', { key: 'a' });
    eventTarget.dispatchEvent(event);
    expect(handler).toHaveBeenCalledWith(event);
    unmount();
    eventTarget.dispatchEvent(event);
    expect(handler).toHaveBeenCalledOnce();
    renderHook(() => useGlobalKeydown({ handler }, { resolveTarget: () => undefined }));
  });
});
