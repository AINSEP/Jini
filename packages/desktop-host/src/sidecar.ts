/**
 * Generalized from OD `apps/packaged/src/sidecars.ts`'s spawn/discover/
 * shutdown mechanics (`startPackagedSidecars`/`waitForStatus`/
 * `closeManagedChild`) — NOT a lift of that file, which is ~620 lines deep
 * in OD's own two-sidecar (daemon+web) model, `@open-design/sidecar-proto`'s
 * JSON-IPC wire format, PostHog/telemetry env forwarding, and legacy-data
 * migration timeouts. None of that is generic. What C7 actually names
 * ("sidecar launch/discovery... shutdown, crash recovery") is: spawn a
 * child process with output captured to a log file, poll a
 * caller-supplied readiness probe until it reports ready — racing the
 * child's own exit so a sidecar that crashes at startup fails fast instead
 * of hanging out the full timeout — then, on shutdown, ask the child to
 * stop gracefully with a caller-supplied request (or SIGTERM by default) and fall back to a signal
 * kill if it doesn't exit in time. This file rebuilds exactly that,
 * transport-agnostic (the probe/shutdown-request functions are the
 * caller's business, not a specific IPC wire format this package invents).
 */
import type { NodeIpcPeer } from '@jini-ai/sidecar/supervisor/node';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFile, mkdir, open, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export interface SidecarProcessHandle {
  readonly pid: number | undefined;
  onExit({ listener }: { listener: (args: { code: number | null; signal: NodeJS.Signals | null }) => void }): void;
  kill(requiredArgs: Record<string, never>, optionalArgs?: { signal?: NodeJS.Signals }): boolean;
}

export interface SidecarLaunchOptions {
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  logPath?: string;
}

export interface SidecarReadyOptions<T> {
  probe: () => Promise<T>;
  isReady: (args: { status: T }) => boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface SidecarShutdownOptions {
  requestShutdown?: () => Promise<void>;
  gracefulTimeoutMs?: number;
}

export interface SidecarHandle {
  readonly process: SidecarProcessHandle;
  readonly logPath: string | null;
  waitUntilReady<T>(requiredArgs: Pick<SidecarReadyOptions<T>, 'probe' | 'isReady'>, optionalArgs?: Omit<SidecarReadyOptions<T>, 'probe' | 'isReady'>): Promise<T>;
  shutdown(requiredArgs: Record<string, never>, options?: SidecarShutdownOptions): Promise<void>;
}

export interface SidecarLauncherPort {
  launch(requiredArgs: Pick<SidecarLaunchOptions, 'command'>, optionalArgs?: Omit<SidecarLaunchOptions, 'command'>): Promise<SidecarHandle>;
}

const DEFAULT_READY_TIMEOUT_MS = 35_000;
const DEFAULT_POLL_INTERVAL_MS = 150;
const DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 5_000;

async function waitForProcessExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

async function waitUntilReady<T>(
  child: ChildProcess,
  logPath: string | null,
  options: SidecarReadyOptions<T>,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let lastError: unknown;
  const exitError = (code: number | null, signal: NodeJS.Signals | null) => new Error(
    `sidecar exited before reporting ready (code=${code}, signal=${signal ?? 'none'})${
      logPath == null ? '' : `; see ${logPath} for details`
    }`,
  );
  const timeoutError = () => {
    const detail = lastError instanceof Error ? ` (${lastError.message})` : '';
    return new Error(`timed out waiting for sidecar to become ready${detail}`);
  };
  if (child.exitCode !== null || child.signalCode !== null) throw exitError(child.exitCode, child.signalCode);
  if (timeoutMs <= 0) throw timeoutError();

  const { exited, deadline, timer, onExit } = createReadyWaiters(child, timeoutMs, { exitError, timeoutError });
  let stopped = false;
  const controller = new AbortController();
  const poll = async (): Promise<T> => {
    while (!stopped) {
      try {
        const status = await options.probe();
        if (!stopped && options.isReady({ status })) return status;
      } catch (error) {
        lastError = error;
      }
      if (!stopped) await sleep(pollIntervalMs, undefined, { signal: controller.signal });
    }
    throw timeoutError();
  };

  try {
    // Race the whole polling task, including a probe or sleep that has not settled yet.
    return await Promise.race([exited, deadline, poll()]);
  } finally {
    stopped = true;
    controller.abort();
    clearTimeout(timer);
    child.off('exit', onExit);
  }
}

function createReadyWaiters(child: ChildProcess, timeoutMs: number, { exitError, timeoutError }: {
  exitError: (code: number | null, signal: NodeJS.Signals | null) => Error;
  timeoutError: () => Error;
}) {
  let onExit!: (code: number | null, signal: NodeJS.Signals | null) => void;
  const exited = new Promise<never>((_resolve, reject) => {
    onExit = (code, signal) => reject(exitError(code, signal));
    child.once('exit', onExit);
  });
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(timeoutError()), timeoutMs);
  });
  return { exited, deadline, timer, onExit };
}

