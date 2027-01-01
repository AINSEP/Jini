import { createTurnChangeReceipt, type TurnChangeReceipt, type TurnContentChange } from './turn-change-receipts.js';
import { afterContent, beforeContent, contentChange, sameTurnContent,
  type TurnBinaryContent, type TurnContentIdentity, type TurnContentValue } from './turn-content.js';

export type NativeEvidence =
  | { kind: 'verified'; path: string; after: string | null; afterBinary?: TurnBinaryContent }
  | { kind: 'unverified'; path: string; after: string | null; afterBinary?: TurnBinaryContent }
  | { kind: 'untracked' };
export type TurnTreeRevision = {
  files: Readonly<Record<string, string>>;
  generation: number;
  binaries?: ReadonlyMap<string, TurnBinaryContent>;
};
type Checkpoint = { source: TurnTreeRevision; canAttribute: boolean; pendingShell: boolean };
/** The host supplies both snapshots of its committed transaction and its authenticated author. */
export type NativeTurnCommit = {
  before: TurnTreeRevision;
  source: TurnTreeRevision;
  authorTurnId?: string;
  canAttribute: boolean;
  pendingShell: boolean;
};
type NamedEvidence = Exclude<NativeEvidence, { kind: 'untracked' }>;

function readValue({ files, binaries }: TurnTreeRevision, path: string): TurnContentValue {
  return binaries?.get(path) ?? (Object.hasOwn(files, path) ? files[path]! : null);
}

function copyRevision({ generation, files, binaries }: TurnTreeRevision): TurnTreeRevision {
  return { generation, files: { ...files }, ...(binaries && { binaries: new Map(binaries) }) };
}

function reconcile(path: string, checkpoint: Checkpoint, before: TurnContentValue, evidence: readonly NamedEvidence[]): TurnContentChange {
  const current = readValue(checkpoint.source, path);
  const last = evidence.at(-1);
  // Preserve captured intent when a later read observes someone else's bytes, including deletion.
  const after = last ? (last.afterBinary ?? last.after) : current;
  const interleaved = !checkpoint.canAttribute || (last !== undefined && !sameTurnContent(after, current));
  // A matching final read cannot disambiguate several writes observed against the same baseline.
  const unverified = evidence.length !== 1 || last?.kind !== 'verified';
  return { ...contentChange(path, before, after), ...(unverified && { unverified: true }), ...(interleaved && { interleaved: true }) };
}

function treePaths(before: TurnTreeRevision, after: TurnTreeRevision) {
  return new Set([
    ...Object.keys(before.files), ...Object.keys(after.files),
    ...(before.binaries?.keys() ?? []), ...(after.binaries?.keys() ?? []),
  ]);
}

export interface NativeTurnReceiptPreview {
  readonly receipt: TurnChangeReceipt;
  readonly createdPaths: readonly string[];
  readonly changedPaths: readonly string[];
  /** Availability at the latest checkpoint, subject to confirmation and the host's revision check. */
  readonly undoAvailable: boolean;
}

