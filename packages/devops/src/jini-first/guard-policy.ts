export const GUARD_FILE = 'jini-first.guard.json';

export interface GuardPolicy {
  baseline: string[];
  copies: string[];
  ownerIds: number[];
}

export function parseGuardPolicy(text = '{}'): GuardPolicy {
  const { baseline = [], copies = [], ownerIds = [] } = JSON.parse(text) as Partial<GuardPolicy>;
  if (![baseline, copies].every(list => Array.isArray(list) && list.every(path => typeof path === 'string'))) {
    throw new Error(`${GUARD_FILE}: baseline and copies must be arrays of paths`);
  }
  if (!Array.isArray(ownerIds) || !ownerIds.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error(`${GUARD_FILE}: ownerIds must contain numeric GitHub account IDs`);
  }
  return { baseline, copies, ownerIds };
}
