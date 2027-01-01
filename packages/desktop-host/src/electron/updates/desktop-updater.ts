/**
 * The desktop auto-updater lifecycle around one `AutoUpdateController`: start it when this launch may
 * run one, stop it when the host's automatic-updates preference turns it off, say whether the final
 * quit installs an update, and hand a manual "Check for updates" the same native updater. The
 * controller's own rules live in `auto-update-controller.ts`; this module owns only the lifecycle
 * state. The host injects eligibility, the preference read/write, the lazy native-updater load, the
 * controller factory, the "Update ready" prompt and a reporter (no copy or logging lives here); see
 * the electron/updates README section for wiring.
 */
import type { AutoUpdateController } from './auto-update-controller.js';

/** The slice of electron-updater's `autoUpdater` the lifecycle itself toggles. */
export interface DesktopNativeUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
}

/** The lifecycle's state: what an entry module would otherwise keep in four module variables. */
export interface DesktopUpdaterState<U extends DesktopNativeUpdater = DesktopNativeUpdater> {
  /** The auto-updater, or `null` when this launch does not run one (ineligible, or the preference is
   *  off). `before-quit` asks it whether the final quit installs an update. */
  controller: AutoUpdateController | null;
  native: U | null;
  starting: boolean;
  /** The version `controller` downloaded and prompted for; a manual check shows that prompt again. */
  readyVersion: string | null;
}

/** Lifecycle events the host turns into its own log lines. */
export interface DesktopUpdaterReporter {
  /** This launch runs no updater; `reason` is the host's `skipReason()`. */
  skipped: (args: { reason: string }) => void;
  /** A background start failed; it never fails the boot. */
  startFailed: (args: { error: unknown }) => void;
}

export interface DesktopUpdaterPorts<U extends DesktopNativeUpdater = DesktopNativeUpdater> {
  /** The persisted automatic-updates choice, read fresh each time. */
  automaticUpdates: () => boolean;
  saveAutomaticUpdates: (args: { enabled: boolean }) => void;
  /** The host's reason this launch runs no updater, or null. */
  skipReason: () => string | null;
  /** Resolves the native updater. Called only once the skip gate has passed, so an ineligible launch
   *  never reads it. */
  loadNativeUpdater: () => Promise<U>;
  /** No quit drain has begun. */
  quitIdle: () => boolean;
  /** Builds a controller bound to `updater`. Called once per start, so host inputs it reads (a data
   *  directory that may still move, for one) are read when a controller is created. */
  createController: (args: {
    updater: U;
    promptUpdateReady: (args: { version: string }) => Promise<boolean>;
  }) => AutoUpdateController;
  /** The host's "Update ready" prompt; resolves true for Restart. */
  promptUpdateReady: (args: { version: string }) => Promise<boolean>;
  reporter: DesktopUpdaterReporter;
}

export interface DesktopUpdater<U extends DesktopNativeUpdater = DesktopNativeUpdater> {
  state: DesktopUpdaterState<U>;
  start(): Promise<void>;
  startInBackground(): void;
  setAutomaticUpdates(args: { enabled: boolean }): void;
  finalQuitHeldForUpdate(): boolean;
  willQuit(): void;
  readyVersion(): string | null;
  loadUpdaterForCheck(): Promise<U>;
  showReadyPrompt(args: { version: string }): Promise<void>;
}

/** Nothing started yet. */
export function createDesktopUpdaterState<U extends DesktopNativeUpdater = DesktopNativeUpdater>(
  _requiredArgs = {}, _optionalArgs = {},
): DesktopUpdaterState<U> {
  return { controller: null, native: null, starting: false, readyVersion: null };
}

/**
 * Binds the updater lifecycle to injected preference, native-updater and controller ports.
 * @complexity O(1) per call beyond the injected ports.
 */
