import { describe, expect, it, vi } from 'vitest';
import { captureElectronUrl, createElectronUrlCapturePool } from '../electron-url-capture.js';
import { createFakeBrowserWindowFactory } from '../testing.js';
import type { ElectronBrowserWindowFactory } from '../electron-surfaces.js';
import { URL_CAPTURE_MAX_BYTES, URL_CAPTURE_TIMEOUT_MS, type UrlCaptureRequest } from '../../url-capture.js';

const request: UrlCaptureRequest = {
  url: 'https://site.example/page', viewport: { width: 375, height: 812 },
  fullPage: true, maxPageHeightPx: 2000, settleMs: 0,
};
const allowedOrigins = ['https://site.example'];

function fixture(_required: Record<string, never>, options: {
  rawHeight?: unknown;
  finalUrl?: string;
  png?: Buffer;
  missing?: 'debugger' | 'executeJavaScript' | 'getURL' | 'getTitle';
  nativeError?: Error;
} = {}) {
  const fake = createFakeBrowserWindowFactory({}, { pngResult: options.png ?? Buffer.from('png') });
  const commands: Array<[string, unknown]> = [];
  const scripts: string[] = [];
  const factory: ElectronBrowserWindowFactory = (required, nativeOptions) => {
    const win = fake.factory(required, nativeOptions);
    const page = win.webContents;
    Object.assign(page.session, {
      clearStorageData: async () => {}, clearCache: async () => {},
      clearAuthCache: async () => {}, closeAllConnections: async () => {},
    });
    page.getURL = () => options.finalUrl ?? request.url;
    page.getTitle = () => 't'.repeat(301);
    page.executeJavaScript = async expression => {
      scripts.push(expression);
      if (options.nativeError) throw options.nativeError;
      return options.rawHeight;
    };
    page.debugger = {
      attach() {},
      sendCommand: async (method, params) => {
        commands.push([method, params]);
        return { data: (options.png ?? Buffer.from('png')).toString('base64') };
      },
    };
    if (options.missing) delete page[options.missing];
    return win;
  };
  return { factory, windows: fake.windows, commands, scripts };
}

describe('URL capture height and refusal behavior before extraction', () => {
  it.each([
    [undefined, 812, 812], ['9000', 812, 812], [NaN, 812, 812], [Infinity, 812, 812],
    [-Infinity, 812, 812], [-3, 1, 1], [0, 1, 1], [1024.2, 1025, 1025], [9000, 9000, 2000],
  ])('preserves full-page height selection for %s', async (rawHeight, pageHeight, capturedHeight) => {
    const f = fixture({}, { rawHeight });
    const result = await captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: f.factory, request }, { allowedOrigins });
    expect(result).toEqual({ png: Buffer.from('png'), finalUrl: request.url, title: 't'.repeat(300),
      status: null, pageHeight, capturedHeight, blockedRequests: 0 });
    expect(f.commands.at(-1)).toEqual(['Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 375, height: capturedHeight, scale: 1 },
    }]);
    expect(f.windows[0]!.isDestroyed()).toBe(true);
  });

  it('uses viewport capture regardless of a taller document and skips lazy scrolling', async () => {
    const f = fixture({}, { rawHeight: 9000 });
    const result = await captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: f.factory, request: { ...request, fullPage: false } }, { allowedOrigins });
    expect(result.pageHeight).toBe(812);
    expect(result.capturedHeight).toBe(812);
    expect(Buffer.from(result.png).toString()).toBe('png');
    expect(f.scripts).toEqual(['Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)']);
    expect(f.commands).toEqual([['Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: false }]]);
  });

  it.each(['debugger', 'executeJavaScript', 'getURL', 'getTitle'] as const)('refuses missing native %s capability and destroys the window', async missing => {
    const f = fixture({}, { missing });
    await expect(captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: f.factory, request }, { allowedOrigins })).rejects.toMatchObject({
      code: 'not-implemented', message: missing === 'debugger' ? 'native device emulation unavailable' : 'host does not support URL capture',
    });
    expect(f.windows[0]!.isDestroyed()).toBe(true);
  });

  it('rejects a redirect before reading page height', async () => {
    const f = fixture({}, { finalUrl: 'https://other.example/' });
    await expect(captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: f.factory, request }, { allowedOrigins })).rejects.toMatchObject({
      code: 'navigation-blocked', message: 'capture redirected off site',
    });
    expect(f.scripts).toHaveLength(1);
    expect(f.commands.map(([method]) => method)).toEqual(['Emulation.setDeviceMetricsOverride']);
  });

  it('normalizes native errors and enforces the PNG byte limit', async () => {
    const failed = fixture({}, { nativeError: new Error('native detail') });
    await expect(captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: failed.factory, request }, { allowedOrigins }))
      .rejects.toMatchObject({ code: 'load-failed', message: 'native page capture failed' });
    const large = fixture({}, { png: Buffer.alloc(URL_CAPTURE_MAX_BYTES + 1) });
    await expect(captureElectronUrl({ capturePool: createElectronUrlCapturePool({}), createBrowserWindow: large.factory, request }, { allowedOrigins }))
      .rejects.toMatchObject({ code: 'load-failed', message: 'capture exceeds PNG byte limit' });
    expect(large.windows[0]!.isDestroyed()).toBe(true);
  });
});


