import { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolInputError } from '@jini-ai/core';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { installDesktopFatalBoundary } from '@jini-ai/desktop-host';
import { bindProcessFatalEvents } from '@jini-ai/platform/process';
import { createSystemClock } from '@jini-ai/platform/system';
import { createAppWindowRecovery } from '@jini-ai/desktop-host/electron/windows';
import {
  createElectronDesktopHost,
  createElectronUrlCapturePool,
  runDesktopIpc,
  type ElectronDesktopHostSurfaces,
} from '@jini-ai/desktop-host/electron';
import {
  grantNativeWorkingDirectory,
  isTrustedRendererFrame,
  normalizeSampleWorkingDirectory,
  resolveDesktopWorkingDirectory,
  resolveTrustedRendererUrl,
} from './security.js';
import {
  bindBrowserWindow,
  bindElectronApp,
  bindElectronDialog,
  bindElectronProtocol,
  bindElectronShell,
  toBrowserWindowOptions,
} from './electron-surfaces.js';
import { captureDesktopScreenshot } from './page-screenshot.js';

function writeIncident({ message }: { message: string }): void {
  writeSync(process.stderr.fd, `Jini Playground desktop: ${message}\n`);
}

const reporter = createErrorReporter({
  logger: { error: writeIncident, warn: writeIncident },
  ids: { newId: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }) },
  clock: createSystemClock(),
  catalog: createErrorCatalog({ sentences: [], scopes: [] }),
  versions: { app: 'unknown', jini: 'unknown' },
  observability: createNoopObservabilityPort({}),
});
const boundary = installDesktopFatalBoundary({
  bindFatalEvents: listeners => bindProcessFatalEvents({ events: process, ...listeners }),
  onFatal: fault => reporter.record({ ...fault, operation: 'process.fatal' }),
});
let shuttingDown = false;
const rendererUrl = resolveTrustedRendererUrl(
  process.env.JINI_PLAYGROUND_URL ?? 'http://127.0.0.1:4173/?shell=desktop',
).toString();
const rendererOrigin = new URL(rendererUrl).origin;
const daemonUrl = process.env.JINI_PLAYGROUND_DAEMON_URL ?? 'http://127.0.0.1:4317';
const grantSecret = process.env.JINI_PLAYGROUND_GRANT_SECRET;
const preloadPath = resolve(dirname(fileURLToPath(import.meta.url)), 'preload.cjs');
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const approvedDirectories = new Set<string>();
const sampleDirectories = new Set([
  resolve(repoRoot, 'examples/sample-projects/starter-site'),
  resolve(repoRoot, 'examples/sample-projects/bug-hunt'),
]);

const surfaces: ElectronDesktopHostSurfaces = {
  capturePool: createElectronUrlCapturePool({}),
  app: bindElectronApp({ app }),
  protocol: bindElectronProtocol({ protocol }),
  shell: bindElectronShell({ shell }),
  dialog: bindElectronDialog({ dialog }),
  createBrowserWindow: (_requiredArgs, optionalArgs) => {
    const options = toBrowserWindowOptions(optionalArgs);
    const window = new BrowserWindow({
      ...options,
      title: 'Jini Playground',
      minWidth: 840,
      minHeight: 620,
      backgroundColor: '#f4f2ed',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      webPreferences: {
        ...options.webPreferences,
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      try {
        if (new URL(url).origin === rendererOrigin) return;
      } catch {
        // Invalid navigation URLs are denied.
      }
      event.preventDefault();
    });
    const recovery = createAppWindowRecovery({ window, url: rendererUrl }, {
      reporter, recover: showWindowRecovery, isShuttingDown: () => shuttingDown,
    });
    return {
      ...bindBrowserWindow(window),
      loadURL: ({ url }) => url === rendererUrl ? recovery.load() : window.loadURL(url),
      show: () => { if (!window.isDestroyed()) window.show(); },
    };
  },
};

const host = createElectronDesktopHost(surfaces);
const ownsLock = host.ports.singleInstance.claim({
  onSecondInstance: () => host.ports.windowLifecycle.showMainWindow(),
});

async function showWindowRecovery({ window, errorId, retry }: {
  window: BrowserWindow; errorId: string; retry: () => void;
}): Promise<void> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'error', message: 'The playground window stopped loading or its renderer exited.',
    detail: `Reload the window to reconnect to the playground. Reference ${errorId}.`,
    buttons: ['Reload window', 'Close'], defaultId: 0, cancelId: 1,
  });
  if (response === 0) retry();
  else if (!window.isDestroyed()) window.close();
}

