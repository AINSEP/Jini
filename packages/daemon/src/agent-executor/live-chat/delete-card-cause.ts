/**
 * @module delete-card-cause
 * Plain words for why a run could not be started in a way that holds its deletes for a card.
 */
import { redactSecrets } from '@jini-ai/core/redaction';
import type { ExecutorScope } from '../launch.js';
import type { Spawn } from './binding.js';

/** Enough of stderr to hold the CLI's first complaint. */
const STDERR_LIMIT = 4_096;

/** Wraps a spawn to keep what the child printed, so a launch it rejected can name the flag. */
export function watchLaunch(spawn: Spawn) {
  let stderr = '';
  let release = () => {};
  return {
    spawn: ((invocation, env) => {
      stderr = '';
      const spawned = spawn(invocation, env);
      const keep = (chunk: Buffer | string) => { if (stderr.length < STDERR_LIMIT) stderr += String(chunk); };
      spawned.child.stderr?.on('data', keep);
      release = () => { spawned.child.stderr?.off('data', keep); };
      return spawned;
    }) satisfies Spawn,
    /** Stop listening once the launch is bound: the process can outlive this run. */
    release: () => release(),
    rejectedFlag: () => /unknown (?:option|argument):? ['"`]?(--?[\w-]+)/i.exec(stderr)?.[1],
  };
}

export type LaunchWatch = ReturnType<typeof watchLaunch>;

/** Why a live process did not start: the flag it rejected, or else the error. */
export function launchFailureCause({ watch, error }: { watch: LaunchWatch; error: unknown }): string {
  const flag = watch.rejectedFlag();
  if (flag) return `the launch was rejected because the command line tool does not accept the ${flag} flag`;
  return redactSecrets({ input: `the agent process failed to start (${error instanceof Error ? error.message : String(error)})` });
}

/** Adds the failed option check, which is why a CLI without a flag was tried at all. */
export function withProbeCause({ scope, defId, cause }: { scope: Pick<ExecutorScope, 'agentRuntime'>; defId: string; cause: string }): string {
  const failure = scope.agentRuntime.defs.capabilityProbeFailure?.({ defId });
  if (!failure) return cause;
  const exited = failure.exitCode === undefined ? failure.detail : `code ${failure.exitCode}: ${failure.detail}`;
  const what = failure.reason === 'timeout' ? `timed out after ${failure.timeoutMs / 1_000} s`
    : failure.reason === 'exit' ? `exited with error ${exited}` : `could not be run (${failure.detail})`;
  return `${cause}. The check of its options before the launch ${what}`;
}
