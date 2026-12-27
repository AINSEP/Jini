export const GUARD_FILE = 'jini-first.guard.json';

export interface GuardPolicy {
  baseline: string[];
  copies: string[];
  freezeCopies: boolean;
  ownerIds: number[];
}

export function parseGuardPolicy(text = '{}'): GuardPolicy {
  const { baseline = [], copies = [], freezeCopies = false, ownerIds = [] } = JSON.parse(text) as Partial<GuardPolicy>;
  if (![baseline, copies].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) {
    throw new Error(`${GUARD_FILE}: baseline and copies must be arrays of paths`);
  }
  if (!Array.isArray(ownerIds) || !ownerIds.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error(`${GUARD_FILE}: ownerIds must contain numeric GitHub account IDs`);
  }
  // Policy typos must fail the check instead of silently disabling the copy freeze.
  if (typeof freezeCopies !== 'boolean') throw new Error(`${GUARD_FILE}: freezeCopies must be a boolean`);
  return { baseline, copies, freezeCopies, ownerIds };
}

export function ownerIdsChanged(before: number[], after: number[]): boolean {
  return before.length !== after.length || before.some((id, index) => id !== after[index]);
}
