import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { desktopUpdateControls } from './core/update-controls.js';
import { createStore } from './core/store.js';
import { createPreloadSubscriber, type PreloadIpcHandler } from './core/preload-subscriber.js';
import type { DesktopUpdateControls, DesktopUpdateState, JiniHostUpdaterNamespace } from './bridge.js';

export const channels = {
  read: 'jini:updates:read', changed: 'jini:updates:changed',
  check: 'jini:updates:check', download: 'jini:updates:download', install: 'jini:updates:install',
} as const;

interface Renderer {
  invoke(channel: string): Promise<unknown>;
  on(channel: string, handler: PreloadIpcHandler): unknown;
  removeListener(channel: string, handler: PreloadIpcHandler): unknown;
}

/** Bind fixed channels in preload. Only the updater namespace crosses context isolation. */
export function createUpdatePreload({ ipcRenderer }: { ipcRenderer: Renderer }, _optional = {}) {
  const subscribe = createPreloadSubscriber({ ipcRenderer: {
    on: ({ channel, handler }) => ipcRenderer.on(channel, handler),
    removeListener: ({ channel, handler }) => ipcRenderer.removeListener(channel, handler),
  } });
  const controls: DesktopUpdateControls = {
    read: async () => await ipcRenderer.invoke(channels.read) as DesktopUpdateState,
    subscribe: listener => subscribe({ channel: channels.changed, listener }),
    async check() { await ipcRenderer.invoke(channels.check); },
    async download() { await ipcRenderer.invoke(channels.download); },
    async install() { await ipcRenderer.invoke(channels.install); },
  };
  return {
    controls,
    async checkAvailability() { return { available: (await controls.read()).state !== 'unsupported' }; },
  };
}

/** Renderer store. Subscribe before reading so a late initial response cannot replace newer progress. */
export function createUpdateRow({ updater }: { updater: JiniHostUpdaterNamespace | undefined }, _optional = {}) {
  const controls = desktopUpdateControls({ updater });
  const store = createStore<DesktopUpdateState>({ initial: { state: controls ? 'idle' : 'unsupported' } });
  let revision = 0;
  let disposed = false;
  const receive = (snapshot: DesktopUpdateState) => {
    if (disposed) return;
    revision++;
    store.set(snapshot);
  };
  const unsubscribe = controls?.subscribe(receive);
  async function run(action: keyof Omit<DesktopUpdateControls, 'subscribe'>) {
    if (!controls || disposed) return;
    const start = revision;
    try {
      const result = await controls[action]();
      if (result && start === revision) receive(result);
    } catch (error) {
      if (start === revision) receive({ state: 'failed', reason: describeErrorForLog({ err: error }) });
    }
  }
  void run('read');
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe,
    check: () => run('check'), download: () => run('download'), install: () => run('install'),
    dispose() { disposed = true; unsubscribe?.(); },
  };
}
