import type { BrowserWindow as Window } from 'electron';
import { slideSize } from '../slides.js';
import type { OpenSlideCapture } from './slide-ports.js';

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
  const debug = window.webContents.debugger;
  debug.attach('1.3');
  try {
    const { frameTree } = await debug.sendCommand('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
    await debug.sendCommand('Page.setDocumentContent', { frameId: frameTree.frame.id, html: Buffer.from(url.slice(prefix.length), 'base64').toString('utf8') });
  } finally {
    if (debug.isAttached()) debug.detach();
  }
}

function waitForSlidePaint(webContents: Window['webContents']) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      webContents.removeListener('paint', painted);
      webContents.removeListener('destroyed', destroyed);
    };
    const painted = () => { cleanup(); resolve(); };
    const destroyed = () => { cleanup(); reject(new Error('The slide render window closed before painting.')); };
    webContents.once('paint', painted);
    webContents.once('destroyed', destroyed);
    webContents.invalidate();
  });
}

// Each load resets the page zoom. Wait until it applies again and is drawn, or the picture shows a smaller slide.
const zoomReady = `new Promise((done) => {
  const until = Date.now() + 5000;
  const check = () => Math.abs(innerWidth - ${slideSize.width}) <= 1 || Date.now() > until
    ? requestAnimationFrame(() => requestAnimationFrame(() => done(true))) : setTimeout(check, 10);
  check();
})`;

export const createElectronSlideCapture = (BrowserWindow: typeof Window): OpenSlideCapture => async ({ scale, signal }) => {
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
  return {
    close,
    load: async (html) => {
      const url = 'data:text/html;base64,' + Buffer.from(html).toString('base64');
      await loadSlide(window, url);
      window.setContentSize(width, height);
      webContents.setZoomFactor(scale);
      await webContents.executeJavaScript(slideReady);
      await webContents.executeJavaScript(zoomReady);
    },
    captureScreenshot: bindSlideScreenshot({ scale, signal, capture: async () => {
      await waitForSlidePaint(webContents);
      return webContents.capturePage().then((image) => image.toPNG());
    } }),
    // Page zoom leaves layout in CSS pixels, so the measured boxes stay on the 960x540 slide at any scale.
    separateText: async () => readSlideText(await webContents.executeJavaScript(slideTextScript)),
    print: () => webContents.printToPDF({
      printBackground: true, pageRanges: '1',
      pageSize: { width: width / 96, height: height / 96 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    }),
  };
};
