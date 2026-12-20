import { join } from 'node:path';
import { SandboxUnavailable, type Sandbox, type SandboxScope, type Launch } from './contracts.js';
import { platformSandbox, type PlatformSandboxOptions } from './platform.js';
import { ProgramFailure, runProgram, type ProgramRequest } from '../process/bounded.js';
import { folderBytes, guardLimits, platformMemoryWatch, type GuardLimits, type MemoryWatch } from './guards.js';

/** What confines every program launch: the OS sandbox, the memory watch and the job's budgets. */
export type Confinement = {
  sandbox: Sandbox;
  memory: MemoryWatch;
  limits: GuardLimits;
  messages?: BudgetMessages;
  /** Launches the wrapped command and owns its cleanup when the supplied signal aborts. */
  runner?: typeof runProgram;
  /** Opt in for a custom runner that starts a dedicated POSIX group and reports its leader PID. */
  hardKillOnBreach?: boolean;
};

/** One launch's runner options, without the program and arguments the sandbox wraps. */
export type ConfinedOptions = Omit<ProgramRequest, 'command' | 'args'>;

type BudgetMessages = { memory: string; disk: string };

export interface ConfinementOptions extends PlatformSandboxOptions {
  root: string;
  overrides?: Partial<Confinement>;
}

export function createConfinement({ root, overrides, ...options }: ConfinementOptions): Confinement {
  const limits = overrides?.limits ?? guardLimits();
  return {
    sandbox: platformSandbox({ ...options, hidden: options.hidden ?? [root], work: options.work ?? join(root, 'work') }),
    memory: platformMemoryWatch({ platform: options.platform ?? process.platform, tickMs: limits.tickMs }),
    limits,
    ...overrides,
  };
}

function budgetMessage(kind: keyof BudgetMessages, label: string) {
  return label + ' exceeded the ' + (kind === 'disk' ? 'disk space' : 'memory') + ' budget for one job.';
}

/**
 * Prepare one confined program launch: wrap it in `confinement.sandbox` for `scope`, then return a function that runs it
 * through `runProgram` (argument array, no shell, `PATH` empty by default, own process group, timeout, SIGTERM then SIGKILL). A
 * sandbox that is missing refuses here as `unavailable`, before anything starts; the program never runs unconfined.
 * While it runs, the memory watch follows its process, and the files under `scope.writable` are walked every tick
 * without following links. Over either budget the built-in runner is hard-killed and the launch rejects with an
 * `unavailable` refusal naming the budget. A launch the sandbox refused to start rejects as `unavailable` too, so it
 * is never mistaken for an program crash or refusal.
 *
 * It has two steps so a caller that talks to the program over stdin (headless mode) gets its writer as soon as the
 * returned function is called, with no wait in between.
 */
export async function confine(launch: Launch, scope: SandboxScope, confinement: Confinement) {
  const wrapped = await confinement.sandbox.wrap(launch, scope);
  const runner = confinement.runner ?? runProgram;
  return async (options: ConfinedOptions): Promise<string> => {
    const stop = new AbortController();
    const watching = new AbortController();
    try {
      return await runner({
        ...options, ...wrapped, refuses: refuses(options, confinement.sandbox), signal: AbortSignal.any([options.signal, stop.signal]),
        started: pid => {
          options.started?.(pid);
          watch({ pid, folders: scope.writable, confinement, stop, label: options.label, signal: watching.signal });
        },
      });
    } catch (error) {
      throw confinement.sandbox.refusal(error) ?? error;
    } finally {
      watching.abort();
    }
  };
}

function refuses(options: ConfinedOptions, sandbox: Sandbox): NonNullable<ConfinedOptions['refuses']> {
  return stderr => {
    if (sandbox.refusal(new ProgramFailure(options.label + ' could not launch.', stderr))) return false;
    return options.refuses?.(stderr) ?? true;
  };
}

/** `confine` and run in one call, for launches that need nothing between the two. */
export async function runConfined(request: ProgramRequest, scope: SandboxScope, confinement: Confinement) {
  const { command, args, ...options } = request;
  return (await confine({ command, args }, scope, confinement))(options);
}

/**
 * For runners with immediate group termination enabled:
 *
 * Check the running launch against its budgets until `signal` aborts: memory as the watch reports it, and every tick
 * the bytes under `folders`, one walk at a time. Over either budget the whole process group is killed at once, and
 * the launch stops with a refusal naming the budget it outgrew.
 *
 * Custom runners receive the same budget refusal through their abort signal and handle termination by default.
 */
function watch(input: { pid: number; folders: readonly string[]; confinement: Confinement; stop: AbortController; label: string; signal: AbortSignal }) {
  const { pid, folders, confinement: { memory, limits: budget, messages, runner = runProgram, hardKillOnBreach = runner === runProgram }, stop, label, signal } = input;
  const breach = (kind: keyof BudgetMessages) => {
    // Multiple watchers can report at once. The first breach determines the error.
    if (stop.signal.aborted || signal.aborted) return;
    stop.abort(new SandboxUnavailable(messages?.[kind] ?? budgetMessage(kind, label)));
    // A custom runner owns termination and may use a different process-group layout.
    // Only signal it directly if it confirms the reported PID owns a dedicated group.
    if (!hardKillOnBreach) return;
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); }
    catch { /* The group has already exited. */ }
  };
  memory(pid, bytes => { if (bytes > budget.memoryBytes) breach('memory'); }, signal);
  if (folders.length === 0) return;
  let walking = false;
  const timer = setInterval(() => {
    // Leave one walk in flight even when the job has many entries.
    if (walking) return;
    walking = true;
    folderBytes(folders, budget.diskEntries)
      .then(bytes => { if (bytes > budget.diskBytes) breach('disk'); }, () => undefined)
      .finally(() => { walking = false; });
  }, budget.tickMs);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
