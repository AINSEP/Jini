/** A committed text change. Null is absence, distinct from an empty file. */
export interface TurnContentChange {
  readonly id: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly unverified?: true;
  readonly interleaved?: true;
}

export interface TurnChangeReceipt {
  readonly turnId: string;
  readonly changes: readonly TurnContentChange[];
  /** A write may have happened but the host cannot account for all affected ids. */
  readonly untrackedChanges?: true;
}

type ReplayOptions = { readonly signal?: AbortSignal };
type ContentWrite = Pick<TurnContentChange, 'id' | 'before' | 'after'>;

export interface TurnChangeUndoPort {
  /** Return null only for confirmed absence. Omission is not proof of absence. */
  read(input: { readonly ids: readonly string[] }, options?: ReplayOptions): Promise<ReadonlyMap<string, string | null>>;
  /** Atomically compare every `before` and write the `after` batch only if all match. */
  apply(input: { readonly changes: readonly ContentWrite[] }, options?: ReplayOptions): Promise<{ readonly conflicts: readonly string[] }>;
}

export type TurnChangeUndoResult =
  | { readonly status: 'verified'; readonly conflicts: readonly [] }
  | { readonly status: 'unverified'; readonly conflicts: readonly string[]; readonly untrackedChanges?: true };

/** The legacy stack API cannot return a verification result without breaking its callers. */
export class TurnChangeConflictError extends Error {
  readonly code = 'CONFLICT';
  readonly conflicts: readonly string[];
  readonly untrackedChanges: boolean;

  constructor({ conflicts, untrackedChanges }: Extract<TurnChangeUndoResult, { status: 'unverified' }>) {
    super('Turn changes could not be verified. No content was reverted.');
    this.name = 'TurnChangeConflictError';
    this.conflicts = conflicts;
    this.untrackedChanges = untrackedChanges === true;
  }
}

function mergeChange(change: TurnContentChange, previous?: TurnContentChange): TurnContentChange {
  if (!previous) return { ...change };
  // A gap between reported writes is another writer's content or missing evidence.
  const interleaved = previous.interleaved || change.interleaved || previous.after !== change.before;
  const unverified = previous.unverified || change.unverified;
  return { id: change.id, before: previous.before, after: change.after,
    ...(interleaved ? { interleaved: true } : {}),
    ...(unverified ? { unverified: true } : {}),
  };
}

function keepsEvidence(change: TurnContentChange): boolean {
  return change.before !== change.after || change.unverified === true || change.interleaved === true;
}

/** Coalesce attributed writes in commit order. The host supplies ownership evidence, not a global tree diff. */
export function createTurnChangeReceipt(
  { turnId, changes }: { readonly turnId: string; readonly changes: readonly TurnContentChange[] },
  { untrackedChanges }: { readonly untrackedChanges?: true } = {},
): TurnChangeReceipt {
  const combined = new Map<string, TurnContentChange>();
  for (const change of changes) combined.set(change.id, mergeChange(change, combined.get(change.id)));
  const recorded = [...combined.keys()].sort().map(id => combined.get(id)!).filter(keepsEvidence).map(change => Object.freeze(change));
  return Object.freeze({ turnId, changes: Object.freeze(recorded), ...(untrackedChanges ? { untrackedChanges } : {}) });
}

function inverseWrites(receipt: TurnChangeReceipt): readonly ContentWrite[] {
  return receipt.changes.map(({ id, before, after }) => ({ id, before: after, after: before }));
}

function divergentIds(receipt: TurnChangeReceipt, current: ReadonlyMap<string, string | null>): string[] {
  return receipt.changes.filter(({ id, after, interleaved, unverified }) => current.get(id) !== after
    || interleaved || unverified).map(({ id }) => id);
}

function verificationResult(conflicts: readonly string[], untrackedChanges?: true): TurnChangeUndoResult {
  if (untrackedChanges) return { status: 'unverified', conflicts, untrackedChanges };
  if (conflicts.length) return { status: 'unverified', conflicts };
  return { status: 'verified', conflicts: [] };
}

/** Check all current values before calling the host's conditional, all-or-nothing apply port. */
export async function undoTurnChangeReceipt(
  { receipt, port }: { readonly receipt: TurnChangeReceipt; readonly port: TurnChangeUndoPort },
  options: ReplayOptions = {},
): Promise<TurnChangeUndoResult> {
  options.signal?.throwIfAborted();
  const writes = inverseWrites(receipt);
  if (!writes.length) return verificationResult([], receipt.untrackedChanges);
  const current = await port.read({ ids: writes.map(({ id }) => id) }, options);
  const conflicts = divergentIds(receipt, current);
  if (conflicts.length || receipt.untrackedChanges) return verificationResult(conflicts, receipt.untrackedChanges);
  // The read is advisory. The host must recheck in the same transaction as the writes.
  options.signal?.throwIfAborted();
  const result = await port.apply({ changes: writes }, options);
  return verificationResult([...new Set(result.conflicts)].sort());
}
