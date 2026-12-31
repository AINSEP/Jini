/**
 * @module invocation
 *
 * Short, read-only metadata probes (model-list / version / help /
 * auth-status) for an agent CLI. Ported from OD's
 * `apps/daemon/src/runtimes/invocation.ts`. Command planning is core's pure
 * `planCommandInvocation`: `@jini-ai/platform`'s `createCommandInvocation`
 * (the function OD shipped from its workspace package, verbatim-lifted into
 * platform, see its `archived provenance ledger`) is only that planner plus the
 * process's own platform and `ComSpec`, so this module passes those two values
 * explicitly through `ambientCommandShell` instead of importing platform.
 */
import { execFile, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { killProbeTree } from './probe-tree.js';
import { scheduleProbeProcess } from './probe-scheduler.js';
import { launchProbe, activeDiscoveryStage, discoverySignal, observeDiscoveryProcess } from './discovery-policy.js';
import os from 'node:os';
import { promisify } from 'node:util';
import { planCommandInvocation, type RuntimePlatform } from '@jini-ai/core/contracts/runtime';
import type { RuntimeExecOptions } from './types.js';

const execFileP = promisify(execFile);
type ProbeExecPort = (input: { command: string; args: string[]; options: RuntimeExecOptions & Pick<SpawnOptions, 'detached'> & { windowsVerbatimArguments?: boolean | undefined } }, optional: Record<string, never>) => ReturnType<typeof execFileP>;
const defaultProbeExec: ProbeExecPort = ({ command, args, options }) => execFileP(command, args, options);

/** The platform and fallback `ComSpec` a command plan needs; ambient values, injectable so tests never stub globals. */
export interface AmbientCommandShell { readonly platform: RuntimePlatform; readonly fallbackComSpec: string | undefined }

/**
 * Read the process's own platform and `ComSpec` (every call, never hoisted). When a host-built `env` carries no
 * `ComSpec`, Windows falls back to the process's own; dropping this would silently turn the cmd-shim into a bare `cmd.exe`.
 */
export function ambientCommandShell(_required: Record<string, never>, { platform = process.platform, ambientEnv = process.env }: { platform?: RuntimePlatform; ambientEnv?: Readonly<Record<string, string | undefined>> } = {}): AmbientCommandShell {
  return { platform, fallbackComSpec: ambientEnv.ComSpec };
}

function probeInvocation(
  { command, args }: { command: string; args: string[] },
  { direct, commandShell, env }: { direct: boolean; commandShell: AmbientCommandShell; env: NodeJS.ProcessEnv | undefined },
) {
  // Explicit direct execution bypasses the Windows batch-shim planner and disables Node's shell.
  if (direct) return { command, args, options: { shell: false, windowsVerbatimArguments: undefined } };
  const planned = planCommandInvocation(
    // The planner reads only `env.ComSpec`; with no env passed the old default (the process env) and the
    // ambient fallback are the same value, so an empty env here keeps that behaviour without a second env read.
    { command, platform: commandShell.platform, env: env ?? {} },
    { args, fallbackComSpec: commandShell.fallbackComSpec },
  );
  return { command: planned.command, args: planned.args, options: { windowsVerbatimArguments: planned.windowsVerbatimArguments } };
}

// execFile's own timeout also closes the pipes. Right behind that sweep, a shell reporting its
// stopped helper dies of SIGPIPE before it handles the signal, so for a signal it can handle that
// timeout is only the backstop.
const STOP_GRACE_MS = 1000;

function probeSpawnOptions({ ownGroup, backstopFor }: { ownGroup: boolean; backstopFor: number | undefined }) {
  if (ownGroup) return { detached: true };
  return backstopFor && process.platform !== 'win32' ? { timeout: backstopFor + STOP_GRACE_MS } : {};
}

// execFile's own timeout and abort stop only the direct child, leaving the helpers it started
// running. A stoppable probe leads its own process group when a custom launcher honors detached.
// The group kill is armed before the spawn so it runs first, while the child is unreaped and its pid is still its own.
// For Node's execFile, which drops detached, the same handlers snapshot the live process tree instead.
function armTreeKill({ options, signal, customLauncher }: { options: RuntimeExecOptions; signal: AbortSignal | undefined; customLauncher: boolean }) {
  const ownGroup = process.platform !== 'win32' && customLauncher && Boolean(options.timeout || signal);
  let child: ChildProcess | undefined;
  const killSignal = (options.killSignal ?? 'SIGKILL') as NodeJS.Signals;
  const killTree = () => killProbeTree({ child, signal: killSignal }, { ownGroup });
  const timer = options.timeout ? setTimeout(() => killProbeTree({ child, signal: killSignal }, { ownGroup, timedOut: true }), options.timeout) : undefined;
  signal?.addEventListener('abort', killTree, { once: true });
  return {
    spawnOptions: probeSpawnOptions({ ownGroup, backstopFor: customLauncher || killSignal === 'SIGKILL' ? undefined : options.timeout }),
    watch(spawned: ChildProcess | undefined) { child = spawned; },
    disarm() { clearTimeout(timer); signal?.removeEventListener('abort', killTree); },
  };
}

// Agent probes (model-list / version / help / auth-status) are short
// read-only metadata calls that never need the caller's project files.
// Default them to a neutral working directory instead of inheriting the
// host process cwd.
//
// This matters because some agent CLIs are bun-based and run a
// `bun install` on startup in their cwd to set up local plugins. When the
// host process is launched from a pnpm workspace (e.g. a dev checkout),
// inheriting that cwd lets a probe drop a workspace `bun.lock` +
// `node_modules/.bun` over the repo, wiping its pnpm store and breaking a
// running dev server. A probe writing a stray lockfile under the OS temp
// dir is harmless. Actual agent runs spawn elsewhere with an explicit
// project cwd and are unaffected.
export function execAgentFile({ command, args }: { command: string; args: string[] }, { options = {}, execute = defaultProbeExec, commandShell = ambientCommandShell({}), direct = false }: { options?: RuntimeExecOptions; execute?: ProbeExecPort; commandShell?: AmbientCommandShell; direct?: boolean } = {}
) {
  const invocation = probeInvocation({ command, args }, { direct, commandShell, env: options.env });
  const signal = discoverySignal(options.signal);
  const scope = activeDiscoveryStage();
  const cwd = options.cwd ?? scope?.cwd ?? os.tmpdir();
  return scheduleProbeProcess({ work: async () => {
    const tree = armTreeKill({ options, signal, customLauncher: execute !== defaultProbeExec });
    try {
      const pending = launchProbe(options.env, env => execute({ command: invocation.command, args: invocation.args, options: {
        killSignal: 'SIGKILL', windowsHide: true, ...options, ...(env && { env }), ...(signal && { signal }), cwd,
        ...tree.spawnOptions, ...invocation.options,
      } }, {}));
      tree.watch(pending.child);
      const observedClose = observeDiscoveryProcess(pending.child, scope);
      try { return await pending; }
      finally {
        // AbortError can precede close. Hold the shared slot until the child actually exits.
        const child = pending.child;
        if (observedClose) await observedClose;
        else if (child?.pid && child.exitCode === null && child.signalCode === null) {
          await new Promise<void>(resolve => { child.once('close', () => resolve()); });
        }
      }
    } finally { tree.disarm(); }
  } }, { priority: args.includes('--version') ? 'version' : 'metadata', signal });
}
