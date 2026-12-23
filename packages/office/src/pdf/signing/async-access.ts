/** One person's view of an asynchronous signing store, with the refusals the services share. */
import { CommandRefusal, StaleInverseError } from '../command-errors.js';
import { pdfFileIdPattern, type PdfSigningDraft } from '../workspace.js';
import type { AsyncPdfSigningStore, PdfSigningScope, PdfSigningSource } from './async-port.js';

const libraryId = new RegExp(`^${pdfFileIdPattern}$`, 'u');

/** The host's store answered with a Library id that the PDF workspace and tools cannot open. */
export class PdfSigningLibraryIdError extends CommandRefusal {
  constructor(readonly libraryId: string) {
    super('UNAVAILABLE', `The signing store returned the Library id "${libraryId}". Library ids must be UUID v4, matching ${pdfFileIdPattern}.`);
  }
}

export function requireLibraryId(id: string) {
  if (!libraryId.test(id)) throw new PdfSigningLibraryIdError(id);
  return id;
}

export function staleDraft() {
  return new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
}

export function createAsyncAccess({ scope: { workspaceId, personId }, store, source }: {
  scope: PdfSigningScope; store: AsyncPdfSigningStore; source: PdfSigningSource;
}) {
  const entry = async (id: string) => source.entry({ workspaceId, id });
  const draft = async (id: string): Promise<PdfSigningDraft> =>
    await store.readDraft({ workspaceId, id }) ?? { revision: 0, fields: [], appearances: {} };
  return {
    entry, draft,
    file: (id: string) => source.read({ workspaceId, id }),
    sourcePdf: async (id: string) => {
      const found = await entry(id);
      if (!found) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
      if (found.signed) throw new CommandRefusal('INPUT', 'Open the original PDF to work on the signing draft.');
      return found;
    },
    requireRevision: async (id: string, revision: number) => {
      const current = await draft(id);
      if (current.revision !== revision) throw staleDraft();
      return current;
    },
    write: async (id: string, expectedRevision: number, next: PdfSigningDraft) => {
      if (!await store.writeDraft({ workspaceId, id, expectedRevision, draft: next })) throw staleDraft();
      return next;
    },
    undoWrite: async (id: string, expectedRevision: number, next: PdfSigningDraft) => {
      if (!await store.writeDraft({ workspaceId, id, expectedRevision, draft: next })) throw new StaleInverseError();
      return next;
    },
    saved: () => store.readSignature({ workspaceId, personId }),
  };
}

export type AsyncAccess = ReturnType<typeof createAsyncAccess>;
