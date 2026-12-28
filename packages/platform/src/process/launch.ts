import { ChildProcess, spawn, type SpawnOptions, type StdioOptions } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCommandInvocation } from "../command.js";
import { readProcessEnvironment } from "../windows-system-tools.js";
import { register, stopLaunchedChild, type StopOptions } from "./registry.js";
import { killWindowsTree, listDescendantPids, signalPids, type TreeStopOptions } from "./tree.js";

export interface ChildSpec {
  command: string;
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio?: StdioOptions;
  windowsVerbatimArguments?: boolean | undefined;
}

export interface LaunchOptions extends TreeStopOptions {
  detached?: "user";
  /** Use a sibling guard when the caller must receive native CLI spawn errors and the original pid. */
  wrapper?: boolean | "sibling" | "none";
  /** Absolute path to a Node supervisor script shipped outside the host bundle. */
  supervisorPath?: string | undefined;
  spawn?: (spec: { command: string; args: readonly string[] }, options: SpawnOptions) => ChildProcess;
}

export interface LaunchedChild {
  readonly child: ChildProcess;
  readonly pid: number | undefined;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>;
  stop(options?: StopOptions): Promise<void>;
}

export class SupervisorStartupError extends Error {
  readonly code = "SUPERVISOR_STARTUP_FAILED";

  constructor(readonly supervisorPath: string, detail: string, cause?: unknown) {
    super(`Process supervisor at "${supervisorPath}" failed to start: ${detail}`, { cause });
    this.name = "SupervisorStartupError";
  }
}

function supervisorDependencyError(path: string, cause: unknown): SupervisorStartupError {
  return new SupervisorStartupError(path, "Install tsx to run the default process supervisor from TypeScript source.", cause);
}

function supervisorPath(): string {
  return fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./supervisor.ts" : "./supervisor.js", import.meta.url));
}

function supervisorArgs(path: string, args: string[], useSource: boolean): string[] {
  // Only the default script in a source checkout needs tsx. An explicit path is a Node entry point.
  if (!useSource || !path.endsWith(".ts")) return [path, ...args];
  try {
    const resolveLoader = createRequire(path)(join(dirname(path), "supervisor-source.cjs")) as () => string;
    return ["--import", pathToFileURL(resolveLoader()).href, path, ...args];
  } catch (cause) {
    throw supervisorDependencyError(path, cause);
  }
}

function withChannel(stdio: StdioOptions = "pipe"): StdioOptions {
  const streams = typeof stdio === "string" ? [stdio, stdio, stdio] : [...stdio];
  while (streams.length < 3) streams.push("pipe");
  if (!streams.includes("ipc")) streams.push("ipc");
  return streams;
}

function watchSibling(guard: ChildProcess, path: string, force: () => void): () => void {
  let ready = false;
  let disarmed = false;
  let spawnError: Error | undefined;
  guard.on("message", message => { ready ||= message === "ready"; });
  guard.on("error", error => { spawnError = error; });
  guard.once("close", (code, signal) => {
    // Report a startup failure even if the CLI itself was short-lived.
    if (!ready) {
      process.emitWarning(new SupervisorStartupError(path,
        spawnError?.message ?? `exited before reporting ready (code ${code}, signal ${signal})`, spawnError));
      return;
    }
    // A completed launch no longer owns the target PID. It may already have been recycled.
    if (disarmed) return;
    try { force(); } catch (error) { process.emitWarning(String(error)); }
  });
  return () => {
    disarmed = true;
    if (guard.connected) guard.send("done");
  };
}