/** The host pairs each successful result to its pending use once, before reading immediate evidence. */
export function createNativeTurnCapture({ turnId, initial }: { turnId: string; initial: TurnTreeRevision }) {
  let baseline = copyRevision(initial);
  let lastCheckpoint = { canAttribute: false, pendingShell: false };
  let untracked = false;
  const seen = new Set<string>();
  const pending = new Map<string, NamedEvidence[]>();
  const changes: TurnContentChange[] = [];
  const recordedPaths = new Set<string>();
  const foreign = new Set<string>();
  let receipt: TurnChangeReceipt | undefined;

  function observe({ toolUseId, evidence }: { toolUseId: string; evidence: readonly NativeEvidence[] }) {
    // A duplicate result must never attribute the same write to a later revision.
    if (receipt || seen.has(toolUseId)) return;
    seen.add(toolUseId);
    for (const entry of evidence) {
      if (entry.kind === 'untracked') { untracked = true; continue; }
      const previous = pending.get(entry.path) ?? [];
      previous.push({ ...entry });
      pending.set(entry.path, previous);
    }
  }

  function checkpoint(input: Checkpoint) {
    const { source, pendingShell, canAttribute } = input;
    // Delayed reads cannot roll the baseline back or consume pending observations.
    if (receipt || source.generation < baseline.generation) return;
    const paths = treePaths(baseline, source);
    for (const path of pending.keys()) paths.add(path);
    for (const path of paths) reconcilePath(path, input);
    pending.clear();
    advance(source);
    lastCheckpoint = { canAttribute, pendingShell };
  }

  function reconcilePath(path: string, input: Checkpoint) {
    const before = readValue(baseline, path);
    const evidence = pending.get(path) ?? [];
    if (!evidence.length) {
      // A competing read can flag a collision but supplies no authoring evidence.
      if (sameTurnContent(before, readValue(input.source, path))) return;
      // Changing an already recorded path requires fresh authoring evidence.
      // A later snapshot alone cannot supersede the captured after-state.
      if (!input.canAttribute || recordedPaths.has(path)) { foreign.add(path); return; }
    }
    recordChange(reconcile(path, input, before, evidence));
  }

  function recordChange(change: TurnContentChange) {
    changes.push(change);
    recordedPaths.add(change.id);
  }

  function advance(source: TurnTreeRevision) {
    baseline = copyRevision(source);
  }

  function committed({ before, source, authorTurnId, canAttribute, pendingShell }: NativeTurnCommit) {
    // Reject late or replayed notifications before they can advance the snapshot.
    if (receipt || before.generation < baseline.generation || source.generation <= baseline.generation) return;
    // A transaction cannot produce a revision older than its own input.
    if (source.generation < before.generation) return;
    checkpoint({ source: before, canAttribute, pendingShell });
    const authored = authorTurnId === turnId;
    for (const path of treePaths(before, source)) {
      const previous = readValue(before, path);
      const after = readValue(source, path);
      // Unchanged paths cannot establish a write or a collision.
      if (sameTurnContent(previous, after)) continue;
      if (authored) recordChange(contentChange(path, previous, after));
      else foreign.add(path);
    }
    advance(source);
  }

  function finish({ source, canAttribute = lastCheckpoint.canAttribute, pendingShell = lastCheckpoint.pendingShell }:
    { source: TurnTreeRevision | undefined; canAttribute?: boolean; pendingShell?: boolean }): TurnChangeReceipt {
    if (receipt) return receipt;
    // A failed or obsolete final read cannot prove completion of outstanding writes.
    if (!source || source.generation < baseline.generation) untracked = true;
    else checkpoint({ canAttribute, pendingShell, source });
    receipt = buildReceipt({ turnId, changes, foreign }, untracked || pending.size > 0 || pendingShell);
    pending.clear();
    seen.clear();
    changes.length = 0; // The receipt retains only the endpoints required for undo.
    return receipt;
  }

  /** Read checkpointed and committed provenance without consuming pending evidence or closing capture. */
  function preview(): NativeTurnReceiptPreview {
    const hasPendingWrites = untracked || pending.size > 0 || lastCheckpoint.pendingShell;
    const currentReceipt = receipt ?? buildReceipt({ turnId, changes, foreign }, hasPendingWrites);
    return summarizeReceipt(currentReceipt, baseline);
  }

  return { observe, checkpoint, committed, preview, finish };
}

function buildReceipt({ turnId, changes, foreign }: {
  turnId: string; changes: readonly TurnContentChange[]; foreign: ReadonlySet<string>;
}, untracked: boolean): TurnChangeReceipt {
  const attributed = changes.map(change => foreign.has(change.id) ? { ...change, interleaved: true as const } : change);
  return createTurnChangeReceipt({ turnId, changes: attributed }, untracked ? { untrackedChanges: true } : {});
}