async function pickWorkingDirectory({ defaultPath }: { defaultPath: unknown }): Promise<string | null> {
  const selected = await host.ports.shell.openFolderDialog(
    {},
    typeof defaultPath === 'string' && defaultPath.length > 0
      ? { defaultPath: resolveDesktopWorkingDirectory(repoRoot, defaultPath) }
      : {},
  );
  if (!selected) return null;
  const granted = await grantNativeWorkingDirectory({ daemonUrl, secret: grantSecret, directory: selected });
  approvedDirectories.add(granted);
  app.addRecentDocument(granted);
  return granted;
}

function directoryExists({ path }: { path: unknown }): Promise<boolean> {
  if (typeof path !== 'string') return Promise.resolve(false);
  const normalizedSample = normalizeSampleWorkingDirectory(repoRoot, path);
  const candidate = normalizedSample ?? resolveDesktopWorkingDirectory(repoRoot, path);
  if (!sampleDirectories.has(candidate) && !approvedDirectories.has(candidate)) return Promise.resolve(false);
  return host.ports.shell.dirExists({ path: candidate });
}

function registerPageScreenshot(): void {
  ipcMain.handle('jini:capture-page-screenshot', (event, input: unknown) => {
    if (!isTrustedRendererFrame(event.senderFrame, rendererOrigin)) throw new ToolInputError({ message: 'Untrusted renderer IPC request' });
    return runDesktopIpc({
      work: () => captureDesktopScreenshot({ sender: event.sender, decode: data => nativeImage.createFromBuffer(data), input }),
      step: 'Capture desktop page', message: 'The desktop app could not capture the requested area. Try capturing the visible viewport.',
    }, { reporter });
  });
}

function registerRendererBridge(): void {
  function handle<T>({ channel, message, step, work }: {
    channel: string; message: string; step: string; work: (argument: unknown) => T;
  }): void {
    ipcMain.handle(channel, (event, argument: unknown) => {
      if (!isTrustedRendererFrame(event.senderFrame, rendererOrigin)) throw new Error('Untrusted renderer IPC request');
      return runDesktopIpc({ work: () => work(argument), step, message }, { reporter });
    });
  }
  handle({
    channel: 'jini:pick-working-directory', step: 'Pick working directory', work: defaultPath => pickWorkingDirectory({ defaultPath }),
    message: 'The playground could not open that working directory. Choose the folder again.',
  });
  handle({
    channel: 'jini:normalize-working-directory', step: 'Normalize working directory', work: path => normalizeSampleWorkingDirectory(repoRoot, path),
    message: 'The playground could not resolve that working directory. Choose a folder from the playground.',
  });
  handle({
    channel: 'jini:recent-directories', step: 'Read recent directories',
    work: async () => (await host.ports.shell.recentDirs()).filter(directory => approvedDirectories.has(resolve(directory))),
    message: 'The playground could not read recent directories. Open a folder to continue.',
  });
  handle({
    channel: 'jini:directory-exists', step: 'Check working directory', work: path => directoryExists({ path }),
    message: 'The playground could not check the working directory. Check that the folder is accessible.',
  });
}

async function openMainWindow(): Promise<void> {
  const current = host.ports.windowLifecycle.getMainWindow();
  if (current && !current.isDestroyed()) {
    host.ports.windowLifecycle.showMainWindow();
    return;
  }
  await host.ports.windowLifecycle.createWindow({ url: rendererUrl }, {
    width: 1320,
    height: 820,
    show: true,
  });
}

if (ownsLock) {
  app.whenReady().then(() => {
    registerRendererBridge();
    registerPageScreenshot();
    return openMainWindow();
  }).catch((error: unknown) => boundary.fatal({ error, step: 'Start the desktop playground' }));

  app.on('activate', () => {
    openMainWindow().catch((error: unknown) => boundary.fatal({ error, step: 'Open the desktop playground' }));
  });

  app.on('before-quit', () => { shuttingDown = true; });
  app.on('child-process-gone', (_event, details) => {
    if (shuttingDown || details.reason === 'clean-exit') return;
    // Electron emits renderer loss separately on webContents; that window owns its incident.
    reporter.record({ error: new Error('A native child process exited unexpectedly.'), step: 'Run desktop child process', operation: 'desktop.child' });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
