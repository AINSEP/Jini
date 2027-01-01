import type { Clock } from '@jini-ai/core/primitives';
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import { describeErrorForLog } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { InstancePresencePort } from './instance-presence.js';
import { decideFinalQuit, decideRestartClick, electUpdaterOwner, shouldCheckNow, FIRST_CHECK_DELAY_MS, UPDATER_TICK_MS, UPDATE_CHECK_INTERVAL_MS, PRESENCE_STALE_MS } from './update-policy.js';

/** Native structural AppUpdater surface; framework methods keep their positional ABI.
 * Listener payloads retain their event-specific native types.
 */
export interface ElectronUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

/** Existing object-shaped updater ABI retained until hosts delete their compatibility glue. */
interface LegacyUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null>;
  quitAndInstall(requiredArgs: Record<string, never>, optionalArgs?: { isSilent?: boolean; isForceRunAfter?: boolean }): void;
  on(required: { event: 'update-downloaded'; listener: (args: { payload: { version: string } }) => void }): unknown;
  on(required: { event: 'error'; listener: (args: { payload: unknown }) => void }): unknown;
}
type UpdaterLike = ElectronUpdater | LegacyUpdaterLike;
type UpdaterRegistration =
  | [event: 'update-downloaded', listener: (info: { version: string }) => void]
  | [event: 'error', listener: (error: Error) => void];
export interface UpdateTimer { unref?: () => void }
export interface UpdateTimersPort {
  setTimeout({ callback, ms }: { callback: () => void; ms: number }): UpdateTimer;
  setInterval({ callback, ms }: { callback: () => void; ms: number }): UpdateTimer;
  clear({ timer }: { timer: UpdateTimer }): void;
}
export interface UpdateTiming {
  firstCheckDelayMs: number;
  tickMs: number;
  checkIntervalMs: number;
  staleMs: number;
  stageTimeoutMs: number;
}
/** Host-replaceable copy formatters let the host own its wording and branding. */
export interface UpdateMessages {
  downloaded: (args: { version: string }) => string;
  error: (args: { message: string }) => string;
  promptFailed: (args: { message: string }) => string;
  checkFailed: (args: { message: string }) => string;
  presenceWriteFailed: (args: { message: string }) => string;
  /** Optional, like `installTimedOut`: a host table without it gets the default copy. */
  installStarted?: (args: { version: string }) => string;
  installTimedOut?: (args: { version: string; ms: number }) => string;
}
export interface AutoUpdateControllerEffects {
  updater: UpdaterLike;
  platform: NodeJS.Platform;
  pid: number;
  presence: InstancePresencePort;
  /** Compatibility placement; new hosts supply these overrides in parameter two. */
  timers?: UpdateTimersPort;
  timing?: UpdateTiming;
  messages?: UpdateMessages;
  promptUpdateReady: (args: { version: string }) => Promise<boolean>;
  explainOthersOpen: (args: { count: number }) => void;
  quit: () => void;
  log: (args: { message: string; errorMessage?: string }) => void;
}
/** New hosts share a core Clock. The old callback is accepted until compatibility glue is removed. */
export type AutoUpdateControllerDeps = AutoUpdateControllerEffects & (
  | { clock: Clock; now?: never }
  | { now: () => number; clock?: never }
);
export interface AutoUpdateControllerOptions {
  /** Return a user-facing reason to defer this restart, or null to continue. */
  beforeRestart?: (args: { version: string }) => string | null;
  onWaiting?: (args: { version: string; reason: string }) => void;
  installPolicy?: 'on-quit' | 'click-only';
  timers?: UpdateTimersPort;
  timing?: Partial<UpdateTiming>;
  messages?: UpdateMessages;
  /** Receives the original failure and returns safe, redacted log copy. */
  describeErrorForLog?: (args: { error: unknown }) => string;
}

/** Default update copy is replaceable as a whole by the host. */
export const defaultUpdateMessages: Required<UpdateMessages> = {
  downloaded: ({ version }) => `auto-update: ${version} downloaded`,
  error: ({ message }) => `auto-update: ${message}`,
  promptFailed: ({ message }) => `auto-update: prompt failed: ${message}`,
  checkFailed: ({ message }) => `auto-update: check failed: ${message}`,
  presenceWriteFailed: ({ message }) => `auto-update: presence write failed: ${message}`,
  installStarted: ({ version }) => `auto-update: installing ${version}`,
  installTimedOut: ({ version, ms }) => `auto-update: ${version} did not install within ${ms}ms; quitting without it`,
};