function summarizeReceipt(receipt: TurnChangeReceipt, baseline: TurnTreeRevision): NativeTurnReceiptPreview {
  const createdPaths: string[] = [];
  const changedPaths: string[] = [];
  const current = new Map<string, TurnContentIdentity>();
  for (const change of receipt.changes) {
    const { id } = change;
    const before = beforeContent(change);
    const after = afterContent(change);
    current.set(id, readValue(baseline, id));
    // Evidence of a no-op can block undo, but does not make a path changed.
    if (sameTurnContent(before, after)) continue;
    (before === null ? createdPaths : changedPaths).push(id);
  }
  const undoAvailable = createdPaths.length + changedPaths.length > 0 && planTurnUndo({ receipt, current }).status !== 'blocked';
  return Object.freeze({ receipt, createdPaths: Object.freeze(createdPaths), changedPaths: Object.freeze(changedPaths), undoAvailable });
}

export type TurnUndoPlan =
  | { status: 'blocked'; conflicts: readonly string[]; untracked?: true }
  | { status: 'confirm'; paths: readonly string[] }
  | { status: 'ready'; writes: readonly { path: string; before: string | null; after: string }[];
      needsDelete: readonly string[]; binaryWrites?: readonly BinaryUndoWrite[] };

type BinaryUndoWrite = { path: string; before: TurnContentValue; after: Exclude<TurnContentValue, null> };

/** Pure inverse planning. The host binds confirmation and applies writes under revision CAS,
 * text and binary together.
 */
export function planTurnUndo({ receipt, current, approvedUnverifiedPaths, unverifiedPolicy }: {
  receipt: TurnChangeReceipt;
  // A binary current value needs only its hash and size to verify the receipt.
  current: ReadonlyMap<string, TurnContentIdentity>;
  /** Defaults to exact path confirmation. Ordinary restores still require matching current content. */
  unverifiedPolicy?: 'confirm' | 'block' | 'restore';
  approvedUnverifiedPaths?: readonly string[];
}): TurnUndoPlan {
  const conflicts = receipt.changes.filter(change => change.interleaved || !sameTurnContent(current.get(change.id), afterContent(change))).map(change => change.id);
  if (conflicts.length || receipt.untrackedChanges) {
    return { status: 'blocked', conflicts, ...(receipt.untrackedChanges && { untracked: true }) };
  }
  const paths = receipt.changes.filter(change => change.unverified).map(change => change.id);
  if (paths.length) {
    const deletions = receipt.changes.filter(change => beforeContent(change) === null && afterContent(change) !== null);
    if (deletions.length) return { status: 'blocked', conflicts: deletions.map(change => change.id) };
    if (unverifiedPolicy === 'block') return { status: 'blocked', conflicts: paths };
    if (unverifiedPolicy === 'restore') return restorePlan(receipt.changes);
  }
  if (!matchesApproval(paths, approvedUnverifiedPaths)) return { status: 'confirm', paths };
  return restorePlan(receipt.changes);
}

function matchesApproval(paths: readonly string[], approved: readonly string[] = []): boolean {
  // A stale approval carrying any additional path is invalid even if the remaining paths match.
  return paths.length === approved.length && paths.every(path => approved.includes(path));
}

function restorePlan(changes: readonly TurnContentChange[]): Extract<TurnUndoPlan, { status: 'ready' }> {
  const writes: { path: string; before: string | null; after: string }[] = [];
  const binaryWrites: BinaryUndoWrite[] = [];
  const needsDelete: string[] = [];
  for (const change of changes) {
    const path = change.id;
    const before = beforeContent(change);
    const after = afterContent(change);
    if (sameTurnContent(before, after)) continue;
    // Creation is reversed only through the host's separate delete authorization.
    if (before === null) needsDelete.push(path);
    else if (typeof before === 'string' && (after === null || typeof after === 'string')) {
      writes.push({ path, before: after, after: before });
    } else binaryWrites.push({ path, before: after, after: before });
  }
  return { status: 'ready', writes, needsDelete, ...(binaryWrites.length && { binaryWrites }) };
}
