import { expect, it, vi } from 'vitest';
import { createBrowserSlideCapture, readSlideText, slideTextScript } from '../src/slides/capture.js';

it('closes only its own context in a browser the host already opened', async () => {
  const session = { send: vi.fn(async () => ({ frameTree: { frame: { id: 'frame' } } })) };
  const context = { route: vi.fn(), newPage: vi.fn(), newCDPSession: vi.fn(async () => session), close: vi.fn() };
  const browser = { newContext: vi.fn(async () => context), close: vi.fn() };
  const capture = await createBrowserSlideCapture({ browser: browser as never })({ scale: 1 });
  await capture.close();
  expect(context.close).toHaveBeenCalledOnce();
  expect(browser.close).not.toHaveBeenCalled();
});

it('closes its context when a screenshot stalls and leaves the borrowed browser open', async () => {
  const stalled = new Promise<never>(() => {});
  const session = { send: vi.fn(async (method: string) =>
    method === 'Page.captureScreenshot' ? stalled : { frameTree: { frame: { id: 'frame' } } }) };
  const context = { route: vi.fn(), newPage: vi.fn(), newCDPSession: vi.fn(async () => session), close: vi.fn() };
  const browser = { newContext: vi.fn(async () => context), close: vi.fn() };
  const capture = await createBrowserSlideCapture({ browser: browser as never }, { timeoutMs: 20 })({ scale: 1 });

  await expect(capture.captureScreenshot({})).rejects.toThrow('Slide capture step "screenshot" timed out after 20 ms.');
  await expect(capture.print()).rejects.toThrow('Slide capture step "screenshot" timed out after 20 ms.');
  expect(session.send).not.toHaveBeenCalledWith('Page.printToPDF', expect.anything());
  await capture.close();
  expect(context.close).toHaveBeenCalledOnce();
  expect(browser.close).not.toHaveBeenCalled();
});

it('reads the text a host capture gets from the text script', () => {
  expect(slideTextScript).toContain('.jini-office-slide');
  expect(() => readSlideText('not slide text')).toThrow();
});