/** Use the host's shutdown request or SIGTERM, then bound the wait before SIGKILL. */
async function shutdownChild({ child }: { child: ChildProcess }, options: SidecarShutdownOptions = {}): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (options.requestShutdown != null) {
    try {
      await options.requestShutdown();
    } catch {
      // Fall through to process-level termination below.
    }
  } else {
    child.kill('SIGTERM');
  }
  const gracefulTimeoutMs = options.gracefulTimeoutMs ?? DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT_MS;
  if (await waitForProcessExit(child, gracefulTimeoutMs)) return;
  child.kill('SIGKILL');
  await waitForProcessExit(child, gracefulTimeoutMs);
}

async function openLogHandle(logPath: string | undefined): Promise<FileHandle | null> {
  if (logPath == null) return null;
  await mkdir(dirname(logPath), { recursive: true });
  return await open(logPath, 'a');
}

type SidecarExit = { code: number | null; signal: NodeJS.Signals | null };

export interface SidecarIpcOptions<T> extends SidecarLaunchOptions {
  /** Validate a message and return the ready value, or undefined to keep waiting. */
  parseReady: (message: unknown) => T | undefined;
  readyTimeoutMs?: number;
  inheritStderr?: boolean;
}

export interface SidecarIpcHandle<T> extends SidecarHandle {
  /** Pass to createNodeIpcChannel. Shutdown disconnects the peer and rejects outstanding requests. */
  readonly peer?: NodeIpcPeer;
  readonly ready: Promise<T>;
  readonly isRunning: boolean;
  /** Settles when the child has stopped and its IPC channel has closed. */
  readonly closed: Promise<SidecarExit>;
}

function waitForIpcReady<T>(child: ChildProcess, { parseReady, readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS }: SidecarIpcOptions<T>): Promise<T> {
  let accept!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => { accept = resolve; fail = reject; });
  const exited = () => fail(new Error('Sidecar exited before reporting IPC readiness'));
  const message = (value: unknown) => {
    try {
      const ready = parseReady(value);
      // Children may send unrelated messages before the actual handoff.
      if (ready !== undefined) accept(ready);
    } catch (error) {
      fail(error);
    }
  };
  const timer = setTimeout(() => fail(new Error('Timed out waiting for sidecar IPC readiness')), readyTimeoutMs);
  child.on('message', message);
  child.once('exit', exited);
  child.once('error', fail);
  return promise.finally(() => {
    clearTimeout(timer);
    child.off('message', message);
    child.off('exit', exited);
    child.off('error', fail);
  });
}

function awaitSpawn(child: ChildProcess): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
}

function buildSidecarHandle(child: ChildProcess, options: SidecarLaunchOptions, logHandle: FileHandle | null): SidecarHandle {
  return {
    process: {
      pid: child.pid,
      onExit({ listener }) {
        child.on('exit', (code, signal) => listener({ code, signal }));
      },
      kill(_requiredArgs, { signal } = {}) {
        return child.kill(signal);
      },
    },
    logPath: options.logPath ?? null,
    waitUntilReady: (requiredArgs, optionalArgs = {}) => waitUntilReady(child, options.logPath ?? null, { ...optionalArgs, ...requiredArgs }),
    async shutdown(_requiredArgs, shutdownOptions) {
      try {
        await shutdownChild({ child }, shutdownOptions);
      } finally {
        await logHandle?.close().catch(() => undefined);
      }
    },
  };
}