/** Reference timings preserve boot/network contention and missed-heartbeat tolerance. */
export const defaultUpdateTiming: Readonly<UpdateTiming> = {
  firstCheckDelayMs: FIRST_CHECK_DELAY_MS,
  tickMs: UPDATER_TICK_MS,
  checkIntervalMs: UPDATE_CHECK_INTERVAL_MS,
  staleMs: PRESENCE_STALE_MS,
  // Bound the macOS wait for Squirrel's handoff; quit without the update after two minutes.
  stageTimeoutMs: 2 * 60 * 1000,
};

/** Node scheduling adapter owns its native handles; clear never casts a host-supplied timer. */
export function createNodeUpdateTimers(): UpdateTimersPort {
  const handles = new Map<UpdateTimer, ReturnType<typeof setTimeout>>();
  const remember = (handle: ReturnType<typeof setTimeout>): UpdateTimer => {
    handles.set(handle, handle);
    return handle;
  };
  return {
    setTimeout: ({ callback, ms }) => remember(setTimeout(callback, ms)),
    setInterval: ({ callback, ms }) => remember(setInterval(callback, ms)),
    clear({ timer }) {
      const handle = handles.get(timer);
      if (handle === undefined) return;
      clearTimeout(handle); handles.delete(timer);
    },
  };
}

/** Forward native methods and mutable configuration without importing electron-updater.
 * Both native event listener overloads retain their payload types and the updater receiver.
 */
export function createElectronUpdaterAdapter({ updater }: { updater: ElectronUpdater }, _options = {}): ElectronUpdater {
  return {
    get autoDownload() { return updater.autoDownload; },
    set autoDownload(value) { updater.autoDownload = value; },
    get autoInstallOnAppQuit() { return updater.autoInstallOnAppQuit; },
    set autoInstallOnAppQuit(value) { updater.autoInstallOnAppQuit = value; },
    get autoRunAppAfterInstall() { return updater.autoRunAppAfterInstall; },
    set autoRunAppAfterInstall(value) { updater.autoRunAppAfterInstall = value; },
    checkForUpdates: () => updater.checkForUpdates(),
    quitAndInstall: (isSilent, isForceRunAfter) => updater.quitAndInstall(isSilent, isForceRunAfter),
    on(...args: UpdaterRegistration) {
      if (args[0] === 'update-downloaded') return updater.on(args[0], args[1]);
      return updater.on(args[0], args[1]);
    },
  };
}

// EventEmitter.on has two parameters (or a rest tuple); the legacy object registration has one.
// This compatibility distinction can disappear after hosts remove the one-object ABI.
function isNativeUpdater(updater: UpdaterLike): updater is ElectronUpdater {
  return updater.on.length !== 1;
}

export interface AutoUpdateController {
  start(): void;
  tick(): void;
  requestRestart(): void;
  /** True holds the final quit while an installation takes over. Call after the shutdown drain. */
  beforeFinalQuit(): boolean;
  willQuit(): void;
}

interface UpdateState {
  started: boolean;
  stopped: boolean;
  lastCheckAt: number | null;
  checking: boolean;
  readyVersion: string | null;
  promptedVersion: string | null;
  restartRequested: boolean;
  installStarted: boolean;
}

/** Shared collaborators and mutable lifecycle state for the controller helpers below. */
interface UpdateCtx {
  readonly options: AutoUpdateControllerOptions;
  readonly deps: AutoUpdateControllerDeps;
  readonly now: () => number;
  readonly timers: UpdateTimersPort;
  readonly timing: Readonly<UpdateTiming>;
  readonly messages: UpdateMessages;
  readonly describeErrorForLog: NonNullable<AutoUpdateControllerOptions['describeErrorForLog']>;
  readonly startedAt: number;
  readonly handles: UpdateTimer[];
  readonly state: UpdateState;
}

function resolveUpdateErrorDescriber(
  describeForHost: AutoUpdateControllerOptions['describeErrorForLog'],
  { log }: Pick<AutoUpdateControllerDeps, 'log'>,
): UpdateCtx['describeErrorForLog'] {
  // The host's describer failing must not hide the update failure; report it, then describe by class.
  const observe = ({ error, step }: { error: unknown; step: string }) =>
    log({ message: `${step} failed: ${describeErrorForLog({ err: error })}` });
  return ({ error }) => {
    const description = describeForHost && orFallbackSync({
      work: () => describeForHost({ error }), fallback: undefined, step: 'Describe automatic update failure',
    }, { observe });
    return description ?? describeErrorForLog({ err: error });
  };
}

function logError({ ctx, build, error }: {
  ctx: UpdateCtx;
  build: (required: { message: string }) => string;
  error: unknown;
}): void {
  const { describeErrorForLog } = ctx;
  const detail = orFallbackSync({
    work: () => error instanceof Error ? sanitizeUntrustedText({ text: error.message }) : undefined,
    fallback: undefined, step: 'Format update detail',
  }, { observe: ({ step, error: cause }) => ctx.deps.log({ message: step + ' failed: ' + describeErrorForLog({ error: cause }) }) });
  ctx.deps.log({
    message: build({ message: describeErrorForLog({ error }) }),
    ...(detail ? { errorMessage: detail } : {}),
  });
}

