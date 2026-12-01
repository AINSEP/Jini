import { afterEach, expect } from 'vitest';
import { cleanup } from '@testing-library/react';
// Registers jest-dom's DOM matchers (toBeInTheDocument, toHaveAttribute,
// etc.) on vitest's `expect` — added alongside `features/viewer-shell`
// (2026-07-17), the first task in this package to want those matchers;
// prior feature tests asserted against raw DOM/text-content instead. See
// `070311a07^:packages/ui/source-map.md`. (Independently re-added for the
// settings-dialog feature's tests too, same reasoning — this augments
// `expect` globally, so it's harmless either way.)
import * as matchers from '@testing-library/jest-dom/matchers';
import type {} from '@testing-library/jest-dom/vitest';
// Register on this runner's expect: the adapter's runtime Vitest import can resolve
// through shared/symlinked dependencies to a second, uninitialized snapshot client.
expect.extend(matchers);

// Unmounts every React tree rendered by @testing-library/react between
// tests so DOM assertions (getByTestId, etc.) never see leftover markup
// from a previous test's render().
afterEach(() => {
  cleanup();
});

// Excalidraw probes the 2D canvas context at module load. Its tests render the fake editor,
// but importing the real binding still needs this context shim under jsdom.
if (typeof HTMLCanvasElement !== 'undefined') {
  const context2d = {
    filter: 'none',
    fillRect: () => {},
    clearRect: () => {},
    strokeRect: () => {},
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: () => {},
    createImageData: () => [],
    setTransform: () => {},
    drawImage: () => {},
    save: () => {},
    fillText: () => {},
    restore: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    stroke: () => {},
    setLineDash: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    arc: () => {},
    fill: () => {},
    measureText: () => ({ width: 0 }),
    transform: () => {},
    rect: () => {},
    clip: () => {},
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    font: '',
    textBaseline: '',
    shadowColor: '',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (HTMLCanvasElement.prototype as any).getContext = () => context2d;
}

// jsdom implements zero layout (no `ResizeObserver`, and every element reports 0 for
// `offsetWidth`/`offsetHeight`/`getBoundingClientRect`). Two `interactive-ui` providers need a
// real size to draw anything: recharts' `ResponsiveContainer` (bar/line/pie charts) measures its
// parent via `ResizeObserver` before it will render its children at all, and Radix's `Select`
// positions its popper content off real trigger/viewport geometry. This fake `ResizeObserver`
// invokes its callback once, synchronously, with the target's `getBoundingClientRect()` — good
// enough for both, since neither this package's tests nor its production usage need live
// resize-tracking, just a non-zero initial measurement. Guarded (not a hard override) so a test
// that installs its own more specific mock via `vi.stubGlobal` still wins.
if (typeof globalThis !== 'undefined' && typeof globalThis.ResizeObserver === 'undefined') {
  class FakeResizeObserver {
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      const rect = target.getBoundingClientRect();
      this.callback(
        [{ target, contentRect: rect } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
}

// jsdom defines `HTMLElement.prototype.scrollIntoView`/`hasPointerCapture` inconsistently across
// versions and throws "Not implemented" when Radix's `Select` calls them during open/scroll —
// stubbed the same way the canvas `getContext` shim above is: real code paths under test, not a
// feature this package chooses not to exercise.
if (typeof window !== 'undefined') {
  if (!window.HTMLElement.prototype.scrollIntoView) {
    window.HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!window.HTMLElement.prototype.hasPointerCapture) {
    window.HTMLElement.prototype.hasPointerCapture = () => false;
  }
  if (!window.HTMLElement.prototype.releasePointerCapture) {
    window.HTMLElement.prototype.releasePointerCapture = () => {};
  }
}

// jsdom does not implement `window.matchMedia`. Several features call it
// unconditionally as part of light/dark theme detection (this package's own
// `renderers/shiki.ts`'s `isDarkMode`, plus `features/sketch-editor`'s
// `dom.ts`/`useSketchTheme.ts` and `utils/smooth-scroll-to-top.ts`, both of
// which already guard the call with optional chaining or a `typeof`
// check — this stub reports the exact same "no preference" outcome those
// guards fall back to when `matchMedia` is absent, so it changes nothing
// for them); this stub always reports "no preference" so tests can exercise
// those paths without a real browser. Individual tests that need a specific
// `matches` value stub over this with `vi.stubGlobal`/`vi.spyOn` themselves.
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// jsdom does not implement `URL.createObjectURL`/`revokeObjectURL`.
// File-preview/download consumers use object URLs; keep a stable fallback for jsdom.
// Guarded, not a hard override: other features in this package (e.g.
// `file-dropzone`, `asset-tree-browser`) each install their own
// `vi.stubGlobal('URL', ...)` per test to assert on a specific mock, which
// fully replaces this fallback for the duration of that test regardless.
let fakeObjectUrlCounter = 0;
if (typeof URL !== 'undefined' && !URL.createObjectURL) {
  URL.createObjectURL = () => `blob:jini-fake-${(fakeObjectUrlCounter += 1)}`;
}
if (typeof URL !== 'undefined' && !URL.revokeObjectURL) {
  URL.revokeObjectURL = () => {};
}
