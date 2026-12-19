import { ChildProcess, spawn, type SpawnOptions, type StdioOptions } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCommandInvocation } from "../command.js";
import { readProcessEnvironment } from "../windows-system-tools.js";
import { register, stopLaunchedChild, type StopOptions } from "./registry.js";
import { killWindowsTree, type TreeStopOptions } from "./tree.js";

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
  wrapper?: boolean | "sibling";
  spawn?: (spec: { command: string; args: readonly string[] }, options: SpawnOptions) => ChildProcess;
}

export interface LaunchedChild {
  readonly child: ChildProcess;
  readonly pid: number | undefined;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>;
  stop(options?: StopOptions): Promise<void>;
}

function supervisorArgs(args: string[]): string[] {
  // Source checkouts run through tsx. Published packages use only Node.
  if (import.meta.url.endsWith(".ts")) {
    return ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, fileURLToPath(new URL("./supervisor.ts", import.meta.url)), ...args];
  }
  return [fileURLToPath(new URL("./supervisor.js", import.meta.url)), ...args];
}

function withChannel(stdio: StdioOptions = "pipe"): StdioOptions {
  const streams = typeof stdio === "string" ? [stdio, stdio, stdio] : [...stdio];
  while (streams.length < 3) streams.push("pipe");
  if (!streams.includes("ipc")) streams.push("ipc");
  return streams;
}

function startSibling(pid: number, force: () => void, env = readProcessEnvironment()): () => void {
  const guard = spawn(process.execPath, supervisorArgs(["guard", String(pid)]), {
    detached: true, windowsHide: true, stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { SystemRoot: env.SystemRoot, ELECTRON_RUN_AS_NODE: "1" },
  });
  let armed = true;
  guard.on("error", error => process.emitWarning(error));
  guard.once("close", () => {
    if (armed) {
      try { force(); } catch (error) { process.emitWarning(String(error)); }
    }
  });
  return () => {
    armed = false;
    if (guard.connected) guard.send("done");
  };
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0, options: LaunchOptions): boolean {
  try { return (options.signalProcess ?? process.kill)(-pid, signal); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Stop the entire group even if its leader exits before the grace period ends. */
function manageGroup(child: ChildProcess, pid: number, options: LaunchOptions, native: boolean): () => void {
  const windows = (options.platform ?? process.platform) === "win32";
  const force = () => {
    if (windows) killWindowsTree(pid, options.execFileSync);
    else signalGroup(pid, "SIGKILL", options);
  };
  let disarm: (() => void) | undefined;
  if (native && options.wrapper === "sibling") {
    try { disarm = startSibling(pid, force); }
    catch (error) {
      // The original spawn has succeeded. Keep its stream and error listeners intact.
      process.emitWarning(String(error));
      force();
    }
  }
  let stopping: Promise<void> | undefined;
  let finish: (() => void) | undefined;
  function stop({ graceMs = 2000 }: StopOptions = {}): Promise<void> {
    return stopping ??= new Promise<void>((resolve, reject) => {
      if (windows) { force(); resolve(); return; }
      if (!signalGroup(pid, "SIGTERM", options)) { resolve(); return; }
      const timer = setTimeout(() => {
        try { force(); resolve(); } catch (error) { reject(error); }
      }, graceMs);
      finish = () => {
        if (signalGroup(pid, 0, options)) return;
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
  { user, channel, windowsVerbatimArguments }: { user: boolean; channel: boolean; windowsVerbatimArguments: boolean | undefined },
): SpawnOptions {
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
  const channel = !user && options.wrapper !== "sibling";
  const invocation = resolveCommandInvocation(spec, env);
  const verbatim = spec.windowsVerbatimArguments ?? invocation.windowsVerbatimArguments;
  const command = wrapped ? process.execPath : invocation.command;
  const args = wrapped ? supervisorArgs([verbatim ? "verbatim" : "wrap", invocation.command, ...invocation.args]) : invocation.args;
  const settings = childSpawnOptions(spec, options, env, { user, channel, windowsVerbatimArguments: wrapped ? false : verbatim });
  return options.spawn ? options.spawn({ command, args }, settings) : spawn(command, args, settings);
}

function isNativeChild(child: ChildProcess): boolean {
  // Never apply native signals to arbitrary synthetic PIDs returned by an injected port.
  return child instanceof ChildProcess && !!child.spawnfile;
}

/** Synchronous spawn: listeners may be installed before the first Node error microtask. */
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
