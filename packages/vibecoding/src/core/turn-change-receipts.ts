import { confirm, execute, plan, ForbiddenError, PlanStaleError,
  type GatewayDeps, type GatedMutationHooks, type PrincipalKind } from '@jini-ai/core/gated-mutations';
import { canonicalArgumentDigest, type DigestCryptoPort } from '@jini-ai/core/records';
import { afterContent, beforeContent, contentChange, sameTurnContent, type TurnBinaryContent } from './turn-content.js';

/** A committed text change. Null is absence, distinct from an empty file, unless that endpoint carries
 * binary content instead. */
export interface TurnContentChange {
  readonly id: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly beforeBinary?: TurnBinaryContent;
  readonly afterBinary?: TurnBinaryContent;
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

function replayOptions(signal: AbortSignal | undefined): ReplayOptions {
  return signal === undefined ? {} : { signal };
}
type ApprovalActor = { readonly principalId: string; readonly principalKind: PrincipalKind };

export interface TurnDeleteUndoGate {
  readonly scopeId: string;
  readonly readPermission: string;
  readonly mutatePermission: string;
  readonly deps: GatewayDeps;
  readonly crypto: DigestCryptoPort;
  readonly resolveActorClassIdentity: GatedMutationHooks<unknown, unknown>['resolveActorClassIdentity'];
}

export interface TurnChangeUndoOptions extends ReplayOptions {
  /** Supplied by the authenticated host, with a token from the delete-undo ceremony. */
  readonly approval?: ApprovalActor & { readonly gate: TurnDeleteUndoGate; readonly confirmationToken: string };
}

type ContentWrite = Pick<TurnContentChange, 'id' | 'before' | 'after'>;

export interface TurnChangeUndoPort {
  /** Return null only for confirmed absence. Omission is not proof of absence. */
  read(input: { readonly ids: readonly string[] }, options?: ReplayOptions): Promise<ReadonlyMap<string, string | null>>;
  /** Atomically compare every `before` and write the `after` batch only if all match. */
  apply(input: { readonly changes: readonly ContentWrite[] }, options?: ReplayOptions): Promise<{ readonly conflicts: readonly string[] }>;
}

export type TurnChangeUndoResult =
  | { readonly status: 'approval-required'; readonly deletedIds: readonly string[] }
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

export class TurnDeleteUndoApprovalRequiredError extends Error {
  readonly code = 'APPROVAL_REQUIRED';