/** Request a restart only before staging; a second quit could interrupt Squirrel's handoff.
 * @complexity O(n) live presence records; effects are explanation or a quit request.
 */
function requestRestart(ctx: UpdateCtx): void {
  const { state, deps } = ctx;
  if (state.stopped || state.installStarted) return;
  const count = otherInstances(ctx);
  const action = decideRestartClick({ updateReady: state.readyVersion !== null, otherInstances: count });
  if (action === 'others-open') deps.explainOthersOpen({ count });
  if (action !== 'restart' || state.readyVersion === null) return;
  const version = state.readyVersion;
  const reason = ctx.options.beforeRestart?.({ version });
  if (reason != null) {
    ctx.options.onWaiting?.({ version, reason });
    return;
  }
  state.restartRequested = true; deps.quit();
}

function onDownloaded({ ctx, info }: { ctx: UpdateCtx; info: { version: string } }): void {
  const { state, deps, messages } = ctx;
  if (state.stopped) return;
  state.readyVersion = info.version;
  deps.log({ message: messages.downloaded({ version: info.version }) });
  if (ctx.options.installPolicy === 'click-only') return;
  if (state.promptedVersion === info.version) return;
  state.promptedVersion = info.version;
  // Promise wrapping catches a prompt that throws synchronously as well as a rejection.
  Promise.resolve().then(() => deps.promptUpdateReady({ version: info.version })).then(
    restart => { if (restart && !state.stopped && state.readyVersion === info.version) requestRestart(ctx); },
    error => logError({ ctx, build: messages.promptFailed, error }),
  );
}

function onUpdaterError({ ctx, error }: { ctx: UpdateCtx; error: unknown }): void {
  if (ctx.state.stopped) return;
  logError({ ctx, build: ctx.messages.error, error });
  // A failed Squirrel handoff must release the held quit rather than leave the app hanging.
  if (ctx.state.installStarted) ctx.deps.quit();
}

function registerUpdaterListeners(ctx: UpdateCtx): void {
  const { updater } = ctx.deps;
  if (isNativeUpdater(updater)) {
    updater.on('update-downloaded', (info: { version: string }) => onDownloaded({ ctx, info }));
    updater.on('error', (error: unknown) => onUpdaterError({ ctx, error }));
  } else {
    updater.on({ event: 'update-downloaded', listener: ({ payload }) => onDownloaded({ ctx, info: payload }) });
    updater.on({ event: 'error', listener: ({ payload }) => onUpdaterError({ ctx, error: payload }) });
  }
}

function otherInstances({ deps }: UpdateCtx): number { return deps.presence.readLive().filter(record => record.pid !== deps.pid).length; }
function heartbeat(ctx: UpdateCtx): void {
  const { deps } = ctx;
  try { deps.presence.write({ record: { pid: deps.pid, startedAt: ctx.startedAt, heartbeatAt: ctx.now() } }); }
  catch (error) { logError({ ctx, build: ctx.messages.presenceWriteFailed, error }); }
}
function check(ctx: UpdateCtx): void {
  const { state } = ctx;
  state.lastCheckAt = ctx.now(); state.checking = true;
  let result: ReturnType<UpdaterLike['checkForUpdates']>;
  try { result = ctx.deps.updater.checkForUpdates(); }
  catch (error) { state.checking = false; logError({ ctx, build: ctx.messages.checkFailed, error }); return; }
  result.then(value => value?.downloadPromise ?? null)
    .catch(error => logError({ ctx, build: ctx.messages.checkFailed, error }))
    .finally(() => { state.checking = false; });
}
function tick(ctx: UpdateCtx): void {
  const { state, deps } = ctx;
  if (state.stopped) return;
  heartbeat(ctx);
  const time = ctx.now();
  const isOwner = electUpdaterOwner({ instances: deps.presence.readLive(), now: time, staleMs: ctx.timing.staleMs }) === deps.pid;
  if (shouldCheckNow({ isOwner, lastCheckAt: state.lastCheckAt, now: time, busy: state.checking || state.readyVersion !== null, intervalMs: ctx.timing.checkIntervalMs })) check(ctx);
}
/** Hand off installation with native flags; false lets the current quit proceed on a sync failure.
 * Logs the handoff, a fired fallback and failures; only a failure cancels the fallback. @complexity O(1).
 */
