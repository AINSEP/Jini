import { expect, it, vi } from 'vitest';
import { createElectronSlideCapture, createElectronSlidePdfCapture } from '../src/slides/capture-electron.js';
import type { OpenSlideCapture } from '../src/slides/slide-ports.js';
import { createSlideRenderer } from '../src/slides/pptx.js';
import { blankSlide } from '../src/slides.js';

it('fails a step that never finishes, closes its window and leaves later exports working', async () => {
  const windows: { destroyed: boolean }[] = [];
  let hang = true;
  class FakeWindow {
    destroyed = false;
    webContents = {
      setWindowOpenHandler: () => {}, on: () => {}, setZoomFactor: () => {},
      session: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, webRequest: { onBeforeRequest: () => {} } },
      executeJavaScript: async () => true,
      printToPDF: () => hang ? new Promise<Buffer>(() => {}) : Promise.resolve(Buffer.from('pdf')),
    };
    constructor() { windows.push(this); }
    loadURL = async () => {};
    setContentSize = () => {};
    isDestroyed = () => this.destroyed;
    destroy = () => { this.destroyed = true; };
  }
  const renderer = createSlideRenderer({
    open: createElectronSlideCapture(FakeWindow as never, { timeoutMs: 20 }),
    merge: async ({ pages }) => {
      for await (const page of pages) expect(page.length).toBeGreaterThan(0);
      return new Uint8Array([1]);
    },
  });
  const deck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper' as const, canUndo: false,
    slides: [{ id: 'slide', content: blankSlide('title') }] };
  const render = () => renderer.render(deck, async () => '<p>Hi</p>', 'pdf', 0);

  await expect(render()).rejects.toThrow('Slide capture step "print" on slide 1 timed out after 20 ms.');
  expect(windows[0]!.destroyed).toBe(true);
  hang = false;
  await expect(render()).resolves.toEqual(new Uint8Array([1]));
  const native = createElectronSlidePdfCapture({ BrowserWindow: FakeWindow as never }, { timeoutMs: 20 });
  await expect(native({ html: '<p>Hi</p>' })).resolves.toEqual(Buffer.from('pdf'));
  expect(windows.at(-1)?.destroyed).toBe(true);
});

it('prints through the optional native capture without opening the browser', async () => {
  const nativePage = new Uint8Array([10, 42]);
  const signal = new AbortController().signal;
  const open = vi.fn<OpenSlideCapture>();
  const printPdfPage = vi.fn(async () => nativePage);
  const renderer = createSlideRenderer({
    open,
    printPdfPage,
    merge: async ({ pages }) => {
      const printed = [];
      for await (const page of pages) printed.push(page);
      expect(printed).toEqual([nativePage, nativePage]);
      return new Uint8Array([1]);
    },
  });
  const deck = { id: 'deck', revision: 1, title: 'Deck', theme: 'paper' as const, canUndo: false,
    slides: [{ id: 'one', content: blankSlide('title') }, { id: 'two', content: blankSlide('title') }] };
  await expect(renderer.render(deck, async (_deck, index) => `<p>${index}</p>`, 'pdf', 0, signal)).resolves.toEqual(new Uint8Array([1]));
  expect(printPdfPage).toHaveBeenNthCalledWith(1, { html: '<p>0</p>' }, { signal });
  expect(printPdfPage).toHaveBeenNthCalledWith(2, { html: '<p>1</p>' }, { signal });
  expect(open).not.toHaveBeenCalled();
});
