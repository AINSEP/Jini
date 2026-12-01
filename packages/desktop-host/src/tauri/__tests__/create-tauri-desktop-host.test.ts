import { describe, expect, it } from 'vitest';
import { createTauriDesktopHost } from '../create-tauri-desktop-host.js';
import { NotImplementedError } from '../not-implemented.js';
import {
  createFakeTauriDialogApi,
  createFakeTauriFsApi,
  createFakeTauriSidecarCommandApi,
  createFakeTauriSingleInstanceApi,
  createFakeTauriWindowFactory,
} from '../testing.js';

function fakeSurfaces() {
  const { factory } = createFakeTauriWindowFactory({});
  return {
    singleInstance: createFakeTauriSingleInstanceApi({}),
    createWindow: factory,
    sidecarCommands: createFakeTauriSidecarCommandApi({}),
    fs: createFakeTauriFsApi({}),
    dialog: createFakeTauriDialogApi({}),
  };
}

describe('createTauriDesktopHost', () => {
  it('composes the same DesktopHostPorts shape the Electron host does, from fake Tauri surfaces', () => {
    const host = createTauriDesktopHost(fakeSurfaces());

    expect(host.backend).toBe('tauri');
    expect(host.ports.singleInstance.claim).toBeTypeOf('function');
    expect(host.ports.windowLifecycle.createWindow).toBeTypeOf('function');
    expect(host.ports.sidecarLauncher.launch).toBeTypeOf('function');
    expect(host.ports.shell.dirExists).toBeTypeOf('function');
    expect(host.ports.shell.recentDirs).toBeTypeOf('function');
    expect(host.ports.shell.openFolderDialog).toBeTypeOf('function');
  });

  it('the narrow-slice ports actually work end to end', async () => {
    const host = createTauriDesktopHost(fakeSurfaces());
    expect(host.ports.singleInstance.claim({ onSecondInstance: () => {} })).toBe(true);
    const window = await host.ports.windowLifecycle.createWindow({ url: 'https://example.test/' });
    expect(window.isDestroyed()).toBe(false);
  });

  it('shell.recentDirs reports the unsupported native capability', async () => {
    const host = createTauriDesktopHost(fakeSurfaces());
    await expect(host.ports.shell.recentDirs()).rejects.toBeInstanceOf(NotImplementedError);
  });
});
