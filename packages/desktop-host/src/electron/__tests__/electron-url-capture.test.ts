import { describe, expect, it, vi } from 'vitest';
import { createElectronRenderService } from '../electron-render-service.js';
import { createElectronUrlCapturePool } from '../electron-url-capture.js';
import type { ElectronBrowserWindowFactory } from '../electron-surfaces.js';
import { readUrlCaptureRequest, URL_CAPTURE_MAX_BYTES, URL_CAPTURE_TIMEOUT_MS } from '../../url-capture.js';

const request = { url: 'http://127.0.0.1:4312/', viewport: { width: 375, height: 812, deviceScaleFactor: 2, isMobile: true }, fullPage: true, maxPageHeightPx: 8000, settleMs: 0 };

function fixture({ hang = false, png = Buffer.from('png'), finalUrl = request.url, clearStorage = async () => {}, captureDelayMs = 0, supportsAuthCleanup = true } = {}, { capturePool = createElectronUrlCapturePool({}), ...observability }: NonNullable<Parameters<typeof createElectronRenderService>[1]> & { capturePool?: ReturnType<typeof createElectronUrlCapturePool> } = {}) {
  let policy: any;
  let options: any;
  let destroyed = false;
  const calls: string[] = [];
  const commands: Array<[string, unknown]> = [];
  const sessions = new Map<string, { storage: number; cache: number; auth: number; connections: number }>();
  const wc = {
    session: {} as any,
    once: () => {}, on: () => {},
    getURL: () => finalUrl, getTitle: () => 'Page',
    executeJavaScript: async () => 9000,
    capturePage: async () => ({ toPNG: () => png }),
    debugger: { attach: (version: string) => { calls.push(`debugger.attach:${version}`); }, sendCommand: async (method: string, params: unknown) => {
      calls.push(method);
      if (method === 'Page.captureScreenshot' && captureDelayMs > 0) await new Promise(resolve => setTimeout(resolve, captureDelayMs));
      commands.push([method, params]); return { data: png.toString('base64') };
    } },
  };
  const factory = ((_required: {}, input: unknown) => {
    destroyed = false;
    options = input;
    const partition = options.webPreferences.partition;
    if (!sessions.has(partition)) sessions.set(partition, { storage: 0, cache: 0, auth: 0, connections: 0 });
    const counts = sessions.get(partition)!;
    wc.session = {
      clearStorageData: async () => { counts.storage++; await clearStorage(); },
      clearCache: async () => { counts.cache++; },
      ...(supportsAuthCleanup ? { clearAuthCache: async () => { counts.auth++; } } : {}),
      closeAllConnections: async () => { counts.connections++; },
      webRequest: { onBeforeRequest: (input: any) => {
        if (input.listener) { calls.push('onBeforeRequest'); policy = input.listener; }
      } },
    };
    return { webContents: wc, loadURL: async ({ url }: { url: string }) => {
      calls.push(`loadURL:${url}`);
      if (hang) await new Promise(() => {});
      else await Promise.resolve();
      calls.push(`loaded:${url}`);
    },
      isDestroyed: () => destroyed, destroy: () => { destroyed = true; } };
  }) as unknown as ElectronBrowserWindowFactory;
  const service = createElectronRenderService({ createBrowserWindow: factory, capturePool }, observability);
  return { service, calls, commands, sessions, get options() { return options; }, get destroyed() { return destroyed; },
    refused(url: string, method = 'GET') { let result: unknown; policy({ details: { url, method }, callback: (value: unknown) => { result = value; } }); return result; } };
}

