/**
 * @module process
 *
 * Node binding of core's `ProcessControlPort` over `@jini-ai/platform`'s process functions. Hosts call
 * {@link createProcessControlPort} with those functions (this package imports no other package's
 * implementation) instead of hand-copying the adapter: two of the port members take their
 * arguments in a different shape from the function they wrap (`{ pids }` vs a positional array,
 * `{ pid }` vs a positional pid), so a binding that merely typechecks can silently reshape an
 * argument. The builder takes the wrapped functions as arguments so a test can hand it recording
 * fakes and assert exactly what each receives. The file lock and atomic writer bind in
 * `@jini-ai/node-adapters/fs` (a separate entry: subpath isolation keeps the `os` and `fs` domains apart).
 * `command` has no binding on purpose: core's pure `planCommandInvocation` is the planner, and
 * `createCommandInvocation` reads its arguments from the other object. The planner's two host inputs
 * come from {@link nodeCommandShell}; process start comes from {@link nodeSpawnPort}.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { launchChild } from "@jini-ai/platform/process";
import type { ProcessControlPort, RuntimePlatform } from "@jini-ai/core/contracts/runtime";

/** The three platform process functions the process-control port wraps; a Node host passes
 * `@jini-ai/platform/process`'s `listProcessSnapshots`, `stopProcesses` and `waitForProcessExit`. */
export interface ProcessFunctions {
  readonly listProcessSnapshots: (required: Record<string, never>, optional: { timeoutMs?: number; commandLines?: boolean }) => ReturnType<ProcessControlPort["listProcessSnapshots"]>;
  readonly stopProcesses: (pids: Array<number | null | undefined>, options?: Parameters<ProcessControlPort["stopProcesses"]>[1]) => ReturnType<ProcessControlPort["stopProcesses"]>;
  readonly waitForProcessExit: (pid: number | null | undefined, timeoutMs?: number) => ReturnType<ProcessControlPort["waitForProcessExit"]>;
}

/**
 * Adapts positional platform process functions to {@link ProcessControlPort}.
 * `stopProcesses` receives a new mutable copy of the port's readonly array; an absent
 * `timeoutMs` reaches `waitForProcessExit` as `undefined` so its own default applies.
 * @complexity O(1) construction; each member costs what the wrapped function costs.
 */
export function createProcessControlPort(required: { readonly functions: ProcessFunctions }, _optional: Record<string, never> = {}): ProcessControlPort {
  const { functions } = required;
  return {
    listProcessSnapshots: (_required = {}, optional = {}) => functions.listProcessSnapshots({}, optional),
    stopProcesses: ({ pids }, optional) => {
      // Preserve the one-argument call shape for existing injected functions.
      return optional === undefined ? functions.stopProcesses([...pids]) : functions.stopProcesses([...pids], optional);
    },
    waitForProcessExit: ({ pid }, { timeoutMs } = {}) => functions.waitForProcessExit(pid, timeoutMs),
  };
}

/** The one `node:child_process` function the spawn port wraps. */
export type SpawnFunction = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/**
 * Adapts Node's positional `spawn(command, args, options)` to the object-argument spawn port. Returns the
 * child in the same synchronous turn it was spawned: the caller attaches its `'error'` listeners before
 * yielding, and an `async` adapter here would let the child's first event fire with nobody listening.
 * The args reach `spawn` as a new mutable array (the port's array is readonly); an absent `options` is `{}`.
 * @complexity O(a) in the argument count for the copy; otherwise what `spawn` costs.
 */
export function createSpawnPort(required: { readonly spawn: SpawnFunction }, _optional: Record<string, never> = {}) {
  const { spawn: spawnFunction } = required;
  const start = ({ command, args }: { command: string; args: readonly string[] }, options: SpawnOptions): ChildProcess =>
    spawnFunction(command, [...args], options);
  return (spec: { readonly command: string; readonly args: readonly string[] }, options: SpawnOptions = {},
    supervision?: { readonly onStop: (stop: () => Promise<void>) => void; readonly supervisorPath?: string }): ChildProcess => {
    if (supervision === undefined) return start(spec, options);
    // The native port can supervise the group without replacing the agent's argv, PID or streams.
    const launched = launchChild({
      ...spec,
      ...(typeof options.cwd === "string" ? { cwd: options.cwd } : {}),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.stdio === undefined ? {} : { stdio: options.stdio }),
      windowsVerbatimArguments: options.windowsVerbatimArguments,
    }, { spawn: start, wrapper: "sibling", ...(supervision.supervisorPath === undefined ? {} : { supervisorPath: supervision.supervisorPath }) });
    supervision.onStop(launched.stop);
    return launched.child;
  };
}

/** The Node implementation of the spawn port, ready for a host to hand to daemon. */
export const nodeSpawnPort = createSpawnPort({ spawn });

/**
 * The two host inputs of core's pure `planCommandInvocation`: the platform and the `ComSpec` a Windows
 * `.cmd` shim falls back to when the child's own env has none. The host passes the env it already owns
 * (this module never reads the ambient process env); the platform defaults to the running one.
 */
export function nodeCommandShell(
  { env }: { readonly env: Readonly<Record<string, string | undefined>> },
  { platform = process.platform }: { readonly platform?: RuntimePlatform } = {},
): { readonly platform: RuntimePlatform; readonly fallbackComSpec: string | undefined } {
  return { platform, fallbackComSpec: env.ComSpec };
}
