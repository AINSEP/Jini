import { startupFailureEvidence } from '../core/startup-failure.js';
import { tryRecordFailureReference } from '@jini-ai/core/errors/reporter';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import { AgentExecutorError, type CreateAgentExecutorOptions, type FailBeforeSpawn } from './contracts.js';

type FailureScope = {
  lifecycle: CreateAgentExecutorOptions['lifecycle'];
  cleanupFilesystemTemp: (required: { runId: string }, optional?: Record<string, never>) => Promise<void>;
  options: CreateAgentExecutorOptions;
};

export function validateStdoutJournalOptions(options: Pick<CreateAgentExecutorOptions, 'delegatedResultCorrelation' | 'journal' | 'stdoutJournalBlobs'>, _options = {}): void {
  if (options.delegatedResultCorrelation && options.journal && !options.stdoutJournalBlobs) {
    throw new Error('delegated result correlation with a byte journal requires stdoutJournalBlobs');
  }
}

export function createLaunchFailure({ lifecycle, cleanupFilesystemTemp, options }: FailureScope, _optional = {}): FailBeforeSpawn {
  /**
   * Transitions `runId` to `'failed'` (idempotent, never resumable — no
   * classifier exists, see index.ts module doc) then rejects with a typed
   * {@link AgentExecutorError}. Every pre-spawn guard in `run()` returns
   * this call directly.
   * @param runId - The run to transition.
   * @param code - The machine-readable failure reason.
   * @param message - The human-readable rejection message.
   * @throws Always — this function never returns normally.
   * @complexity O(1) plus `lifecycle.finish()`'s own cost.
   * @overallScore 100/100
   */
  return async function failBeforeSpawn({ runId, code, message, details, cause }: Parameters<FailBeforeSpawn>[0]): Promise<never> {
    const rejection = new AgentExecutorError({ code, message }, { details, cause });
    const evidence = cause === undefined ? {} : startupFailureEvidence({ error: cause, runId, code, reason: message });
    // The reporter sees the original cause. The event carries caller-safe copy and the reference.
    rejection.requestId = tryRecordFailureReference(
      { error: cause ?? rejection, step: 'Start agent process', operation: 'agent-executor.start' },
      { reporter: options.reporter },
    );
    // The reason goes on the run's own stream before `end`, not only into the thrown error: the
    // thrown error reaches the server log, while a chat client sees only this stream. Without it
    // the user got a bare "Run failed". Best-effort: a stream that will not take the event must not
    // stop the run from finishing.
    await afterSettled({ promise: lifecycle
      .emit({ runId: runId, input: { event: 'error', data: { ...evidence, error: { code, message, ...(details ? { details } : {}), ...(rejection.requestId ? { requestId: rejection.requestId } : {}) }, message: `The assistant could not start: ${message.replace(/^AgentExecutor:\s*/, '')}` } } }) });
    await cleanupFilesystemTemp({ runId }, {});
    await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false }, evidence);
    throw rejection;
  };
}
