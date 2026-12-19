import { createTurnChangeReceipt, type TurnChangeReceipt, type TurnContentChange } from './turn-change-receipts.js';

export type NativeEvidence =
  | { kind: 'verified'; path: string; after: string | null }
  | { kind: 'unverified'; path: string; after: string | null }
  | { kind: 'untracked' };
export type TurnTreeRevision = { files: Readonly<Record<string, string>>; generation: number };
type Checkpoint = { source: TurnTreeRevision; canAttribute: boolean; pendingShell: boolean };
type NamedEvidence = Exclude<NativeEvidence, { kind: 'untracked' }>;

function readValue(files: TurnTreeRevision['files'], path: string): string | null {
  return Object.hasOwn(files, path) ? files[path]! : null;
}

function reconcile(path: string, checkpoint: Checkpoint, before: string | null, evidence: readonly NamedEvidence[]): TurnContentChange | undefined {
  const after = readValue(checkpoint.source.files, path);
  if (before === after && evidence.length === 0) return undefined;
  const last = evidence.at(-1);
  // A matching final read cannot disambiguate several writes observed against the same baseline.
  const unverified = evidence.length !== 1 || last?.kind !== 'verified';
  const interleaved = !checkpoint.canAttribute || (last !== undefined && last.after !== after);
  return { id: path, before, after, ...(unverified && { unverified: true }), ...(interleaved && { interleaved: true }) };
}

/** The host pairs each successful result to its pending use once, before reading immediate evidence. */
export function createNativeTurnCapture({ turnId, initial }: { turnId: string; initial: TurnTreeRevision }) {
  let baseline = { generation: initial.generation, files: { ...initial.files } };
  let lastCheckpoint = { canAttribute: false, pendingShell: false };
  let untracked = false;
  const seen = new Set<string>();
  const pending = new Map<string, NamedEvidence[]>();
  const changes: TurnContentChange[] = [];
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
    const paths = new Set([...Object.keys(baseline.files), ...Object.keys(source.files), ...pending.keys()]);
    for (const path of paths) {
      const change = reconcile(path, input, readValue(baseline.files, path), pending.get(path) ?? []);
      if (change) changes.push(change);
    }
    pending.clear();
    baseline = { generation: source.generation, files: { ...source.files } };
    lastCheckpoint = { canAttribute, pendingShell };
  }

  function finish({ source }: { source: TurnTreeRevision | undefined }): TurnChangeReceipt {
    if (receipt) return receipt;
    // A failed or obsolete final read cannot prove completion of outstanding writes.
    if (!source || source.generation < baseline.generation) untracked = true;
    else checkpoint({ ...lastCheckpoint, source });
    receipt = createTurnChangeReceipt({ turnId, changes }, {
      ...(untracked || pending.size > 0 || lastCheckpoint.pendingShell ? { untrackedChanges: true } : {}),
    });
    pending.clear();
    seen.clear();
    return receipt;
  }

  return { observe, checkpoint, finish };
}

export type TurnUndoPlan =
  | { status: 'blocked'; conflicts: readonly string[]; untracked?: true }
  | { status: 'confirm'; paths: readonly string[] }
  | { status: 'ready'; writes: readonly { path: string; before: string | null; after: string }[]; needsDelete: readonly string[] };

/** Pure inverse planning. The host binds confirmation and applies writes under revision CAS. */
export function planTurnUndo({ receipt, current, approvedUnverifiedPaths }: {
  receipt: TurnChangeReceipt;
  current: ReadonlyMap<string, string | null>;
  approvedUnverifiedPaths?: readonly string[];
}): TurnUndoPlan {
  const conflicts = receipt.changes.filter(change => change.interleaved || current.get(change.id) !== change.after).map(change => change.id);
  if (conflicts.length || receipt.untrackedChanges) {
    return { status: 'blocked', conflicts, ...(receipt.untrackedChanges && { untracked: true }) };
  }
  const paths = receipt.changes.filter(change => change.unverified).map(change => change.id);
  if (!matchesApproval(paths, approvedUnverifiedPaths)) return { status: 'confirm', paths };
  return restorePlan(receipt.changes);
}

function matchesApproval(paths: readonly string[], approved: readonly string[] = []): boolean {
  // A stale approval carrying any additional path is invalid even if the remaining paths match.
  return paths.length === approved.length && paths.every(path => approved.includes(path));
}

function restorePlan(changes: readonly TurnContentChange[]): Extract<TurnUndoPlan, { status: 'ready' }> {
  const writes: { path: string; before: string | null; after: string }[] = [];
  const needsDelete: string[] = [];
  for (const { id: path, before, after } of changes) {
    if (before === after) continue;
    // Creation is reversed only through the host's separate delete authorization.
    if (before === null) needsDelete.push(path);
    else writes.push({ path, before: after, after: before });
  }
  return { status: 'ready', writes, needsDelete };
}