describe('native URL capture without a downloaded browser', () => {
  it('ends one native capture operation without exporting the refused URL', async () => {
    const end = vi.fn();
    const trackOperation = vi.fn(() => ({ run: <T>(work: () => T): T => work(), end }));
    const f = fixture({}, { observability: { trackOperation } });
    await expect(f.service.captureUrl({ ...request, url: 'https://other.example/private?token=private' },
      { allowedOrigins: ['http://127.0.0.1:4312'] })).rejects.toMatchObject({ code: 'navigation-blocked' });
    expect(trackOperation).toHaveBeenCalledExactlyOnceWith({ name: 'desktop.capture' });
    expect(end).toHaveBeenCalledExactlyOnceWith({ outcome: 'navigation-blocked', failed: false });
    expect(f.calls).toEqual([]);
  });
  it('loads a blank document before attaching/emulating, then navigates under the strict policy', async () => {
    const f = fixture();
    await f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] });
    expect(f.calls.slice(0, 6)).toEqual([
      'loadURL:about:blank', 'loaded:about:blank', 'onBeforeRequest',
      'debugger.attach:1.3', 'Emulation.setDeviceMetricsOverride', `loadURL:${request.url}`,
    ]);
    expect(f.refused('about:blank')).toEqual({ cancel: true });
  });

  it('uses an isolated sandboxed window, emulates mobile and caps full-page capture', async () => {
    const f = fixture();
    const result = await f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] });
    expect(Buffer.from(result.png).toString()).toBe('png');
    expect(result.capturedHeight).toBe(8000);
    expect(result.pageHeight).toBe(9000);
    expect(f.options.webPreferences).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true });
    expect(f.options.webPreferences.partition).not.toMatch(/^persist:/);
    expect(f.commands[0]).toEqual(['Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true }]);
    expect(f.destroyed).toBe(true);
    expect(f.refused('http://127.0.0.1:4312/image')).toEqual({ cancel: false });
    for (const url of ['file:///etc/passwd', 'https://evil.example/', 'http://169.254.169.254/', 'ws://127.0.0.1:4312/']) expect(f.refused(url)).toEqual({ cancel: true });
    expect(f.refused(request.url, 'POST')).toEqual({ cancel: true });
  });

  it('refuses an off-origin target before creating a window', async () => {
    const f = fixture();
    await expect(f.service.captureUrl({ ...request, url: 'https://evil.example' }, { allowedOrigins: ['http://127.0.0.1:4312'] })).rejects.toMatchObject({ code: 'navigation-blocked' });
    expect(f.options).toBeUndefined();
  });

  it('destroys a hung window on abort', async () => {
    const f = fixture({ hang: true });
    const controller = new AbortController();
    const pending = f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'], signal: controller.signal });
    await vi.waitFor(() => expect(f.options).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(f.destroyed).toBe(true);
  });

  it('destroys a hung window at the fixed deadline', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ hang: true });
      const pending = f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] });
      const rejection = expect(pending).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(URL_CAPTURE_TIMEOUT_MS);
      await rejection;
      expect(f.destroyed).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('refuses an off-origin final URL and destroys the window', async () => {
    const f = fixture({ finalUrl: 'http://169.254.169.254/' });
    await expect(f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] })).rejects.toMatchObject({ code: 'navigation-blocked' });
    expect(f.destroyed).toBe(true);
  });

  it('C33: preserves a successful capture when cleanup outlasts the remaining render deadline', async () => {
    vi.useFakeTimers();
    let resets = 0;
    const f = fixture({
      captureDelayMs: URL_CAPTURE_TIMEOUT_MS - 10,
      clearStorage: async () => {
        if (++resets === 2) await new Promise(resolve => setTimeout(resolve, 20));
      },
    });
    try {
      // The PNG is ready just before the deadline; the second storage reset is cleanup.
      const captured = f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] }).then(
        value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }),
      );
      await vi.advanceTimersByTimeAsync(URL_CAPTURE_TIMEOUT_MS + 30);
      expect(await captured).toMatchObject({
        status: 'fulfilled', value: { png: Buffer.from('png'), finalUrl: request.url, capturedHeight: 8000 },
      });
      expect(f.destroyed).toBe(true);
      expect([...f.sessions.values()][0]).toEqual({ storage: 2, cache: 2, auth: 2, connections: 2 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      // Finish cleanup and return the process-wide partition lease even when the assertion fails.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('reuses at most two isolated partitions and clears storage, caches and connections for every capture', async () => {
    const f = fixture();
    for (let i = 0; i < 20; i++) {
      await f.service.captureUrl({ ...request, fullPage: false }, { allowedOrigins: ['http://127.0.0.1:4312'] });
      expect(f.options.webPreferences.partition).toMatch(/^jini-url-capture-[01]$/);
    }
    expect(f.sessions.size).toBeLessThanOrEqual(2);
    expect([...f.sessions.values()].reduce((sum, session) => sum + session.storage, 0)).toBe(40);
    for (const session of f.sessions.values()) {
      expect(session.cache).toBe(session.storage);
      expect(session.auth).toBe(session.storage);
      expect(session.connections).toBe(session.storage);
    }
  });

  it('caps PNG output and clears the failed capture session', async () => {
    const large = fixture({ png: Buffer.alloc(URL_CAPTURE_MAX_BYTES + 1) });
    await expect(large.service.captureUrl({ ...request, fullPage: false }, { allowedOrigins: ['http://127.0.0.1:4312'] })).rejects.toMatchObject({ code: 'load-failed' });
    expect(large.destroyed).toBe(true);
    expect([...large.sessions.values()][0]).toEqual({ storage: 2, cache: 2, auth: 2, connections: 2 });
  });

  it('keeps concurrent services exclusive and hands clean partitions to queued captures in FIFO order', async () => {
    const capturePool = createElectronUrlCapturePool({});
    const a = fixture({ hang: true }, { capturePool });
    const b = fixture({ hang: true }, { capturePool });
    const c = fixture({ hang: true }, { capturePool });
    const d = fixture({ hang: true }, { capturePool });
    const first = new AbortController();
    const second = new AbortController();
    const third = new AbortController();
    const fourth = new AbortController();
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    const aResult = expect(a.service.captureUrl(request, { ...options, signal: first.signal })).rejects.toMatchObject({ code: 'aborted' });
    const bResult = expect(b.service.captureUrl(request, { ...options, signal: second.signal })).rejects.toMatchObject({ code: 'aborted' });
    const cResult = expect(c.service.captureUrl(request, { ...options, signal: third.signal })).rejects.toMatchObject({ code: 'aborted' });
    const dResult = expect(d.service.captureUrl(request, { ...options, signal: fourth.signal })).rejects.toMatchObject({ code: 'aborted' });
    try {
      await vi.waitFor(() => expect(b.options).toBeDefined());
      expect(a.options.webPreferences.partition).not.toBe(b.options.webPreferences.partition);
      expect(c.options).toBeUndefined();
      expect(d.options).toBeUndefined();
      first.abort();
      await aResult;
      await vi.waitFor(() => expect(c.options).toBeDefined());
      expect(c.options.webPreferences.partition).toBe(a.options.webPreferences.partition);
      expect(d.options).toBeUndefined();
      second.abort();
      await bResult;
      await vi.waitFor(() => expect(d.options).toBeDefined());
      expect(d.options.webPreferences.partition).toBe(b.options.webPreferences.partition);
    } finally {
      first.abort(); second.abort(); third.abort(); fourth.abort();
      await Promise.all([aResult, bResult, cResult, dResult]);
    }
    expect([...a.sessions.values()][0]!.storage).toBe(2);
    expect([...b.sessions.values()][0]!.storage).toBe(2);
  });

  it('holds the partition until asynchronous cleanup finishes', async () => {
    const capturePool = createElectronUrlCapturePool({});
    let release!: () => void;
    let resets = 0;
    const cleanup = new Promise<void>(resolve => { release = resolve; });
    const a = fixture({ clearStorage: async () => { if (++resets === 2) await cleanup; } }, { capturePool });
    const b = fixture({ hang: true }, { capturePool });
    const c = fixture({}, { capturePool });
    const controller = new AbortController();
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    const pending = a.service.captureUrl(request, options);
    const aborted = expect(b.service.captureUrl(request, { ...options, signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
    try {
      await vi.waitFor(() => expect(resets).toBe(2));
      const queued = c.service.captureUrl(request, options);
      expect(c.options).toBeUndefined();
      release();
      await pending;
      await queued;
      expect(c.options.webPreferences.partition).toBe(a.options.webPreferences.partition);
    } finally {
      release(); controller.abort();
      await Promise.all([pending, aborted]);
    }
  });

  it('removes an aborted queued capture without blocking the next waiter or creating its window', async () => {
    const capturePool = createElectronUrlCapturePool({});
    const a = fixture({ hang: true }, { capturePool }), b = fixture({ hang: true }, { capturePool }), c = fixture({}, { capturePool }), d = fixture({}, { capturePool });
    const first = new AbortController(), second = new AbortController(), queued = new AbortController();
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    const aResult = expect(a.service.captureUrl(request, { ...options, signal: first.signal })).rejects.toMatchObject({ code: 'aborted' });
    const bResult = expect(b.service.captureUrl(request, { ...options, signal: second.signal })).rejects.toMatchObject({ code: 'aborted' });
    const cancelled = expect(c.service.captureUrl(request, { ...options, signal: queued.signal })).rejects.toMatchObject({ code: 'aborted' });
    const next = d.service.captureUrl(request, options);
    try {
      await vi.waitFor(() => expect(b.options).toBeDefined());
      queued.abort();
      await cancelled;
      expect(c.options).toBeUndefined();
      first.abort();
      await next;
      expect(d.options.webPreferences.partition).toBe(a.options.webPreferences.partition);
      expect(c.options).toBeUndefined();
    } finally {
      first.abort(); second.abort(); queued.abort();
      await Promise.all([aResult, bResult, cancelled, next]);
    }
  });

  it('times out in the queue without a window while both partitions are still resetting', async () => {
    const capturePool = createElectronUrlCapturePool({});
    vi.useFakeTimers();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const a = fixture({ clearStorage: async () => { await held; } }, { capturePool });
    const b = fixture({ clearStorage: async () => { await held; } }, { capturePool });
    const c = fixture({}, { capturePool });
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    const first = expect(a.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'timeout' });
    const second = expect(b.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'timeout' });
    try {
      await vi.advanceTimersByTimeAsync(1000);
      const queued = expect(c.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'timeout', message: `render timed out after ${URL_CAPTURE_TIMEOUT_MS}ms` });
      await vi.advanceTimersByTimeAsync(URL_CAPTURE_TIMEOUT_MS);
      await Promise.all([first, second, queued]);
      expect(c.options).toBeUndefined();
    } finally {
      release();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
    await c.service.captureUrl(request, options);
  });

  it('charges queued time to the same render deadline instead of starting a fresh one', async () => {
    const capturePool = createElectronUrlCapturePool({});
    vi.useFakeTimers();
    const a = fixture({ hang: true }, { capturePool }), b = fixture({ hang: true }, { capturePool }), c = fixture({ hang: true }, { capturePool });
    const controller = new AbortController();
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    const first = expect(a.service.captureUrl(request, { ...options, signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
    const second = expect(b.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'timeout' });
    const third = expect(c.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'timeout' });
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(c.options).toBeUndefined();
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(c.options).toBeDefined();
      await vi.advanceTimersByTimeAsync(URL_CAPTURE_TIMEOUT_MS - 10_000);
      await Promise.all([first, second, third]);
      expect(c.destroyed).toBe(true);
    } finally { controller.abort(); vi.useRealTimers(); }
  });

  it('preserves the capture when cleanup sticks, keeping that lease until cleanup settles', async () => {
    const capturePool = createElectronUrlCapturePool({});
    vi.useFakeTimers();
    let release!: () => void;
    const stuck = new Promise<void>(resolve => { release = resolve; });
    let resets = 0;
    const a = fixture({ clearStorage: async () => { if (++resets === 2) await stuck; } }, { capturePool });
    const c = fixture({}, { capturePool });
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    try {
      const captured = expect(a.service.captureUrl(request, options)).resolves.toMatchObject({
        png: Buffer.from('png'), finalUrl: request.url, capturedHeight: 8000,
      });
      await vi.advanceTimersByTimeAsync(URL_CAPTURE_TIMEOUT_MS);
      await captured;
    } finally { vi.useRealTimers(); }
    try {
      await c.service.captureUrl(request, options);
      expect(c.options.webPreferences.partition).not.toBe(a.options.webPreferences.partition);
    } finally { release(); }
    // Let the released cleanup return its lease before the next test.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect([...a.sessions.values()][0]).toEqual({ storage: 2, cache: 2, auth: 2, connections: 2 });
  });

  it('does not navigate when clearing previous storage fails, and allows a later clean capture', async () => {
    let clears = 0;
    const f = fixture({ clearStorage: async () => { if (++clears === 1) throw new Error('native details'); } });
    const options = { allowedOrigins: ['http://127.0.0.1:4312'] };
    await expect(f.service.captureUrl(request, options)).rejects.toMatchObject({ code: 'load-failed', message: 'native capture session cleanup failed' });
    expect(f.calls).not.toContain(`loadURL:${request.url}`);
    expect(f.destroyed).toBe(true);
    await f.service.captureUrl(request, options);
  });

  it('refuses capture before loading even a blank page when auth cleanup is unavailable', async () => {
    const f = fixture({ supportsAuthCleanup: false });
    await expect(f.service.captureUrl(request, { allowedOrigins: ['http://127.0.0.1:4312'] })).rejects.toMatchObject({
      name: 'RenderServiceError',
      code: 'not-implemented',
      message: 'native capture session cleanup unavailable',
    });
    expect(f.calls).toEqual([]);
    expect(f.destroyed).toBe(true);
  });

  it('rejects invalid size and wait requests', () => {
    for (const patch of [{ maxPageHeightPx: 8001 }, { settleMs: 5001 }, { viewport: { width: 1281, height: 800 } }]) {
      expect(() => readUrlCaptureRequest({ value: { ...request, ...patch } })).toThrow('invalid capture request');
    }
  });
});
