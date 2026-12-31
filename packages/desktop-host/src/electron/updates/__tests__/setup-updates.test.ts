import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createUpdatePreload, createUpdateRow } from '../../../app-version/index.js';
import { setupDesktopUpdates, type CheckableUpdater } from '../index.js';
import type { SenderEvent } from '../../preload/trusted-sender.js';

function fixture(supported = true, source?: { selectFeed(): Promise<boolean> }) {
  const handlers = new Map<string, (event: SenderEvent) => unknown>();
  const mainFrame = { url: 'app://settings' };
  const messages = new EventEmitter();
  const webContents = { mainFrame, send: (channel: string, data: unknown) => messages.emit(channel, {}, data) };
  const event = { sender: webContents, senderFrame: mainFrame };
  const native = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true, autoRunAppAfterInstall: false,
    checkForUpdates: vi.fn<CheckableUpdater['checkForUpdates']>(async () => ({ isUpdateAvailable: false })),
    quitAndInstall: vi.fn(), downloadUpdate: vi.fn(async () => {}),
  });
  const quit = vi.fn();
  const beforeRestart = vi.fn((): string | null => null);
  const main = setupDesktopUpdates({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
    window: () => ({ webContents, isDestroyed: () => false }), isAllowedUrl: ({ url }) => url === 'app://settings',
    updater: supported ? native : null,
    host: {
      platform: 'win32', pid: 1, log: vi.fn(), quit,
      presence: { readLive: () => [{ pid: 1, startedAt: 0, heartbeatAt: Date.now() }], write: vi.fn(), remove: vi.fn() },
    },
    othersOpen: () => 'Close other windows', describeFailure: ({ error }) => (error as Error).message,
  }, { beforeRestart, ...(source && { source }) });
  const updater = createUpdatePreload({ ipcRenderer: {
    invoke: async channel => handlers.get(channel)!(event),
    on: messages.on.bind(messages), removeListener: messages.removeListener.bind(messages),
  } });
  const row = createUpdateRow({ updater });
  return { row, native, main, beforeRestart, quit, messages, handlers, event };
}

it('delivers scheduled progress, retains a deferred download and installs only after drain', async () => {
  vi.useFakeTimers();
  try {
    const { row, native, main, beforeRestart, quit } = fixture();
    const version = '2.0.0';
    native.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version }, downloadPromise: Promise.resolve() });
    await vi.advanceTimersByTimeAsync(30_000);
    native.emit('download-progress', { percent: 42 });
    expect(row.getSnapshot()).toEqual({ state: 'downloading', version, percent: 42 });
    native.emit('update-downloaded', { version });
    expect(row.getSnapshot()).toEqual({ state: 'ready', version });
    beforeRestart.mockReturnValueOnce('Job running');
    await row.install();
    expect(row.getSnapshot()).toEqual({ state: 'waiting', version, reason: 'Job running' });
    expect(quit).not.toHaveBeenCalled();
    await row.install();
    expect(quit).toHaveBeenCalledOnce();
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    expect(main.beforeFinalQuit()).toBe(true);
    expect(native.quitAndInstall).toHaveBeenCalledOnce();
    main.willQuit();
  } finally { vi.useRealTimers(); }
});

it('shares checks and reports check and manual download failures', async () => {
  const { row, native, main } = fixture();
  native.checkForUpdates.mockRejectedValueOnce(new Error('Feed unavailable'));
  const check = row.check();
  expect(row.getSnapshot().state).toBe('checking');
  await Promise.all([check, row.check()]);
  expect(native.checkForUpdates).toHaveBeenCalledOnce();
  expect(row.getSnapshot()).toEqual({ state: 'failed', reason: 'Feed unavailable' });
  await row.check();
  expect(row.getSnapshot().state).toBe('up-to-date');
  native.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '3' } });
  await row.check();
  expect(row.getSnapshot()).toEqual({ state: 'available', version: '3' });
  native.downloadUpdate.mockRejectedValueOnce(new Error('Disk full'));
  await row.download();
  expect(row.getSnapshot()).toEqual({ state: 'failed', reason: 'Disk full' });
  main.willQuit();
});

it('does not start unsupported builds or accept subframe calls', async () => {
  const { row, native, main, event } = fixture(false);
  await new Promise(resolve => setImmediate(resolve));
  expect(row.getSnapshot().state).toBe('unsupported');
  expect(createUpdateRow({ updater: undefined }).getSnapshot().state).toBe('unsupported');
  event.senderFrame = { ...event.senderFrame };
  await row.check();
  expect(row.getSnapshot().state).toBe('failed');
  expect(native.checkForUpdates).not.toHaveBeenCalled();
  main.willQuit();
});

it('releases renderer, IPC and native listeners on shutdown', () => {
  const { row, native, main, messages, handlers } = fixture();
  row.dispose();
  main.willQuit();
  expect(messages.eventNames()).toEqual([]);
  expect(handlers.size).toBe(0);
  expect(native.eventNames()).toEqual([]);
});

it('never falls through to a previously configured feed on a miss or lookup failure', async () => {
  const selectFeed = vi.fn(async () => false).mockRejectedValueOnce(new Error('Release list offline'));
  const { row, main, native } = fixture(true, { selectFeed });
  await row.check();
  expect(row.getSnapshot()).toEqual({ state: 'failed', reason: 'Release list offline' });
  await row.check();
  expect(row.getSnapshot()).toEqual({ state: 'up-to-date' });
  expect(native.checkForUpdates).not.toHaveBeenCalled();
  main.willQuit();
});

it('treats unrelated controls on a directly supplied host updater as unsupported', () => {
  const updater = { controls: { theme: 'dark' }, checkAvailability: async () => ({ available: true }) };
  const row = createUpdateRow({ updater });
  expect(row.getSnapshot().state).toBe('unsupported');
  row.dispose();
});

it('describes a rejected update IPC call without storing transport details', async () => {
  const updater = createUpdatePreload({ ipcRenderer: {
    invoke: async () => { throw new Error('transport detail'); },
    on: vi.fn(), removeListener: vi.fn(),
  } });
  const row = createUpdateRow({ updater });
  await row.check();
  expect(row.getSnapshot().state).toBe('failed');
  expect(JSON.stringify(row.getSnapshot())).not.toContain('transport detail');
  row.dispose();
});
