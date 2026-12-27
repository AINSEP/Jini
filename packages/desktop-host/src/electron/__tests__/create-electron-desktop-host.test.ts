import { describe, expect, it, vi } from 'vitest';
import { createElectronDesktopHost } from '../create-electron-desktop-host.js';
import { createElectronUrlCapturePool } from '../electron-url-capture.js';
import type { createElectronRenderService } from '../electron-render-service.js';
import {
  createFakeBrowserWindowFactory,
  createFakeElectronApp,
  createFakeElectronDialog,
  createFakeElectronProtocol,
  createFakeElectronShell,
} from '../testing.js';

function fakeSurfaces() {
  const { factory } = createFakeBrowserWindowFactory({});
  return {
    capturePool: createElectronUrlCapturePool({}),
    app: createFakeElectronApp({}),
    createBrowserWindow: factory,
    protocol: createFakeElectronProtocol({}),
    shell: createFakeElectronShell({}),
    dialog: createFakeElectronDialog({}),
  };
}

describe('createElectronDesktopHost', () => {
  it('composes all DesktopHostPorts from fake Electron surfaces', () => {
    const host = createElectronDesktopHost(fakeSurfaces());

    expect(host.backend).toBe('electron');
    expect(host.ports.singleInstance.claim).toBeTypeOf('function');
    expect(host.ports.windowLifecycle.createWindow).toBeTypeOf('function');
    expect(host.ports.protocolHandler.registerSchemeProxy).toBeTypeOf('function');
    expect(host.ports.sidecarLauncher.launch).toBeTypeOf('function');
    expect(host.ports.renderService.renderToPdf).toBeTypeOf('function');
    expect(host.ports.renderService.capture).toBeTypeOf('function');
    expect(host.ports.renderService.exportArtifact).toBeTypeOf('function');
    expect(host.ports.shell.openExternal).toBeTypeOf('function');
    expect(host.ports.shell.openPath).toBeTypeOf('function');
    expect(host.ports.shell.dirExists).toBeTypeOf('function');
    expect(host.ports.shell.recentDirs).toBeTypeOf('function');
    expect(host.ports.shell.openFolderDialog).toBeTypeOf('function');
  });

  it('saves the storage of the windows it opened when the app quits', async () => {
    const surfaces = fakeSurfaces();
    const flushStorageData = vi.fn();
    let willQuit: (() => void) | undefined;
    const host = createElectronDesktopHost({
      ...surfaces,
      app: { ...surfaces.app, onWillQuit: ({ listener }) => { willQuit = listener; } },
      createBrowserWindow: (required, options) => {
        const window = surfaces.createBrowserWindow(required, options);
        window.webContents.session.flushStorageData = flushStorageData;
        return window;
      },
    });
    await host.ports.windowLifecycle.createWindow({ url: 'https://site.example/' });

    willQuit?.();

    expect(flushStorageData).toHaveBeenCalledTimes(1);
  });

  it('runs beforeClose for its own windows and beforeQuit on before-quit', async () => {
    const surfaces = fakeSurfaces();
    let beforeQuitEvent: ((event: { preventDefault(): void }) => void) | undefined;
    let close: ((event: { preventDefault(): void }) => void) | undefined;
    const quit = vi.fn();
    const beforeClose = vi.fn(async () => {});
    const beforeQuit = vi.fn(async () => {});
    const host = createElectronDesktopHost({
      ...surfaces,
      app: { ...surfaces.app, quit, onBeforeQuit: ({ listener }) => { beforeQuitEvent = listener; }, onBeforeQuitForUpdate: () => {} },
      createBrowserWindow: (required, options) => ({
        ...surfaces.createBrowserWindow(required, options),
        onClose: ({ listener }) => { close = listener; },
      }),
    }, { beforeClose, beforeQuit });
    await host.ports.windowLifecycle.createWindow({ url: 'https://site.example/' });
    const preventDefault = vi.fn();

    beforeQuitEvent?.({ preventDefault });
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());

    expect(close).toBeDefined();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(beforeClose).toHaveBeenCalledTimes(1);
    expect(beforeQuit).toHaveBeenCalledTimes(1);
  });

  it('records renderer and helper exits and detaches the process observers on quit', () => {
    const surfaces = fakeSurfaces();
    const exits = { renderer: vi.fn(), helper: vi.fn() };
    const unbind = vi.fn();
    const record = vi.fn();
    let willQuit: (() => void) | undefined;

    createElectronDesktopHost({
      ...surfaces,
      app: { ...surfaces.app, onWillQuit: ({ listener }) => { willQuit = listener; } },
    }, {
      processCrashes: {
        appVersion: '1.2.3',
        signals: { record },
        bind: listeners => {
          exits.renderer.mockImplementation(listeners.renderer);
          exits.helper.mockImplementation(listeners.helper);
          return unbind;
        },
      },
    });
    exits.renderer({ reason: 'crashed', exitCode: 1 });
    exits.helper({ reason: 'oom', exitCode: 2 });
    exits.helper({ reason: 'clean-exit', exitCode: 0 });
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: 'process_crash', role: 'renderer', reason: 'crashed', exitCode: 1, appVersion: '1.2.3',
    }));
    expect(record).toHaveBeenNthCalledWith(2, expect.objectContaining({
      kind: 'process_crash', role: 'electron-helper', reason: 'oom', exitCode: 2, appVersion: '1.2.3',
    }));
    willQuit?.();
    expect(unbind).toHaveBeenCalledOnce();
  });

  it('accepts port overrides', () => {
    const customSidecarLauncher = {
      launch: async () => {
        throw new Error('unused');
      },
    };
    const host = createElectronDesktopHost(fakeSurfaces(), { sidecarLauncher: customSidecarLauncher });
    expect(host.ports.sidecarLauncher).toBe(customSidecarLauncher);
  });

  it('shares the supplied FIFO across hosts before creating a capture window', async () => {
    const capturePool = createElectronUrlCapturePool({});
    const deadline = Date.now() + 60_000;
    const slots = [await capturePool.acquire({ deadline }), await capturePool.acquire({ deadline })];
    const createBrowserWindow = vi.fn(() => { throw new Error('native window unavailable'); });
    const createService = () => createElectronDesktopHost({ ...fakeSurfaces(), createBrowserWindow, capturePool })
      .ports.renderService as ReturnType<typeof createElectronRenderService>;
    const request = { url: 'https://site.example/', viewport: { width: 800, height: 600 }, fullPage: false, maxPageHeightPx: 2000, settleMs: 0 };
    const options = { allowedOrigins: ['https://site.example'] };
    const first = expect(createService().captureUrl(request, options)).rejects.toMatchObject({ code: 'load-failed' });
    const second = expect(createService().captureUrl(request, options)).rejects.toMatchObject({ code: 'load-failed' });
    try {
      // Both service calls have reached the pool, but both host leases are still held.
      await Promise.resolve();
      expect(createBrowserWindow).not.toHaveBeenCalled();
    } finally {
      for (const slot of slots) capturePool.release({ slot });
      await Promise.all([first, second]);
    }
    expect(createBrowserWindow).toHaveBeenCalledTimes(2);
  });
});