function startSibling(pid: number, force: () => void, options: LaunchOptions, env = readProcessEnvironment()): (() => void) | undefined {
  const path = options.supervisorPath ?? supervisorPath();
  try {
    const guard = spawn(process.execPath, supervisorArgs(path, ["guard", String(pid)], options.supervisorPath === undefined), {
      detached: true, windowsHide: true, stdio: ["ignore", "ignore", "inherit", "ipc"],
      env: { SystemRoot: env.SystemRoot, ELECTRON_RUN_AS_NODE: "1" },
    });
    return watchSibling(guard, path, force);
  } catch (error) {
    // The CLI has already spawned. Preserve its native PID and report the guard failure independently.
    process.emitWarning(error instanceof SupervisorStartupError ? error : new SupervisorStartupError(path, String(error), error));
    return undefined;
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0, options: LaunchOptions): boolean {
  try { return (options.signalProcess ?? process.kill)(-pid, signal); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function stillRunning(pid: number): boolean {
  try { return process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Stop the entire group even if its leader exits before the grace period ends. */
function manageGroup(child: ChildProcess, pid: number, options: LaunchOptions, native: boolean): () => void {
  const windows = (options.platform ?? process.platform) === "win32";
  // Descendants that left the group. Remembered because they reparent once the leader exits.
  const escaped = new Set<number>();
  const signalTree = (signal: NodeJS.Signals): boolean => {
    // Only a real child has a real tree. An injected test port's pid may belong to someone else.
    if (native) for (const found of listDescendantPids({ pid })) escaped.add(found);
    const delivered = signalGroup(pid, signal, options);
    signalPids({ pids: escaped, signal });
    return delivered;
  };
  const force = () => {
    if (windows) killWindowsTree(pid, options.execFileSync);
    else signalTree("SIGKILL");
  };
  const disarm = native && options.wrapper === "sibling" ? startSibling(pid, force, options) : undefined;
  let stopping: Promise<void> | undefined;
  let finish: (() => void) | undefined;
  function stop({ graceMs = 2000 }: StopOptions = {}): Promise<void> {
    return stopping ??= new Promise<void>((resolve, reject) => {
      if (windows) { force(); resolve(); return; }
      if (!signalTree("SIGTERM") && !escaped.size) { resolve(); return; }
      const timer = setTimeout(() => {
        try { force(); resolve(); } catch (error) { reject(error); }
      }, graceMs);
      finish = () => {
        if (signalGroup(pid, 0, options) || [...escaped].some(stillRunning)) return;
        clearTimeout(timer);
        resolve();
      };
    });
  }
  const unregister = register(child, { stop, force });
  return () => {
    // Exit of the leader alone doesn't prove that descendants have released the group.
    try {
      if (finish) finish();
      else if (!windows && signalGroup(pid, 0, options)) void stop();
    } catch (error) { process.emitWarning(String(error)); }
    const release = () => { unregister(); disarm?.(); };
    if (stopping) void stopping.then(release, error => { release(); process.emitWarning(String(error)); });
    else release();
  };
}

function resolveCommandInvocation(spec: ChildSpec, env: NodeJS.ProcessEnv) {
  return spec.windowsVerbatimArguments === undefined
    ? createCommandInvocation({ command: spec.command, args: [...(spec.args ?? [])], env: spec.env ?? env })
    : { command: spec.command, args: [...(spec.args ?? [])], windowsVerbatimArguments: spec.windowsVerbatimArguments };
}

function childSpawnOptions(
  spec: ChildSpec,
  options: LaunchOptions,
  env: NodeJS.ProcessEnv,
  { user, windowsVerbatimArguments }: { user: boolean; windowsVerbatimArguments: boolean | undefined },
): SpawnOptions {
  // The sibling owns its IPC channel. An explicit opt-out gives the CLI no channel.
  const channel = !user && options.wrapper !== "sibling" && options.wrapper !== "none";
  return {
    cwd: spec.cwd, detached: user || (options.platform ?? process.platform) !== "win32",
    env: channel ? { ...(spec.env ?? env), JINI_WATCH_PARENT: "1" } : spec.env,
    stdio: channel ? withChannel(spec.stdio) : spec.stdio ?? (user ? "ignore" : "pipe"),
    windowsVerbatimArguments,
  };
}

function spawnCommand(spec: ChildSpec, options: LaunchOptions, env = readProcessEnvironment()): ChildProcess {
  const user = options.detached === "user";
  const wrapped = !user && options.wrapper === true;
  const invocation = resolveCommandInvocation(spec, env);
  const verbatim = spec.windowsVerbatimArguments ?? invocation.windowsVerbatimArguments;
  const command = wrapped ? process.execPath : invocation.command;
  const args = wrapped ? supervisorArgs(options.supervisorPath ?? supervisorPath(), [verbatim ? "verbatim" : "wrap", invocation.command, ...invocation.args], options.supervisorPath === undefined) : invocation.args;
  const settings = childSpawnOptions(spec, options, env, { user, windowsVerbatimArguments: wrapped ? false : verbatim });
  return options.spawn ? options.spawn({ command, args }, settings) : spawn(command, args, settings);
}

function isNativeChild(child: ChildProcess): boolean {
  // Never apply native signals to arbitrary synthetic PIDs returned by an injected port.
  return child instanceof ChildProcess && !!child.spawnfile;
}

/** Synchronous spawn: listeners may be installed before the first Node error microtask.
 * The shared launcher can supervise the group without replacing the agent's argv, pid or streams.
 */
export function launchChild(spec: ChildSpec, options: LaunchOptions = {}): LaunchedChild {
  const child = spawnCommand(spec, options);
  const { pid } = child;
  const user = options.detached === "user";
  if (user) child.unref();
  const native = isNativeChild(child);
  const killPort = (options.platform ?? process.platform) === "win32" ? options.execFileSync : options.signalProcess;
  const managed = !user && pid !== undefined && pid > 1 && (native || killPort !== undefined);
  const release = managed ? manageGroup(child, pid, options, native) : undefined;
  let done = false;
  const exited: LaunchedChild["exited"] = new Promise(resolve => {
    const settle = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
      if (done) return;
      done = true;
      // A completed child can be collected even when a caller never requests cancellation.
      release?.();
      resolve(error ? { code, signal, error } : { code, signal });
    };
    child.once("exit", settle);
    child.once("close", settle);
    child.once("error", error => { if (!child.pid) settle(null, null, error); });
  });
  return { child, pid, exited, async stop(input) {
    if (user) {
      if (!done && pid !== undefined) child.kill("SIGTERM");
      return;
    }
    await stopLaunchedChild({ child }, input);
  } };
}
