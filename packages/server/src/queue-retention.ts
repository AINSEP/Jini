import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createRetentionRunner, createTerminalQueueRetentionPolicies, type TerminalQueueStores } from '@jini-ai/platform/retention';

export interface QueueRetentionConfig {
  readonly stores: TerminalQueueStores;
  readonly days?: number;
  readonly scheduledDryRun?: boolean;
}

export function bindQueueRetention(config: QueueRetentionConfig | undefined, reporter: ErrorReporter) {
  // Store ownership and replay windows belong to the host. There are no implicitly bound tables.
  if (!config) return undefined;
  return createRetentionRunner({
    policies: createTerminalQueueRetentionPolicies({ stores: config.stores, now: Date.now, ...(config.days === undefined ? {} : { days: config.days }) }),
    clock: Date,
    scheduler: { setInterval: (callback, ms) => setInterval(callback, ms).unref(), clearInterval: handle => clearInterval(handle as NodeJS.Timeout) },
    reportError: (error) => {
      recordFailureReference({ error, step: 'Clean up terminal queue rows', operation: 'daemon.retention' }, { reporter });
    },
  }, { scheduledDryRun: config.scheduledDryRun ?? true });
}