it('a pre-aborted pool request consumes neither of the two available leases', async () => {
  const pool = createElectronUrlCapturePool({});
  const controller = new AbortController();
  controller.abort();
  const refusal = pool.acquire({ deadline: 1000 }, { signal: controller.signal });
  await expect(refusal).rejects.toMatchObject({ code: 'aborted', message: 'render aborted before starting' });
  const first = await pool.acquire({ deadline: 1000 });
  const second = await pool.acquire({ deadline: 1000 });
  expect([first, second]).toEqual([0, 1]);
  pool.release({ slot: first }); pool.release({ slot: second });
});

it('an aborted waiter returns a lease assigned in the same turn so the pool never loses capacity', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  try {
    const pool = createElectronUrlCapturePool({});
    const first = await pool.acquire({ deadline: 1000 });
    const second = await pool.acquire({ deadline: 1000 });
    const controller = new AbortController();
    const waiter = pool.acquire({ deadline: 1000 }, { signal: controller.signal });
    const refusal = expect(waiter).rejects.toMatchObject({ code: 'aborted', message: 'render aborted' });
    controller.abort();
    pool.release({ slot: first });
    await refusal;
    const reused = await pool.acquire({ deadline: 1000 });
    expect(reused).toBe(first);
    pool.release({ slot: reused }); pool.release({ slot: second });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('a lease delivered at the deadline is returned without creating a native window', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  try {
    const f = fixture({});
    const release = vi.fn();
    const acquire = vi.fn(async () => { vi.setSystemTime(URL_CAPTURE_TIMEOUT_MS); return 1; });
    await expect(captureElectronUrl({ createBrowserWindow: f.factory, capturePool: { acquire, release }, request }, { allowedOrigins }))
      .rejects.toMatchObject({ code: 'timeout', message: `render timed out after ${URL_CAPTURE_TIMEOUT_MS}ms` });
    expect(acquire.mock.calls).toEqual([[{ deadline: URL_CAPTURE_TIMEOUT_MS }, { signal: undefined }]]);
    expect(release.mock.calls).toEqual([[{ slot: 1 }]]);
    expect(f.windows).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it.each(['reset', 'blank'] as const)('destruction during %s preparation stops navigation and device emulation', async phase => {
  const f = fixture({});
  const urls: string[] = [];
  const factory: ElectronBrowserWindowFactory = (required, options) => {
    const win = f.factory(required, options);
    if (phase === 'reset') win.webContents.session.clearStorageData = async () => { win.destroy(); };
    win.loadURL = async ({ url }) => { urls.push(url); win.destroy(); };
    return win;
  };
  await expect(captureElectronUrl({ createBrowserWindow: factory, capturePool: createElectronUrlCapturePool({}), request }, { allowedOrigins }))
    .rejects.toMatchObject({ code: 'aborted', message: 'render aborted during preparation' });
  expect(urls).toEqual(phase === 'reset' ? [] : ['about:blank']);
  expect(f.commands).toEqual([]);
  expect(f.scripts).toEqual([]);
  expect(f.windows[0]!.isDestroyed()).toBe(true);
});
