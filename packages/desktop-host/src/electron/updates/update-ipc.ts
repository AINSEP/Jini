import { channels } from '../../update-bridge.js';
import type { DesktopUpdateState } from '../../bridge.js';
import { isTrustedSender, type SenderEvent } from '../preload/trusted-sender.js';

export interface UpdateIpc {
  ipcMain: {
    handle(channel: string, listener: (event: SenderEvent) => unknown): void;
    removeHandler(channel: string): void;
  };
  window(): {
    isDestroyed(): boolean;
    webContents: {
      mainFrame: { url: string };
      send(channel: string, payload: DesktopUpdateState): void;
    };
  } | null;
  isAllowedUrl(args: { url: string }): boolean;
}

interface Actions {
  read(): DesktopUpdateState;
  check(): Promise<void>;
  install(): void;
  download(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export function bindUpdateIpc({ ipcMain, window, isAllowedUrl }: UpdateIpc, actions: Actions) {
  const methods = ['read', 'check', 'download', 'install'] as const;
  for (const method of methods) {
    ipcMain.handle(channels[method], event => {
      if (!isTrustedSender({ event, window: window(), isAllowedUrl })) throw new Error('Unexpected update request');
      return actions[method]();
    });
  }
  const off = actions.subscribe(() => {
    const target = window();
    if (!target || target.isDestroyed()) return;
    const contents = target.webContents;
    if (isAllowedUrl({ url: contents.mainFrame.url })) contents.send(channels.changed, actions.read());
  });
  return () => {
    off();
    for (const method of methods) ipcMain.removeHandler(channels[method]);
  };
}