export function createDesktopUpdater<U extends DesktopNativeUpdater>({ ports }: { ports: DesktopUpdaterPorts<U> }, {
  state = createDesktopUpdaterState<U>(),
}: { state?: DesktopUpdaterState<U> } = {}): DesktopUpdater<U> {
  let startup: Promise<void> | null = null;
  const lifecycle = { ports, state };

  /** Starts the auto-updater unless this launch must not run one (the host's `skipReason`). */
  function start(): Promise<void> {
    if (startup) return startup;
    if (state.controller || !ports.automaticUpdates()) return Promise.resolve();
    state.starting = true;
    // A manual check must await the same lazy import and listener binding as background start.
    startup = loadController(lifecycle).finally(() => {
      state.starting = false;
      startup = null;
    });
    return startup;
  }

  // Not awaited: the updater's first check waits on its own timer, and a failure to load it must
  // never block or fail the boot.
  function startInBackground(): void {
    start().catch((error: unknown) => ports.reporter.startFailed({ error }));
  }

  return {
    state,
    start,
    startInBackground,
    /** Persist first: a failed write must leave the actual updater and the checkbox unchanged. */
    setAutomaticUpdates: ({ enabled }) => setAutomaticUpdates({ ...lifecycle, enabled, startInBackground }),
    finalQuitHeldForUpdate: () => finalQuitHeldForUpdate(lifecycle),
    // `will-quit`: removes this instance's presence record.
    willQuit: () => state.controller?.willQuit(),
    readyVersion: () => (state.controller ? state.readyVersion : null),
    loadUpdaterForCheck: () => loadUpdaterForCheck({ ...lifecycle, start }),
    async showReadyPrompt({ version }) {
      const controller = state.controller;
      if (!await ports.promptUpdateReady({ version })) return;
      if (controller !== state.controller) return;
      if (state.readyVersion !== null && state.readyVersion !== version) return;
      controller?.requestRestart();
    },
  };
}

interface LifecycleArgs<U extends DesktopNativeUpdater> {
  ports: DesktopUpdaterPorts<U>;
  state: DesktopUpdaterState<U>;
}

/** A manual check waits until the controller is listening before asking for the native updater. */
async function loadUpdaterForCheck<U extends DesktopNativeUpdater>({ ports, start, state }: LifecycleArgs<U> & {
  start: () => Promise<void>;
}): Promise<U> {
  if (ports.automaticUpdates()) await start();
  const updater = await ports.loadNativeUpdater();
  state.native ??= updater;
  return updater;
}

/** Final-quit policy runs after the host drain; OFF always prevents native installation. */
function finalQuitHeldForUpdate<U extends DesktopNativeUpdater>({ ports, state }: LifecycleArgs<U>): boolean {
  if (!ports.automaticUpdates()) {
    if (state.native) state.native.autoInstallOnAppQuit = false;
    return false;
  }
  return state.controller?.beforeFinalQuit() ?? false;
}

/** Persist before changing runtime state so a failed write leaves the updater running. */
function setAutomaticUpdates<U extends DesktopNativeUpdater>({ ports, state, enabled, startInBackground }: LifecycleArgs<U> & {
  enabled: boolean; startInBackground: () => void;
}): void {
  ports.saveAutomaticUpdates({ enabled });
  if (enabled) startInBackground();
  else {
    state.controller?.willQuit();
    state.controller = null;
    // A late download cannot prompt through a stopped controller or install on Windows quit.
    if (state.native) {
      state.native.autoDownload = false;
      state.native.autoInstallOnAppQuit = false;
    }
  }
}

async function loadController<U extends DesktopNativeUpdater>({ ports, state }: LifecycleArgs<U>): Promise<void> {
  const skip = ports.skipReason();
  if (skip !== null) {
    ports.reporter.skipped({ reason: skip });
    return;
  }
  const updater = await ports.loadNativeUpdater();
  // Recheck after the lazy load: the preference or quit drain may have changed while awaiting it.
  if (!ports.automaticUpdates() || !ports.quitIdle()) return;
  state.native = updater;
  state.readyVersion = null;
  state.controller = ports.createController({
    updater,
    promptUpdateReady: ({ version }) => {
      state.readyVersion = version;
      return ports.promptUpdateReady({ version });
    },
  });
  state.controller.start();
}
