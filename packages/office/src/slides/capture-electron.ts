import type { BrowserWindow as Window } from 'electron';
import { slideSize } from '../slides.js';
import type { OpenSlideCapture, PrintSlidePdf } from './slide-ports.js';

import { stepLimit } from './capture-timeout.js';
import { bindSlideScreenshot, slideReady } from './screenshot-port.js';
import { readSlideText, slideTextScript } from './text-layer.js';

function protectWindow({ webContents }: Window) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-frame-navigate', (event) => event.preventDefault());
  webContents.session.setPermissionRequestHandler((_sender, _permission, done) => done(false));
  webContents.session.setPermissionCheckHandler(() => false);
}

// Chromium rejects navigations above 2 MiB. Inject only the app-generated HTML in that case,
// into the same isolated render window without relaxing its request policy.
async function loadSlide(window: Window, url: string) {
  const prefix = /^data:text\/html[^,]*;base64,/u.exec(url)?.[0];
  if (!prefix || url.length < 2_000_000) return window.loadURL(url);
  const shell = Buffer.from(`<!doctype html><title>Slide ${window.id}</title>`).toString('base64');
  await window.loadURL('data:text/html;base64,' + shell);
  await withDebugger(window, async (send) => {
    const { frameTree } = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
    await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: Buffer.from(url.slice(prefix.length), 'base64').toString('utf8') });
  });
}

async function withDebugger<T>({ webContents: { debugger: debug } }: Window, work: (send: Window['webContents']['debugger']['sendCommand']) => Promise<T>) {
  debug.attach('1.3');
  try {
    return await work((...args) => debug.sendCommand(...args));
  } finally {
    if (debug.isAttached()) debug.detach();
  }
}

/** Chromium draws a new frame for this. The window's last painted frame can still show text that was just hidden. */
const freshPicture = (window: Window) => withDebugger(window, async (send) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  return new Uint8Array(Buffer.from(data, 'base64'));
});

// Each load resets the page zoom. Wait until it applies again and is drawn, or the picture shows a smaller slide.
const zoomReady = `new Promise((done) => {
  const until = Date.now() + 5000;
  const check = () => Math.abs(innerWidth - ${slideSize.width}) <= 1 || Date.now() > until
    ? requestAnimationFrame(() => requestAnimationFrame(() => done(true))) : setTimeout(check, 10);
  check();
})`;

// A load already allows 5 s each for fonts and images, then for zoom. The default leaves room beyond
// those, and for printing or capturing a slide with large images at double scale.
const defaultStepTimeoutMs = 30_000;

export const createElectronSlideCapture = (BrowserWindow: typeof Window, { timeoutMs = defaultStepTimeoutMs }: {
  /** The longest each load, screenshot, print or text read may take before the export fails. */
  timeoutMs?: number;
} = {}): OpenSlideCapture => async ({ scale, signal }) => {
  signal?.throwIfAborted();
  const width = slideSize.width * scale;
  const height = slideSize.height * scale;
  const window = new BrowserWindow({ show: false, frame: false, width, height, minWidth: width, minHeight: height,
    useContentSize: true, enableLargerThanScreen: true, webPreferences: {
      offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: 'jini-office-slide-render', spellcheck: false, backgroundThrottling: false,
    } });
  protectWindow(window);
  const { webContents } = window;
  // Rendered slide documents are self-contained. Block all external requests in this transient session.
  webContents.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, ({ url }, finish) =>
    finish({ cancel: !url.startsWith('data:') && url !== 'about:blank' }));
  const close = async () => {
    if (!window.isDestroyed()) window.destroy();
  };
  const limit = stepLimit(timeoutMs, close);
  const load = async (html: string) => {
    const url = 'data:text/html;base64,' + Buffer.from(html).toString('base64');
    await loadSlide(window, url);
    window.setContentSize(width, height);
    webContents.setZoomFactor(scale);
    await webContents.executeJavaScript(slideReady);
    await webContents.executeJavaScript(zoomReady);
  };
  return {
    close,
    load: (html) => limit('load', () => load(html)),
    captureScreenshot: bindSlideScreenshot({ scale, signal, capture: () => limit('screenshot', () => freshPicture(window)) }),
    // Page zoom leaves layout in CSS pixels, so the measured boxes stay on the 960x540 slide at any scale.
    separateText: () => limit('read-text', async () => readSlideText(await webContents.executeJavaScript(slideTextScript))),
    print: () => limit('print', () => webContents.printToPDF({
      printBackground: true, pageRanges: '1',
      pageSize: { width: width / 96, height: height / 96 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })),
  };
};

/** Bind an isolated one-page native printer for the desktop main process capture transport. */
export function createElectronSlidePdfCapture(
  { BrowserWindow }: { BrowserWindow: typeof Window },
  options: Parameters<typeof createElectronSlideCapture>[1] = {},
): PrintSlidePdf {
  const open = createElectronSlideCapture(BrowserWindow, options);
  return async ({ html }, { signal } = {}) => {
    const page = await open({ scale: 1, signal });
    let closing: Promise<void> | undefined;
    const close = () => closing ??= page.close();
    // Start closing on cancellation. The final await still reports any native cleanup failure.
    const abort = () => { void close().catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      // Opening the capture and registering the close listener are separated by an await.
      signal?.throwIfAborted();
      await page.load(html);
      signal?.throwIfAborted();
      const pdf = await page.print();
      signal?.throwIfAborted();
      return pdf;
    } finally {
      signal?.removeEventListener('abort', abort);
      await close();
    }
  };
}
