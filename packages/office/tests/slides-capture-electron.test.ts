import { expect, it } from 'vitest';
import { createElectronSlideCapture } from '../src/slides/capture-electron.js';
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
});
