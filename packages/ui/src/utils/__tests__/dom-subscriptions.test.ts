// @vitest-environment node
//
// The "SSR safety" block below asserts real no-op behavior when
// `window`/`document` are genuinely absent from the global scope, which
// only holds under Node's default environment — jsdom (this package's
// package-wide default, added by the parallel i18n/observability porting
// task) always defines both globally. The "with window/document stubbed"
// block doesn't need real DOM either (it stubs its own minimal doubles via
// `vi.stubGlobal`), so running this whole file under `node` costs nothing.
// See `070311a07^:packages/ui/source-map.md`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  subscribeOutsideClickOrEscape,
  subscribeWindowEvent,
} from '../dom-subscriptions.js';

/** Minimal addEventListener/removeEventListener double that records the
 *  handler registered per event name, so a test can invoke it directly
 *  without a real DOM event-dispatch pipeline. */
function createListenerTarget() {
  const handlers = new Map<string, (event: unknown) => void>();
  return {
    addEventListener: vi.fn((name: string, handler: (event: unknown) => void) => {
      handlers.set(name, handler);
    }),
    removeEventListener: vi.fn((name: string) => {
      handlers.delete(name);
    }),
    fire(name: string, event: unknown = {}): void {
      handlers.get(name)?.(event);
    },
    has(name: string): boolean {
      return handlers.has(name);
    },
  };
}

describe('SSR safety (no window/document)', () => {
  it('every subscription/action is a no-op when window/document are undefined', () => {
    expect(() => subscribeWindowEvent({ eventName: 'resize', onEvent: () => {} })()).not.toThrow();
    expect(() => subscribeOutsideClickOrEscape({ container: { current: null }, onClose: () => {} })()).not.toThrow();
  });
});

describe('with window/document stubbed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('subscribeWindowEvent adds then removes the listener on cleanup', () => {
    const target = createListenerTarget();
    vi.stubGlobal('window', target);
    const onEvent = vi.fn();
    const unsubscribe = subscribeWindowEvent({ eventName: 'resize', onEvent });
    expect(target.has('resize')).toBe(true);
    target.fire('resize', { type: 'resize' });
    expect(onEvent).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(target.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
  });

  describe('subscribeOutsideClickOrEscape', () => {
    it('ignores composing Escape with either listener phase', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      for (const options of [{}, { escapeCapture: true }]) {
        const onClose = vi.fn();
        const unsubscribe = subscribeOutsideClickOrEscape({ container: undefined, onClose }, options);
        doc.fire('keydown', { key: 'Escape', isComposing: true });
        expect(onClose).not.toHaveBeenCalled();
        doc.fire('keydown', { key: 'Escape', isComposing: false });
        expect(onClose).toHaveBeenCalledTimes(1);
        unsubscribe();
      }
    });

    it('registers and removes the same capture-phase Escape listener', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const onClose = vi.fn();
      const unsubscribe = subscribeOutsideClickOrEscape({ container: undefined, onClose }, { escapeCapture: true });
      expect(doc.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
      doc.fire('keydown', { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      unsubscribe();
      expect(doc.removeEventListener).toHaveBeenCalledWith('keydown', doc.addEventListener.mock.calls[0]![1], true);
    });

    it('calls onClose for a pointerdown target outside the container', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const container = { current: { contains: vi.fn(() => false) } as unknown as HTMLElement };
      const onClose = vi.fn();
      subscribeOutsideClickOrEscape({ container, onClose });

      doc.fire('pointerdown', { target: 'outside-node' });
      expect(container.current.contains).toHaveBeenCalledWith('outside-node');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not call onClose for a pointerdown target inside the container', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const container = { current: { contains: vi.fn(() => true) } as unknown as HTMLElement };
      const onClose = vi.fn();
      subscribeOutsideClickOrEscape({ container, onClose });

      doc.fire('pointerdown', { target: 'inside-node' });
      expect(onClose).not.toHaveBeenCalled();
    });

    it('calls onClose on Escape regardless of target', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const onClose = vi.fn();
      subscribeOutsideClickOrEscape({ container: { current: null }, onClose });

      doc.fire('keydown', { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      doc.fire('keydown', { key: 'Enter' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('without a container, skips the outside-click listener entirely and reacts to Escape only', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const onClose = vi.fn();
      subscribeOutsideClickOrEscape({ container: undefined, onClose });

      expect(doc.has('pointerdown')).toBe(false);
      doc.fire('keydown', { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('cleanup removes both listeners', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const unsubscribe = subscribeOutsideClickOrEscape({ container: { current: null }, onClose: () => {} });
      unsubscribe();
      expect(doc.removeEventListener).toHaveBeenCalledWith('pointerdown', expect.any(Function));
      expect(doc.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
    });

    it('cleanup without a container only removes the keydown listener', () => {
      const doc = createListenerTarget();
      vi.stubGlobal('document', doc);
      const unsubscribe = subscribeOutsideClickOrEscape({ container: undefined, onClose: () => {} });
      unsubscribe();
      expect(doc.removeEventListener).not.toHaveBeenCalledWith('pointerdown', expect.any(Function));
      expect(doc.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
    });
  });
});
