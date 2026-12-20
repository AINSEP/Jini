import { OfficeError } from '../core/errors.js';
import type { SourceWritebackPort } from '../storage.js';
import type { Notes } from './notes.js';

/** Bind to the same host transaction as the document edit to keep both revisions atomic. */
export function bindNoteSourceWriteback(
  notes: Pick<Notes, 'get' | 'update'>,
  noteId: (ref: Parameters<SourceWritebackPort['writeback']>[0]['ref']) => string,
): SourceWritebackPort {
  return {
    async writeback({ ref, expectedRevision, content }) {
      const { updatedAt: _updatedAt, ...note } = notes.get({ id: noteId(ref) });
      // A no-op still checks the source revision so stale document edits cannot commit.
      if (note.revision !== expectedRevision) {
        throw new OfficeError('stale-revision', 'The source note changed. Reopen the document before saving.');
      }
      const revision = note.body === content ? note.revision : notes.update({ ...note, body: content }).revision;
      return { ref, row: content, revision, trashed: false };
    },
  };
}