function requestIpcShutdown(child: ChildProcess): Promise<void> {
  // A child can close IPC itself while remaining alive. Fall back to the normal graceful signal.
  if (child.connected) child.disconnect();
  else child.kill('SIGTERM');
  return Promise.resolve();
}

function waitForIpcClose(child: ChildProcess): Promise<SidecarExit> {
  return new Promise(resolve => {
    let disconnected = false;
    let exit: SidecarExit | undefined;
    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      child.off('close', onClose);
      child.off('exit', onExit);
      child.off('disconnect', onDisconnect);
      resolve({ code, signal });
    };
    const finish = () => {
      // On Node 24 a parent-initiated disconnect can suppress 'close'. There
      // are no parent-owned stdio pipes in this launch mode, so both events
      // together also establish that the process and its channel are closed.
      if (disconnected && exit) onClose(exit.code, exit.signal);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      exit = { code, signal };
      finish();
    };
    const onDisconnect = () => {
      disconnected = true;
      finish();
    };
    child.once('close', onClose);
    child.once('exit', onExit);
    child.once('disconnect', onDisconnect);
  });
}

function startIpcSidecar<T>(options: SidecarIpcOptions<T>, logHandle: FileHandle | null) {
  const output = logHandle?.fd ?? 'ignore';
  const child = spawn(options.command, options.args ?? [], {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ['ignore', output, options.inheritStderr ? 'inherit' : output, 'ipc'],
  });
  const closed = waitForIpcClose(child);
  const ready = waitForIpcReady(child, options);
  // The public ready promise may reject before launch or before the host starts awaiting it.
  void ready.catch(() => undefined);
  const handle = buildSidecarHandle(child, options, logHandle);
  let stopping: Promise<void> | undefined;
  const ipcHandle: Required<SidecarIpcHandle<T>> = {
    ...handle, ready, closed, peer: child,
    get isRunning() {
      return child.exitCode === null && child.signalCode === null;
    },
    shutdown(required, shutdownOptions = {}) {
      stopping ??= handle.shutdown(required, {
        requestShutdown: () => requestIpcShutdown(child),
        ...shutdownOptions,
      });
      return stopping;
    },
  };
  return { child, ipcHandle };
}

export function createNodeSidecarLauncher(_requiredArgs: Record<string, never>): SidecarLauncherPort & {
  launchIpc<T>(options: SidecarIpcOptions<T>): Promise<Required<SidecarIpcHandle<T>>>;
} {
  return {
    async launch(requiredArgs, optionalArgs = {}) {
      const options = { ...optionalArgs, ...requiredArgs };
      const logHandle = await openLogHandle(options.logPath);
      try {
        const child = spawn(options.command, options.args ?? [], {
          cwd: options.cwd,
          env: options.env,
          stdio: ['ignore', logHandle?.fd ?? 'ignore', logHandle?.fd ?? 'ignore'],
        });
        await awaitSpawn(child);
        return buildSidecarHandle(child, options, logHandle);
      } catch (error) {
        await logHandle?.close().catch(() => undefined);
        throw error;
      }
    },
    async launchIpc<T>(options: SidecarIpcOptions<T>) {
      const logHandle = await openLogHandle(options.logPath);
      try {
        const { child, ipcHandle } = startIpcSidecar(options, logHandle);
        await awaitSpawn(child);
        return ipcHandle;
      } catch (error) {
        await logHandle?.close().catch(() => undefined);
        throw error;
      }
    },
  };
}

export async function appendSidecarLifecycleLog({ logPath, message }: { logPath: string; message: string }): Promise<void> {
  await mkdir(dirname(logPath), { recursive: true });
  await appendFile(logPath, `${message}\n`, 'utf8').catch(() => undefined);
}
