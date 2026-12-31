import type { DesktopReleaseSource } from './release-source.js';
import { createStore } from '../../app-version/store.js';
import type { DesktopUpdateState } from '../../bridge.js';
import { createAutoUpdateController, createElectronUpdaterAdapter, type ElectronUpdater,
  type AutoUpdateControllerOptions, type AutoUpdateControllerDeps } from './auto-update-controller.js';
import type { CheckableUpdater } from './update-check-now.js';
import { bindUpdateIpc, type UpdateIpc } from './update-ipc.js';

type NativeListener = ((info: { version: string }) => void) | ((error: Error) => void) | ((info: { percent: number }) => void);

export type SettingsUpdater = ElectronUpdater & CheckableUpdater & {
  downloadUpdate(): Promise<unknown>;
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown;
  on(event: 'update-available', listener: (info: { version: string }) => void): unknown;
  removeListener(event: string, listener: NativeListener): unknown;
};

export interface DesktopUpdateSetup extends UpdateIpc {
  /** Null for an unsupported build. */
  updater: SettingsUpdater | null;
  host: Pick<AutoUpdateControllerDeps, 'platform' | 'pid' | 'presence' | 'log' | 'quit'>;
  /** User-facing diagnostics are separate from the controller's redacted logs. */
  describeFailure(args: { error: unknown }): string;
  othersOpen(args: { count: number }): string;
}

type Snapshot = DesktopUpdateState;
type Store = ReturnType<typeof createStore<Snapshot>>;
type CheckResult = Awaited<ReturnType<CheckableUpdater['checkForUpdates']>>;

function reportResult(store: Store, result: CheckResult) {
  const current = store.getSnapshot();
  if (current.state !== 'checking' && current.state !== 'available') return;
  const version = result?.updateInfo?.version;
  if (!version || !result?.isUpdateAvailable) {
    if (current.state === 'checking') store.set({ state: 'up-to-date' });
    return;
  }
  if (result.downloadPromise) store.set({ state: 'downloading', version, percent: 0 });
  else store.set({ state: 'available', version });
}

function observeNative(updater: SettingsUpdater, store: Store, fail: (error: unknown) => void) {
  function progress({ percent }: { percent: number }) {
    const current = store.getSnapshot();
    if (current.state !== 'available' && current.state !== 'downloading') return;
    store.set({ state: 'downloading', version: current.version, percent: Math.min(100, Math.max(0, percent)) });
  }
  const available = ({ version }: { version: string }) => store.set({ state: 'available', version });
  const ready = ({ version }: { version: string }) => store.set({ state: 'ready', version });
  updater.on('update-available', available);
  updater.on('download-progress', progress);
  updater.on('update-downloaded', ready);
  updater.on('error', fail);
  return () => {
    updater.removeListener('update-available', available);
    updater.removeListener('download-progress', progress);
    updater.removeListener('update-downloaded', ready);
    updater.removeListener('error', fail);
  };
}

/** Manual and scheduled checks share the native download and the same in-flight guard. */
function transfers(updater: SettingsUpdater, store: Store, fail: (error: unknown) => void, source?: DesktopReleaseSource) {
  let pending: Promise<void> | undefined;
  function run(work: () => Promise<void>) {
    pending ??= work().catch(fail).finally(() => { pending = undefined; });
    return pending;
  }
  async function check() {
    const current = store.getSnapshot();
    if ('version' in current && current.state !== 'available') return;
    await run(async () => {
      store.set({ state: 'checking' });
      if (source && !await source.selectFeed()) {
        store.set({ state: 'up-to-date' });
        return;
      }
      const native: CheckableUpdater = updater;
      const result = await native.checkForUpdates();
      reportResult(store, result);
      await result?.downloadPromise;
    });
  }
  async function download() {
    const current = store.getSnapshot();
    if (current.state !== 'available') return;
    await run(async () => {
      store.set({ state: 'downloading', version: current.version, percent: 0 });
      await updater.downloadUpdate();
    });
  }
  return { check, download };
}

type Options = Pick<AutoUpdateControllerOptions, 'beforeRestart' | 'timers' | 'timing' | 'describeErrorForLog'> & { source?: DesktopReleaseSource };

function start(input: DesktopUpdateSetup, updater: SettingsUpdater, store: Store, options: Options) {
  const fail = (error: unknown) => store.set({ state: 'failed', reason: input.describeFailure({ error }) });
  const onWaiting = ({ version, reason }: { version: string; reason: string }) =>
    store.set({ state: 'waiting', version, reason });
  const { check, download } = transfers(updater, store, fail, options.source);
  const adapter = createElectronUpdaterAdapter({ updater });
  const cleanup: Array<() => void> = [];
  const register = adapter.on;
  adapter.on = (...args: Parameters<ElectronUpdater['on']> | ['update-downloaded', (info: { version: string }) => void]) => {
    cleanup.push(() => updater.removeListener(args[0], args[1]));
    if (args[0] === 'error') return register(args[0], args[1]);
    return register(args[0], args[1]);
  };
  adapter.checkForUpdates = async () => { await check(); return null; };
  const controller = createAutoUpdateController({
    ...input.host, updater: adapter, now: Date.now, promptUpdateReady: async () => false,
    explainOthersOpen(args) {
      const current = store.getSnapshot();
      if ('version' in current) onWaiting({ version: current.version, reason: input.othersOpen(args) });
    },
  }, {
    ...options, installPolicy: 'click-only',
    onWaiting,
  });
  const detach = observeNative(updater, store, fail);
  function install() {
    const current = store.getSnapshot();
    if (current.state !== 'ready' && current.state !== 'waiting') return;
    store.set({ state: 'installing', version: current.version });
    try { controller.requestRestart(); }
    catch (error) { onWaiting({ version: current.version, reason: input.describeFailure({ error }) }); }
  }
  controller.start();
  return {
    check, download, install,
    beforeFinalQuit: controller.beforeFinalQuit,
    stop() { detach(); controller.willQuit(); for (const remove of cleanup) remove(); },
  };
}

/** Install once before opening the window. The host calls beforeFinalQuit after its normal drain. */
export function setupDesktopUpdates(input: DesktopUpdateSetup, options: Options = {}) {
  const store = createStore<Snapshot>({ initial: { state: input.updater ? 'idle' : 'unsupported' } });
  const active = input.updater && start(input, input.updater, store, options);
  const unbind = bindUpdateIpc(input, {
    read: store.getSnapshot, subscribe: store.subscribe,
    check: async () => active?.check(), download: async () => active?.download(),
    install: () => active?.install(),
  });
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe,
    beforeFinalQuit: () => active?.beforeFinalQuit() ?? false,
    willQuit() { unbind(); active?.stop(); },
  };
}
