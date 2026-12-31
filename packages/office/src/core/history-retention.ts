import type { AgentSettingWriteRule, SettingDefinitionSpec } from '@jini-ai/core/settings';
import type { HistoryEntry } from './storage-contracts.js';
import { OfficeError } from './errors.js';

const day = 86_400_000;

export interface HistoryRetentionPolicy {
  /** Keep all versions this many days. */
  readonly fullDays: number;
  /** Keep one version per UTC day through this age, including the full window. */
  readonly dailyDays: number;
  /** Keep at least this many of the latest saves. */
  readonly newest: number;
}

export const defaultHistoryRetention: HistoryRetentionPolicy = Object.freeze({
  fullDays: 1,
  dailyDays: 90,
  newest: 20,
});

/** Register through the host's settings ledger so an owner's choice has revision history. */
export const historyRetentionNamespace = 'office.historyRetention';
export const historyRetentionDefinitions = [
  { key: 'enabled', schema: { type: 'boolean' }, defaultValue: false },
  { key: 'fullDays', schema: { type: 'number' }, defaultValue: defaultHistoryRetention.fullDays },
  { key: 'dailyDays', schema: { type: 'number' }, defaultValue: defaultHistoryRetention.dailyDays },
  { key: 'newest', schema: { type: 'number' }, defaultValue: defaultHistoryRetention.newest },
] as const satisfies readonly SettingDefinitionSpec[];

export const historyRetentionConfirmation: AgentSettingWriteRule = {
  namespace: historyRetentionNamespace,
  reason: 'Saved history retention settings determine which document versions can be permanently removed.',
};

function validatePolicy(policy: HistoryRetentionPolicy, now: number): void {
  const values = [policy.fullDays, policy.dailyDays, policy.newest];
  if (!values.every(value => Number.isSafeInteger(value) && value >= 0)
    || policy.dailyDays < policy.fullDays || policy.newest < 1 || !Number.isSafeInteger(now)) {
    throw new OfficeError('invalid-data', 'Choose whole day windows and keep at least one recent version.');
  }
}

function keepUnconditionally(entry: Pick<HistoryEntry, 'name' | 'savedAt' | 'revision'>, newest: boolean, protectedRevisions: ReadonlySet<number>): boolean {
  // Old data carries no trustworthy time. A live undo pointer and named saves also take priority.
  return newest || Boolean(entry.name) || !Number.isSafeInteger(entry.savedAt) || protectedRevisions.has(entry.revision);
}

/** Preview only. Entries must be in storage order, oldest first. Returns offsets for candidates so
 * callers can distinguish individual entries even when a custom store repeats a revision. */
export function previewHistoryRetention({
  history, policy = defaultHistoryRetention, now, protectedRevisions = new Set<number>(),
}: {
  history: readonly Pick<HistoryEntry, 'name' | 'savedAt' | 'revision'>[];
  policy?: HistoryRetentionPolicy;
  now: number;
  protectedRevisions?: ReadonlySet<number>;
}): number[] {
  validatePolicy(policy, now);
  const keptDays = new Set<number>();
  const candidates: number[] = [];
  for (let offset = history.length - 1; offset >= 0; offset--) {
    const entry = history[offset]!;
    const newest = offset >= history.length - policy.newest;
    const age = now - (entry.savedAt ?? now);
    // Keep future-dated records as well, since a host clock can move backwards.
    if (keepUnconditionally(entry, newest, protectedRevisions) || age <= policy.fullDays * day) continue;
    const utcDay = Math.floor(entry.savedAt! / day);
    // The last save of the day is encountered first. Named and protected saves are kept separately.
    if (age <= policy.dailyDays * day && !keptDays.has(utcDay)) {
      keptDays.add(utcDay);
    } else {
      candidates.push(offset);
    }
  }
  return candidates.reverse();
}
