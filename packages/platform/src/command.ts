/**
 * @module command
 *
 * Cross-platform command-invocation construction. Turns a requested
 * `{ command, args, env }` into the concrete `{ command, args }` (plus the
 * Windows-only `windowsVerbatimArguments` flag) that `child_process.spawn` /
 * `execFile` must receive so `.bat` / `.cmd` shims and Corepack-only package
 * managers launch correctly on every platform.
 *
 * Consumed by the `process` module's spawn helpers; owns no process lifecycle
 * itself.
 */
import { planCommandInvocation, type CommandInvocation, type CommandInvocationRequest } from "@jini-ai/core/contracts/runtime";

/**
 * Resolve a command request into the concrete invocation to spawn. On Windows,
 * `.bat` / `.cmd` targets are rewrapped as a `cmd.exe /d /s /c "..."` shim with
 * `windowsVerbatimArguments` so quoting and percent-expansion behave safely;
 * every other case passes the command and args straight through.
 *
 * @param request - The command, optional args, and env to base the invocation on.
 * @returns The `{ command, args }` (plus `windowsVerbatimArguments` when a shim is used) to spawn.
 */
export function createCommandInvocation({ args = [], command, env = process.env }: CommandInvocationRequest, _options = {}): CommandInvocation {
  return planCommandInvocation({ command, platform: process.platform, env }, { args, fallbackComSpec: ambientComSpec() });
}

/** The process's own `ComSpec`, the fallback when a caller-supplied `env` carries none; `ambient` is injectable. */
function ambientComSpec(ambient: NodeJS.ProcessEnv = process.env): string | undefined {
  return ambient.ComSpec;
}
