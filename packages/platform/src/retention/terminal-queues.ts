import { NON_CRITICAL_RETENTION_DEFAULT_DAYS, validateNonCriticalRetentionDays } from './non-critical.js';
import type { RetentionPolicy } from './runner.js';

export interface TerminalQueueStore {
  purgeTerminal(input: { before: number; dryRun?: boolean }): number | Promise<number>;
}

// Bind the four disposable stores explicitly. Commerce and audit stores have no slot here.
const queueNames = ['outbox', 'webhookDeliveries', 'asyncOperations', 'notifications'] as const;
export type TerminalQueueStores = Readonly<Partial<Record<typeof queueNames[number], TerminalQueueStore>>>;

export function createTerminalQueueRetentionPolicies({ stores, now, days = NON_CRITICAL_RETENTION_DEFAULT_DAYS }: {
  stores: TerminalQueueStores; now: () => number; days?: number;
}): RetentionPolicy[] {
  validateNonCriticalRetentionDays(days);
  const age = days * 86_400_000;
  return queueNames.flatMap(id => {
    const store = stores[id];
    // A daemon may only compose some of the features that use queues.
    if (!store) return [];
    return [{
      id, kind: 'derived',
      measure: async () => ({ bytes: null, items: await store.purgeTerminal({ before: now() - age, dryRun: true }) }),
      sweep: async ({ now }) => ({ freedBytes: null, removed: await store.purgeTerminal({ before: now - age }) }),
    }];
  });
}
