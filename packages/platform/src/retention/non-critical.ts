import type { AgentSettingWriteRule, SettingDefinitionSpec } from '@jini-ai/core/settings';
import type { RetentionMeasurement, RetentionPolicy, RetentionSweepResult } from './runner.js';

const DAY_MS = 86_400_000;
export const NON_CRITICAL_RETENTION_DEFAULT_DAYS = 60;
export const NON_CRITICAL_RETENTION_MAX_DAYS = 36_500;

export const nonCriticalRetentionNamespace = 'storage.automaticCleanup';
export const nonCriticalRetentionDefinitions = [
  { key: 'enabled', schema: { type: 'boolean' }, defaultValue: true },
  { key: 'days', schema: { type: 'number' }, defaultValue: NON_CRITICAL_RETENTION_DEFAULT_DAYS },
] as const satisfies readonly SettingDefinitionSpec[];

export const nonCriticalRetentionConfirmation: AgentSettingWriteRule = {
  namespace: nonCriticalRetentionNamespace,
  reason: 'Automatic cleanup settings control when local diagnostic and temporary data are deleted.',
};

export interface NonCriticalRetentionSettings {
  readonly enabled?: boolean;
  readonly days?: number;
}

/** Each adapter owns a single disposable store. It removes records strictly older than the cutoff. */
export interface NonCriticalRetentionStore {
  measure(): Promise<RetentionMeasurement>;
  pruneOlderThan(input: { readonly cutoff: number }): Promise<RetentionSweepResult>;
}

const policyKinds = {
  logs: 'derived',
  traces: 'derived',
  temporaryFiles: 'derived',
  caches: 'cache',
  crashDumps: 'derived',
} as const;

export type NonCriticalRetentionCategory = keyof typeof policyKinds;

export function validateNonCriticalRetentionDays(days: number): void {
  if (!Number.isSafeInteger(days) || days < 1 || days > NON_CRITICAL_RETENTION_MAX_DAYS) {
    throw new RangeError('Automatic cleanup age must be a whole number from 1 to 36500 days.');
  }
}

/** Supplies the five disposable stores to the existing retention runner. The helper accepts no
 * directory roots or arbitrary policies. Each backing store owns what qualifies for removal. */
export function createNonCriticalRetentionPolicies({ stores, readSettings }: {
  stores: Readonly<Partial<Record<NonCriticalRetentionCategory, NonCriticalRetentionStore>>>;
  readSettings: () => NonCriticalRetentionSettings | Promise<NonCriticalRetentionSettings>;
}): RetentionPolicy[] {
  return (Object.keys(policyKinds) as NonCriticalRetentionCategory[]).flatMap(id => {
    const store = stores[id];
    if (!store) return [];
    return [{
      id, kind: policyKinds[id],
      measure: () => store.measure(),
      sweep: async ({ now }) => {
        const { enabled = true, days = NON_CRITICAL_RETENTION_DEFAULT_DAYS } = await readSettings();
        if (enabled !== true) return { removed: 0, freedBytes: 0 };
        validateNonCriticalRetentionDays(days);
        return store.pruneOlderThan({ cutoff: now - days * DAY_MS });
      },
    }];
  });
}
