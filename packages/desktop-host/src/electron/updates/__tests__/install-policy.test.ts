import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createAutoUpdateController, type AutoUpdateControllerOptions } from '../index.js';

function setup(platform: NodeJS.Platform, options: AutoUpdateControllerOptions = {}) {
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: false, autoInstallOnAppQuit: true, autoRunAppAfterInstall: false,
    checkForUpdates: vi.fn(async () => null), quitAndInstall: vi.fn(),
  });
  const quit = vi.fn();
  const promptUpdateReady = vi.fn(async () => true);
  const controller = createAutoUpdateController({
    updater, platform, pid: 1, now: () => 0, quit, promptUpdateReady,
    presence: { readLive: () => [{ pid: 1, startedAt: 0, heartbeatAt: 0 }], write: vi.fn(), remove: vi.fn() },
    explainOthersOpen: vi.fn(), log: vi.fn(),
  }, { installPolicy: 'click-only', ...options });
  return { updater, controller, quit, promptUpdateReady };
}

it.each(['win32', 'darwin'] as const)('downloads but requires an install click on %s', async platform => {
  const { updater, controller, quit, promptUpdateReady } = setup(platform);
  controller.tick();
  expect(updater.checkForUpdates).toHaveBeenCalledOnce();
  expect(updater.autoDownload).toBe(true);
  expect(updater.autoInstallOnAppQuit).toBe(false);
  updater.emit('update-downloaded', { version: '2' });
  await new Promise(resolve => setImmediate(resolve));
  expect(promptUpdateReady).not.toHaveBeenCalled();
  expect(controller.beforeFinalQuit()).toBe(false);
  expect(updater.autoInstallOnAppQuit).toBe(false);
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
  controller.requestRestart();
  expect(quit).toHaveBeenCalledOnce();
  expect(controller.beforeFinalQuit()).toBe(true);
  expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  controller.willQuit();
});

it('keeps the download for a retry after the host defers restart', () => {
  const beforeRestart = vi.fn((): string | null => null).mockReturnValueOnce('Saving work');
  const onWaiting = vi.fn();
  const { updater, controller, quit } = setup('win32', { beforeRestart, onWaiting });
  updater.emit('update-downloaded', { version: '2' });
  controller.requestRestart();
  expect(quit).not.toHaveBeenCalled();
  expect(onWaiting).toHaveBeenCalledWith({ version: '2', reason: 'Saving work' });
  controller.requestRestart();
  expect(beforeRestart).toHaveBeenCalledTimes(2);
  expect(quit).toHaveBeenCalledOnce();
  controller.willQuit();
});
