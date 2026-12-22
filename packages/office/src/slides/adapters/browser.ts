import type { Browser, BrowserContext } from 'playwright';
import { slideSize } from '../schema.js';
import type { OpenSlideCapture } from '../slide-ports.js';
import { bindSlideScreenshot, slideReady } from '../screenshot-port.js';
import { readSlideText, slideTextScript } from '../text-layer.js';

type Cdp = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
type RenderPage = { send: Cdp; close: () => Promise<void> };

/** An executable path, an open browser that stays the host's to close, or a launcher whose browser the capture closes. */
type BrowserSource = string | { readonly browser: Browser } | { readonly launch: () => Promise<Browser> } | undefined;

async function openBrowser(source: BrowserSource): Promise<Browser> {
  if (typeof source === 'object') return 'browser' in source ? source.browser : source.launch();
  const { chromium } = await import('playwright');
  return chromium.launch({ ...(source && { executablePath: source }), timeout: 15_000 });
}

async function browserPage(source: BrowserSource): Promise<RenderPage> {
  const browser = await openBrowser(source);
  const borrowed = typeof source === 'object' && 'browser' in source;
  let context: BrowserContext | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= borrowed ? Promise.resolve(context?.close()) : browser.close();
  try {
    context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    return { send: (method, params) => session.send(method as never, params as never), close };
  } catch (error) { await close(); throw error; }
}


function decoded(data: unknown) {
  if (typeof data !== 'string' || !data) throw new Error('Chromium returned no slide data.');
  return new Uint8Array(Buffer.from(data, 'base64'));
}

export const createBrowserSlideCapture = (source?: BrowserSource): OpenSlideCapture => async ({ scale, signal }) => {
  const { send, close } = await browserPage(source);
  try {
    signal?.throwIfAborted();
    await send('Emulation.setDeviceMetricsOverride', { ...slideSize, deviceScaleFactor: scale, mobile: false });
    const tree = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
    return {
      close,
      load: async (html) => {
        await send('Page.setDocumentContent', { frameId: tree.frameTree.frame.id, html });
        await send('Runtime.evaluate', { timeout: 15_000, awaitPromise: true, expression: slideReady });
      },
      captureScreenshot: bindSlideScreenshot({ scale, signal, capture: async () => decoded((await send('Page.captureScreenshot', { format: 'png',
        clip: { x: 0, y: 0, ...slideSize, scale: 1 }, captureBeyondViewport: true })).data) }),
      separateText: async () => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { timeout: 15_000, awaitPromise: true,
          returnByValue: true, expression: slideTextScript }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
        if (exceptionDetails) throw new Error('Could not read the slide text.', { cause: exceptionDetails });
        return readSlideText(result?.value);
      },
      print: async () => decoded((await send('Page.printToPDF', { printBackground: true, preferCSSPageSize: false,
        paperWidth: slideSize.width / 96, paperHeight: slideSize.height / 96,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, pageRanges: '1' })).data),
    };
  } catch (error) { await close(); throw error; }
};
