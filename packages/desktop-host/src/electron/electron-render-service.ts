/** Bounded URL capture through the host's native window factory and shared session pool. */
import { captureElectronUrl, type ElectronUrlCaptureOptions, type ElectronUrlCapturePoolPort } from './electron-url-capture.js';
import type { ElectronBrowserWindowFactory } from './electron-surfaces.js';
import type { UrlCaptureRequest, UrlCaptureResult } from '../url-capture.js';

/** Bind native URL capture; every request keeps its own window and the host-owned FIFO. */
export function createElectronRenderService({ createBrowserWindow, capturePool }: {
  createBrowserWindow: ElectronBrowserWindowFactory; capturePool: ElectronUrlCapturePoolPort;
}, _options = {}): {
  captureUrl(request: UrlCaptureRequest, options?: ElectronUrlCaptureOptions): Promise<UrlCaptureResult>;
} {
  return {
    captureUrl(request, options = {}) {
      return captureElectronUrl({ createBrowserWindow, capturePool, request }, options);
    },
  };
}
