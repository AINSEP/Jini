import type { Browser, BrowserContext } from 'playwright';
import { slideSize } from '../schema.js';
import { closeInterruptedSlideCapture, defaultStepTimeoutMs, SlideCaptureTimeout, stepLimit } from '../capture-timeout.js';
import type { OpenSlideCapture } from '../slide-ports.js';
import { bindSlideScreenshot, slideReady } from '../screenshot-port.js';
import { readSlideText, slideTextScript } from '../text-layer.js';

type Cdp = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
type RenderPage = { send: Cdp; frameId: string; close: () => Promise<void> };

/** An executable path, an open browser that stays the host's to close, or a launcher whose browser the capture closes. */
type BrowserSource = string | { readonly browser: Browser } | { readonly launch: () => Promise<Browser> } | undefined;

async function openBrowser(source: BrowserSource): Promise<Browser> {
  if (typeof source === 'object') return 'browser' in source ? source.browser : source.launch();
  const { chromium } = await import('playwright');
  return chromium.launch({ ...(source && { executablePath: source }), timeout: 15_000 });
}

async function browserPage(source: BrowserSource, scale: number, timeoutMs: number, signal?: AbortSignal): Promise<RenderPage> {
  const borrowed = typeof source === 'object' && 'browser' in source;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let closing: Promise<void> | undefined;
  let expired = false;
  const close = async () => {
    const resource = borrowed ? context : browser;
    // An opener can finish after the deadline. Leave cleanup available until it has a resource.
    if (!resource) return;
    closing ??= Promise.resolve().then(() => resource.close());
    await closing;
  };
  const limit = stepLimit(timeoutMs, async () => { expired = true; await close(); });
  async function checkOpening() {
    // Close any resource that arrived after setup was cancelled.
    if (expired || signal?.aborted) {
      void closeInterruptedSlideCapture(close);
      signal?.throwIfAborted();
      throw new SlideCaptureTimeout('open', timeoutMs);
    }
  }
  try {
    return await limit('open', async () => {
      signal?.throwIfAborted();
      browser = await openBrowser(source);
      await checkOpening();
      context = await browser.newContext({ serviceWorkers: 'block' });
      await checkOpening();
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      const session = await context.newCDPSession(page);
      const send: Cdp = (method, params) => session.send(method as never, params as never);
      await send('Emulation.setDeviceMetricsOverride', { ...slideSize, deviceScaleFactor: scale, mobile: false });
      const { frameTree } = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
      await checkOpening();
      return { send, frameId: frameTree.frame.id, close };
    });
  } catch (error) {
    // The deadline already started cleanup. A stalled browser must not hold up the error.
    if (!(error instanceof SlideCaptureTimeout)) await close();
    throw error;
  }
}

function decoded(data: unknown) {
  if (typeof data !== 'string' || !data) throw new Error('Chromium returned no slide data.');
  return new Uint8Array(Buffer.from(data, 'base64'));
}

export const createBrowserSlideCapture = (source?: BrowserSource, { timeoutMs = defaultStepTimeoutMs }: {
  /** The longest setup, load, screenshot, print or text read may take before capture fails. */
  timeoutMs?: number;
} = {}): OpenSlideCapture => async ({ scale, signal }) => {
  const { send, close, frameId } = await browserPage(source, scale, timeoutMs, signal);
  const limit = stepLimit(timeoutMs, close);
  return {
    close,
    load: (html) => limit('load', async () => {
      await send('Page.setDocumentContent', { frameId, html });
      await send('Runtime.evaluate', { timeout: 15_000, awaitPromise: true, expression: slideReady });
    }),
    captureScreenshot: bindSlideScreenshot({ scale, signal, capture: () => limit('screenshot', async () =>
      decoded((await send('Page.captureScreenshot', { format: 'png',
        clip: { x: 0, y: 0, ...slideSize, scale: 1 }, captureBeyondViewport: true })).data)) }),
    separateText: () => limit('read-text', async () => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { timeout: 15_000, awaitPromise: true,
        returnByValue: true, expression: slideTextScript }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
      if (exceptionDetails) throw new Error('Could not read the slide text.', { cause: exceptionDetails });
      return readSlideText(result?.value);
    }),
    print: () => limit('print', async () => decoded((await send('Page.printToPDF', { printBackground: true, preferCSSPageSize: false,
      paperWidth: slideSize.width / 96, paperHeight: slideSize.height / 96,
      marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, pageRanges: '1' })).data)),
  };
};
