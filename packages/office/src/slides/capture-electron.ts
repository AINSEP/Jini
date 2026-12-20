import type { BrowserWindow as Window } from 'electron';
import { ToolInputError } from '@jini-ai/core';
import { createElectronRenderService, createElectronUrlCapturePool, type ElectronBrowserWindowFactory } from '@jini-ai/desktop-host/electron';
import { slideSize } from '../slides.js';
import type { OpenSlideCapture } from './slide-ports.js';

import { bindSlideScreenshot, slideReady } from './screenshot-port.js';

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

function factory({ BrowserWindow, scale }: { BrowserWindow: typeof Window; scale: number }): ElectronBrowserWindowFactory {
  return (_, { width = slideSize.width, height = slideSize.height } = {}) => {
    // CSS sees a 960 × 540 slide. The actual offscreen surface supplies the export resolution.
    const window = new BrowserWindow({ show: false, frame: false, width, height, minWidth: width, minHeight: height,
      useContentSize: true, enableLargerThanScreen: true, webPreferences: {
        offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'jini-office-slide-render',
        spellcheck: false, backgroundThrottling: false,
      } });
    protectWindow(window);
    const { webContents } = window;
    const loadURL = async ({ url }: { url: string }) => {
      await loadSlide(window, url);
      window.setContentSize(width, height);
      webContents.setZoomFactor(scale);
      await webContents.executeJavaScript(slideReady);
    };
    return {
      loadURL, show: () => window.show(), hide: () => window.hide(), focus: () => window.focus(),
      close: () => window.close(), destroy: () => window.destroy(), isDestroyed: () => window.isDestroyed(),
      on: ({ event, listener }) => { window.on(event, listener); },
      webContents: {
        loadURL,
        on: ({ event, listener }) => { webContents.on(event, (nav, url) => listener({ event: nav, url })); },
        once: ({ event, listener }) => {
          if (event === 'did-finish-load') webContents.once(event, listener);
          else webContents.once(event, (failure, errorCode, errorDescription) => listener({ event: failure, errorCode, errorDescription }));
        },
        session: { webRequest: { onBeforeRequest: ({ listener }) => {
          webContents.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, finish) => {
            if ((!details.url.startsWith('data:') && details.url !== 'about:blank') || !listener) finish({ cancel: true });
            else listener({ details, callback: finish });
          });
        } } },
        printToPDF: (options) => webContents.printToPDF({ ...options, pageRanges: '1' }),
        capturePage: async (_, options) => {
          // Document load and font readiness can precede the first offscreen compositor frame.
          await waitForSlidePaint(webContents);
          return webContents.capturePage(options?.rect);
        },
      },
    };
  };
}

export const createElectronSlideCapture = (BrowserWindow: typeof Window): OpenSlideCapture => async ({ scale, signal }) => {
  const service = createElectronRenderService({ createBrowserWindow: factory({ BrowserWindow, scale }), capturePool: createElectronUrlCapturePool({}) });
  const viewport = { width: slideSize.width * scale, height: slideSize.height * scale };
  const options = { viewport, timeoutMs: 15_000, ...(signal timeoutMs: 15_000, signaltimeoutMs: 15_000, signal { signal }) };
  let slide: { html: string } | undefined;
  const current = () => {
    if (!slide) throw new ToolInputError({ message: 'Load a slide before capturing it.' });
    return slide;
  };
  return {
    load: async (html) => { slide = { html }; },
    captureScreenshot: bindSlideScreenshot({ scale, signal, capture: (captureSignal) => service.capture(current(), { ...options, ...(captureSignal && { signal: captureSignal }) }) }),
    print: () => service.renderToPdf(current(), { ...options,
      pageWidth: slideSize.width / 96, pageHeight: slideSize.height / 96,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    }),
    close: async () => { slide = undefined; },
  };
};
