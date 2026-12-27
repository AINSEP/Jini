import { deserialize } from 'node:v8';
import { sql, type RawBuilder } from 'kysely';
import { OfficeError } from '../../core/errors.js';
import { previewHistoryRetention, type HistoryRetentionPolicy } from '../../core/history-retention.js';
import type { HistoryEntry, OfficeRef } from '../../storage.js';
import { officeIo, type OfficeSqliteKernel } from './rows.js';

type Candidate = { seq: number; entry: Uint8Array };

type HistorySelection = {
  entity: string;
  ref: OfficeRef<string>;
  expectedRevision: number;
  policy?: HistoryRetentionPolicy | undefined;
  now: number;
  /** Undo and other revisions the host keeps reachable beyond normal history. */
  protectedRevisions: ReadonlySet<number>;
};

export interface HistoryRetentionApprovalRequest {
  readonly entity: string;
  readonly ref: OfficeRef<string>;
  readonly revisions: readonly number[];
}

function selectionKey({ entity, ref }: HistorySelection): RawBuilder<unknown> {
  // Use the same UTF-16 sort encoding as the row adapter, including opaque and empty references.
  return sql`entity = ${entity} AND ref = ${Buffer.from(ref, 'utf16le').swap16()}`;
}

function entryOf(row: Candidate): HistoryEntry {
  return deserialize(row.entry) as HistoryEntry;
}

async function plannedRows(kernel: OfficeSqliteKernel, selection: HistorySelection): Promise<Candidate[]> {
  const rows = await kernel.query(sql<{ seq: number | null; entry: Uint8Array | null }>`
    SELECT h.seq, h.entry FROM office_rows r
    LEFT JOIN office_history h ON h.entity = r.entity AND h.ref = r.ref
    WHERE r.entity = ${selection.entity} AND r.ref = ${Buffer.from(selection.ref, 'utf16le').swap16()}
    AND r.revision = ${selection.expectedRevision} ORDER BY h.seq
  `);
  // A user may edit or remove the document while the owner reviews the approval card.
  if (rows.length === 0) throw new OfficeError('stale-revision', 'The document changed. Review the saved history again.');
  const history = rows.filter((row): row is Candidate => row.seq !== null && row.entry !== null);
  const { now, policy, protectedRevisions } = selection;
  return previewHistoryRetention({
    history: history.map(entryOf), now, protectedRevisions, ...(policy ? { policy } : {}),
  }).map(offset => history[offset]!);
}

function samePlan(before: readonly Candidate[], after: readonly Candidate[]): boolean {
  return before.length === after.length && before.every((row, index) => {
    const current = after[index]!;
    return row.seq === current.seq && Buffer.from(row.entry).equals(current.entry);
  });
}

/** Ask for visible owner approval over the exact candidate revisions before removing any saved
 * versions. The host must bind this port to a human approval surface. No maintenance runs merely
 * by opening the database or registering its retention settings. */
export async function pruneSqliteOfficeHistory({
  kernel, selection, approve,
}: {
  kernel: OfficeSqliteKernel;
  selection: HistorySelection;
  approve(request: HistoryRetentionApprovalRequest): Promise<boolean>;
}): Promise<{ removed: number }> {
  // Neither consumer mutations during the approval wait nor later policy changes alter this request.
  const fixed: HistorySelection = {
    ...selection, ...(selection.policy ? { policy: { ...selection.policy } } : {}),
    protectedRevisions: new Set(selection.protectedRevisions),
  };
  const candidates = await officeIo('history retention preview', () => plannedRows(kernel, fixed));
  if (!candidates.length) return { removed: 0 };
  const approved = await approve({
    entity: fixed.entity, ref: fixed.ref, revisions: candidates.map(row => entryOf(row).revision),
  });
  // Only an explicit positive answer authorizes deletion.
  if (approved !== true) return { removed: 0 };
  return officeIo('history retention', () => kernel.transact(async () => {
    const current = await plannedRows(kernel, fixed);
    // Revalidate inside the write transaction so approval cannot cover newer snapshots or a new plan.
    if (!samePlan(candidates, current)) throw new OfficeError('stale-revision', 'The history changed. Review the saved history again.');
    const ids = JSON.stringify(candidates.map(row => row.seq));
    const deleted = await kernel.query(sql<{ seq: number }>`DELETE FROM office_history WHERE ${selectionKey(fixed)}
      AND seq IN (SELECT value FROM json_each(${ids})) RETURNING seq`);
    return { removed: deleted.length };
  }));
}