  constructor(readonly deletedIds: readonly string[]) {
    super('Restoring deleted content requires approval.');
    this.name = 'TurnDeleteUndoApprovalRequiredError';
  }
}

function mergeChange(change: TurnContentChange, previous?: TurnContentChange): TurnContentChange {
  const endpoints = contentChange(change.id, beforeContent(previous ?? change), afterContent(change));
  if (!previous) return { ...change, ...endpoints };
  // A gap between reported writes is another writer's content or missing evidence.
  const interleaved = previous.interleaved || change.interleaved || !sameTurnContent(afterContent(previous), beforeContent(change));
  const unverified = previous.unverified || change.unverified;
  return { ...endpoints,
    ...(interleaved ? { interleaved: true } : {}),
    ...(unverified ? { unverified: true } : {}),
  };
}

function keepsEvidence(change: TurnContentChange): boolean {
  return !sameTurnContent(beforeContent(change), afterContent(change)) || change.unverified === true || change.interleaved === true;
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
  // This port can compare and apply only text. Refuse the whole batch if either endpoint is binary.
  return receipt.changes.filter(({ id, after, beforeBinary, afterBinary, interleaved, unverified }) => {
    const binary = beforeBinary !== undefined || afterBinary !== undefined;
    return binary || current.get(id) !== after || interleaved || unverified;
  }).map(({ id }) => id);
}

function verificationResult(conflicts: readonly string[], untrackedChanges?: true): TurnChangeUndoResult {
  if (untrackedChanges) return { status: 'unverified', conflicts, untrackedChanges };
  if (conflicts.length) return { status: 'unverified', conflicts };
  return { status: 'verified', conflicts: [] };
}

type ReplayInput = { readonly receipt: TurnChangeReceipt; readonly port: TurnChangeUndoPort };

function deletedIds(receipt: TurnChangeReceipt): string[] {
  return receipt.changes.filter(change => change.after === null && change.before !== null).map(change => change.id);
}

async function verifyReplay({ receipt, port }: ReplayInput, options: ReplayOptions): Promise<TurnChangeUndoResult> {
  options.signal?.throwIfAborted();
  // An empty receipt carries no ids to query, but may still report missing evidence.
  if (!receipt.changes.length) return verificationResult([], receipt.untrackedChanges);
  const current = await port.read({ ids: receipt.changes.map(({ id }) => id) }, options);
  return verificationResult(divergentIds(receipt, current), receipt.untrackedChanges);
}

async function applyReplay(port: TurnChangeUndoPort, changes: readonly ContentWrite[], options: ReplayOptions) {
  // The read is advisory. The host must recheck in the same transaction as the writes.
  options.signal?.throwIfAborted();
  const result = await port.apply({ changes }, options);
  return verificationResult([...new Set(result.conflicts)].sort());
}

function deleteUndoHooks({ receipt, port }: ReplayInput, gate: TurnDeleteUndoGate, options: ReplayOptions) {
  const { scopeId, readPermission, mutatePermission, resolveActorClassIdentity } = gate;
  const domain = 'turn-delete-undo';
  const ids = deletedIds(receipt);
  const hooks: GatedMutationHooks<readonly ContentWrite[], TurnChangeUndoResult> = {
    domain, scopeId, readPermission, mutatePermission, resolveActorClassIdentity,
    async computePlan() {
      // This ceremony is specific to restoring deletes and cannot approve another kind of replay.
      if (!ids.length) throw new PlanStaleError({ message: 'This turn has no deletion to restore.' });
      const verification = await verifyReplay({ receipt, port }, options);
      // The preview and token must never cover a batch with missing or stale evidence.
      if (verification.status === 'unverified') throw new TurnChangeConflictError(verification);
      const writes = inverseWrites(receipt);
      // Bind the scope and every expected/replacement value, while keeping the text out of the token.
      const planHash = await canonicalArgumentDigest({ args: [domain, scopeId, receipt.turnId, writes], crypto: gate.crypto });
      return { planHash, details: writes };
    },
    executeMutation: ({ details }) => applyReplay(port, details, options),
  };
  return { hooks, ids };
}

function snapshotReceipt(receipt: TurnChangeReceipt): TurnChangeReceipt {
  return { ...receipt, changes: receipt.changes.map(change => ({ ...change })) };
}

/** Plan and confirm through the shared gateway. The host resolves the authenticated actors. */
export function createTurnDeleteUndoApproval(
  { receipt, port, gate }: ReplayInput & { readonly gate: TurnDeleteUndoGate },
  { signal }: ReplayOptions = {},
) {
  const snapshot = snapshotReceipt(receipt);
  const options = replayOptions(signal);
  const { hooks, ids } = deleteUndoHooks({ receipt: snapshot, port }, gate, options);
  const scoped = { deps: gate.deps, hooks };
  return {
    async plan(actor: ApprovalActor) {
      const { domain, planId, planHash } = await plan({ ...actor, ...scoped });
      return { domain, planId, planHash, turnId: snapshot.turnId, deletedIds: [...ids],
        affectedIds: snapshot.changes.map(({ id }) => id) };
    },
    async confirm(args: ApprovalActor & { readonly planId: string; readonly planHash: string }) {
      // Restoring a deletion requires an authenticated human confirmation.
      if (args.principalKind !== 'user') {
        throw new ForbiddenError({ message: 'A user must approve restoring deleted content.', reasonCode: 'USER_REQUIRED' });
      }
      const current = await plan({ ...args, ...scoped });
      // Refuse approval if the batch is no longer the one the user reviewed.
      if (current.planHash !== args.planHash) throw new PlanStaleError({ message: 'Review the changed undo plan again.' });
      return confirm({ ...args, ...scoped, ...options });
    },
  };
}

async function restoreDeleted(
  input: ReplayInput, ids: readonly string[], { approval, signal }: TurnChangeUndoOptions,
): Promise<TurnChangeUndoResult> {
  // The whole batch waits for approval, including any ordinary edits in the same turn.
  if (!approval) return { status: 'approval-required', deletedIds: ids };
  const { gate, ...actor } = approval;
  const options = replayOptions(signal);
  const { hooks } = deleteUndoHooks(input, gate, options);
  return execute({ ...actor, deps: gate.deps, hooks, ...options });
}

async function replay(
  input: ReplayInput, ids: readonly string[], options: TurnChangeUndoOptions,
): Promise<TurnChangeUndoResult> {
  const { receipt, port } = input;
  const readOptions = replayOptions(options.signal);
  const verification = await verifyReplay(input, readOptions);
  // Keep the existing typed refusal ahead of approval and skip writes for an empty receipt.
  if (verification.status !== 'verified' || !receipt.changes.length) return verification;
  // Only undo restoration goes through this gate. Ordinary edits use the conditional apply port.
  if (ids.length) return restoreDeleted(input, ids, options);
  return applyReplay(port, inverseWrites(receipt), readOptions);
}

/**
 * Check all current values before calling the host's conditional, all-or-nothing apply port.
 * Restoring a deletion requires a separate approval for the batch.
 */
export function undoTurnChangeReceipt(
  { receipt, port }: ReplayInput,
  options: TurnChangeUndoOptions = {},
): Promise<TurnChangeUndoResult> {
  const snapshot = snapshotReceipt(receipt);
  return replay({ receipt: snapshot, port }, deletedIds(snapshot), options);
}

/** History redo replays forward; redoing a creation is not restoration of a turn's deletion. */
export function redoTurnChangeReceipt({ receipt, port }: ReplayInput): Promise<TurnChangeUndoResult> {
  const reversed = { ...receipt, changes: receipt.changes.map(change => ({ ...change, before: change.after, after: change.before })) };
  return replay({ receipt: reversed, port }, [], {});
}
