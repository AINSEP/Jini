import { runProgram, type ProgramRequest, type ProgramRun } from './bounded.js';

type ManagedRequest = Omit<ProgramRequest, 'command' | 'signal' | 'maxStderr' | 'env' | 'cwd'>;
type VersionProbe = Omit<ManagedRequest, 'output'> & { accepts(version: string): boolean };

export interface NativeProgramProviderOptions {
  command: string;
  maxStderr: number;
  version: VersionProbe;
  env?: ProgramRequest['env'];
  cwd?: ProgramRequest['cwd'];
  /** Inject an execution port with the same cancellation and byte-budget guarantees as runProgram. */
  launch?: (request: ProgramRequest) => ProgramRun;
}

export interface NativeProgramProvider {
  run(request: ManagedRequest, signal: AbortSignal): ProgramRun;
  /** Abort this provider's active launches and wait for their cleanup. */
  dispose(): Promise<void>;
}

export async function openNativeProgramProvider(
  options: NativeProgramProviderOptions,
  signal: AbortSignal,
): Promise<NativeProgramProvider> {
  const lifetime = new AbortController();
  const active = new Set<Promise<string>>();
  const launch = options.launch ?? runProgram;
  // Keep launches bound to the same command and environment as the compatibility probe.
  const { command, cwd, maxStderr } = options;
  const env = options.env === undefined ? undefined : Object.freeze({ ...options.env });

  function execute(request: ManagedRequest, caller: AbortSignal): ProgramRun {
    const combined = AbortSignal.any([caller, lifetime.signal]);
    try {
      combined.throwIfAborted();
      const run = launch({
        // A nonzero exit is a crash unless the caller recognizes an expected refusal.
        refuses: () => false,
        ...request, command, signal: combined, maxStderr, env, cwd,
      });
      active.add(run);
      const settled = () => { active.delete(run); };
      // Return the original execution so diagnostics remain attached to the caller's promise.
      void run.then(settled, settled);
      return run;
    } catch (error) {
      // An injected launcher may fail before it can return an execution promise.
      return Promise.reject(error);
    }
  }

  const { accepts, ...probe } = options.version;
  const version = (await execute(probe, signal)).trim();
  signal.throwIfAborted();
  // A failed compatibility check must prevent the provider from being exposed.
  if (!accepts(version)) throw new Error('Unsupported native program version.');

  return {
    run: execute,
    async dispose() {
      lifetime.abort(new Error('Native program provider disposed.'));
      await Promise.allSettled(active);
    },
  };
}
