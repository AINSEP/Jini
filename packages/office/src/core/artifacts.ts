import { OfficeError } from './errors.js';
import { matchRevision, requireRow } from './rows.js';
import type { RevisionMatch, RevisionedTransaction, SourceRef, Versioned } from '../storage.js';

export function requireLive<Row, Ref extends string>(current: Versioned<Row, Ref>): void {
  // Trash keeps the revision for restore, but a trashed record cannot back publication or content reads.
  if (current.trashed) {
    throw new OfficeError('trashed', `Office record "${current.ref}" is in the trash.`);
  }
}

export async function matchSource<Content>(
  sources: RevisionedTransaction<Content, SourceRef>,
  match: RevisionMatch<SourceRef> | undefined,
): Promise<SourceRef | undefined> {
  // A standalone artifact has no source revision to validate.
  if (!match) return undefined;
  const current = await sources.read(match.ref);
  matchRevision(match.ref, match.expectedRevision, current?.revision ?? null);
  requireLive(requireRow(match.ref, current));
  return match.ref;
}
