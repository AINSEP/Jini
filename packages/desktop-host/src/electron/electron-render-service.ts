/** Bounded URL capture through the host's native window factory and shared session pool. */
import { captureElectronUrl, type ElectronUrlCaptureOptions, type ElectronUrlCapturePoolPort } from './electron-url-capture.js';
import type { ElectronBrowserWindowFactory } from './electron-surfaces.js';
import type { UrlCaptureRequest, UrlCaptureResult } from '../url-capture.js';

/** Bind bounded URL capture to an injected native window factory.
 * @example const service = createElectronRenderService({ createBrowserWindow, capturePool });
 * @complexity O(1) setup; each operation owns one temporary native window.
 */
export function createElectronRenderService({ createBrowserWindow, capturePool }: { createBrowserWindow: ElectronBrowserWindowFactory; capturePool: ElectronUrlCapturePoolPort }, _options = {}): {
  captureUrl(request: UrlCaptureRequest, options?: ElectronUrlCaptureOptions): Promise<UrlCaptureResult>;
} {
  return {
    captureUrl(request, options = {}) {
      return captureElectronUrl({ createBrowserWindow, capturePool, request }, options);
    },
  };
}
