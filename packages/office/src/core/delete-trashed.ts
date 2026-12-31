import type { RevisionedStore, RevisionMatch, Versioned } from './storage-contracts.js';
import { OfficeError } from './errors.js';
import { matchRevision, requireRow } from './rows.js';

function checkTrash<Row, Ref extends string>(ref: Ref, expected: number, value: Versioned<Row, Ref> | undefined) {
  const current = requireRow(ref, value);
  matchRevision(ref, expected, current.revision);
  if (!current.trashed) throw new OfficeError('invalid-data', 'Only trashed records can be permanently deleted.');
  return current;
}

/** Ask the host to approve permanent deletion of this exact trashed revision and its history.
 * Wait outside the transaction so the user can still restore the record while reviewing.
 * @complexity Two row reads and one transactional deletion including history. */
export async function deleteTrashedRow<Row, Ref extends string>(
  { store, ref, expectedRevision }: RevisionMatch<Ref> & { store: RevisionedStore<Row, Ref> },
  { confirm }: { confirm?: (record: Versioned<Row, Ref>) => Promise<{ confirmed: boolean }> } = {},
): Promise<void> {
  if (!confirm) throw new OfficeError('missing-capability', 'Permanent deletion requires host confirmation.');
  const current = checkTrash(ref, expectedRevision, await store.read(ref));
  if ((await confirm(current))?.confirmed !== true) throw new OfficeError('cancelled', 'Deletion was not approved.');
  await store.transact(async tx => {
    if (!tx.delete) throw new OfficeError('missing-capability', 'This store cannot permanently delete records.');
    checkTrash(ref, expectedRevision, await tx.read(ref));
    await tx.delete(ref, expectedRevision);
  });
}
