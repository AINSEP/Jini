import type { CreateAgentExecutorOptions } from './contracts.js';
import { defaultCleanupFailureSink } from './event-cleanup.js';
import { DEFAULT_BUFFERED_STDOUT_MAX_BYTES } from './child-stdout.js';

/**
 * Resolves the two remaining defaultable options. Split out of `createAgentExecutor`: a flat `options.x ?? default` sequence was
 * that function's cyclomatic-complexity excess (one branch point per default). Pure.
 */
export function resolveMiscExecutorDeps(options: CreateAgentExecutorOptions) {
  return {
    onCleanupFailure: options.onCleanupFailure ?? defaultCleanupFailureSink,
    bufferedStdoutMaxBytes: options.bufferedStdoutMaxBytes ?? DEFAULT_BUFFERED_STDOUT_MAX_BYTES,
  };
}