function startInstall({ ctx, silent, relaunch }: { ctx: UpdateCtx; silent: boolean; relaunch: boolean }): boolean {
  const { deps, handles, timers } = ctx;
  const { updater } = deps;
  ctx.state.installStarted = true;
  updater.autoRunAppAfterInstall = relaunch;
  // Both callers require a downloaded update, so the version is set.
  const version = ctx.state.readyVersion!;
  const ms = ctx.timing.stageTimeoutMs;
  const quitWithoutUpdate = (): void => {
    if (ctx.state.stopped) return;
    deps.log({ message: ctx.messages.installTimedOut?.({ version, ms }) ?? defaultUpdateMessages.installTimedOut({ version, ms }) });
    deps.quit();
  };
  // Arm before the handoff so a synchronous failure cannot leave the held quit hanging.
  const fallback = timers.setTimeout({ callback: quitWithoutUpdate, ms });
  fallback.unref?.(); handles.push(fallback);
  deps.log({ message: ctx.messages.installStarted?.({ version }) ?? defaultUpdateMessages.installStarted({ version }) });
  try {
    if (isNativeUpdater(updater)) updater.quitAndInstall(silent, relaunch);
    else updater.quitAndInstall({}, { isSilent: silent, isForceRunAfter: relaunch });
  }
  catch (error) {
    timers.clear({ timer: fallback });
    handles.splice(handles.indexOf(fallback), 1);
    logError({ ctx, build: ctx.messages.error, error });
    return false;
  }
  return true;
}
function startController(ctx: UpdateCtx): void {
  const { state, timers, timing, handles } = ctx;
  if (state.started || state.stopped) return;
  // Advertise presence immediately so siblings see us, while delaying the first update check.
  state.started = true; heartbeat(ctx);
  const first = timers.setTimeout({ callback: () => tick(ctx), ms: timing.firstCheckDelayMs });
  const every = timers.setInterval({ callback: () => tick(ctx), ms: timing.tickMs });
  first.unref?.(); every.unref?.(); handles.push(first, every);
}
function beforeFinalQuit(ctx: UpdateCtx): boolean {
  const { state, deps } = ctx;
  if (state.stopped) return false;
  const action = decideFinalQuit({ platform: deps.platform, updateReady: state.readyVersion !== null,
    otherInstances: state.readyVersion !== null && !state.installStarted ? otherInstances(ctx) : 0,
    installPolicy: ctx.options.installPolicy ?? "on-quit", restartRequested: state.restartRequested, installStarted: state.installStarted });
  if (deps.platform === 'win32' && !state.installStarted) deps.updater.autoInstallOnAppQuit = action === 'install-on-quit';
  if (action === 'stage-then-quit') return startInstall({ ctx, silent: false, relaunch: false });
  if (action === 'install-and-relaunch') return startInstall({ ctx, silent: true, relaunch: true });
  return false;
}
function willQuit(ctx: UpdateCtx): void {
  if (ctx.state.stopped) return;
  ctx.state.stopped = true;
  for (const handle of ctx.handles) ctx.timers.clear({ timer: handle });
  ctx.deps.presence.remove({ pid: ctx.deps.pid });
}

/** Coordinates quiet downloads and last-instance installs through injected effects.
 * No single-instance lock is acquired. Construction registers updater listeners but starts no timers.
 * @complexity O(1) construction; O(n) live records per tick or final quit.
 */
export function createAutoUpdateController(deps: AutoUpdateControllerDeps, options: AutoUpdateControllerOptions = {}): AutoUpdateController {
  const clock: Clock = deps.clock !== undefined ? deps.clock : { nowMs: deps.now };
  const now = () => clock.nowMs();
  const ctx: UpdateCtx = {
    deps, now, options,
    timers: options.timers ?? deps.timers ?? createNodeUpdateTimers(),
    timing: { ...defaultUpdateTiming, ...deps.timing, ...options.timing },
    messages: options.messages ?? deps.messages ?? defaultUpdateMessages,
    describeErrorForLog: resolveUpdateErrorDescriber(options.describeErrorForLog, deps),
    startedAt: now(),
    handles: [],
    state: { started: false, stopped: false, lastCheckAt: null, checking: false, readyVersion: null, promptedVersion: null, restartRequested: false, installStarted: false },
  };
  deps.updater.autoDownload = true;
  // Windows registers its quit handler only if this is true at download time; final-quit policy
  // later decides whether to allow installation. macOS must withhold Squirrel until the final quit.
  deps.updater.autoInstallOnAppQuit = options.installPolicy !== 'click-only' && deps.platform === 'win32';
  registerUpdaterListeners(ctx);
  return {
    start: () => startController(ctx),
    tick: () => tick(ctx),
    requestRestart: () => requestRestart(ctx),
    beforeFinalQuit: () => beforeFinalQuit(ctx),
    willQuit: () => willQuit(ctx),
  };
}
