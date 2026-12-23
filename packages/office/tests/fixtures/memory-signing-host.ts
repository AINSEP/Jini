import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createNodePdf } from '../../src/pdf/adapters/node.js';
import { CommandRefusal } from '../../src/pdf/command-errors.js';
import type { PdfLibraryFile } from '../../src/pdf/core/pdf-library.js';
import type { PdfSignatureAppearance } from '../../src/pdf/index.js';
import type { AsyncPdfSigningStore, PdfSigningPublication, PdfSigningScope, PdfSigningSource } from '../../src/pdf/signing/async-port.js';
import { createAsyncPdfSigning } from '../../src/pdf/signing/signing-async.js';
import type { PdfSigningDraft } from '../../src/pdf/workspace.js';

export const sourceId = '00000000-0000-4000-8000-000000000001';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const key = (...parts: string[]) => parts.join('/');
/** A real database answers on a later turn. */
const later = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** A host's side of the port, kept in maps. `publish` is one transaction: it has no await after its checks. */
export async function memorySigningHost() {
  const bytes = new Uint8Array(await readFile(new URL('../../fixtures/pdf/simple.pdf', import.meta.url)));
  const drafts = new Map<string, PdfSigningDraft>();
  const signatures = new Map<string, PdfSignatureAppearance>();
  const files = new Map<string, PdfLibraryFile>(['north', 'south'].map((workspaceId) =>
    [key(workspaceId, sourceId), { id: sourceId, name: 'Original.pdf', status: 'local', bytes }]));
  const published = new Map<string, string>();
  const audits: PdfSigningPublication['audit'][] = [];
  const publications: PdfSigningPublication[] = [];
  const hooks = {
    beforeCommit: async () => {},
    afterCommit: () => {},
    newId: () => randomUUID() as string,
  };
  const commit = (input: PdfSigningPublication) => {
    const { workspaceId, operationId, sourceId: id } = input;
    const earlier = published.get(key(workspaceId, operationId));
    if (earlier) return { id: earlier };
    if ((drafts.get(key(workspaceId, id))?.revision ?? 0) !== input.expectedRevision) {
      throw new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
    }
    if (hash(files.get(key(workspaceId, id))!.bytes) !== input.sourceSha256) throw new CommandRefusal('CHANGED', 'The source PDF changed while signing.');
    input.signal?.throwIfAborted();
    const signedId = hooks.newId();
    files.set(key(workspaceId, signedId), { id: signedId, name: input.name, status: 'local', signed: true, bytes: input.bytes });
    drafts.set(key(workspaceId, id), input.signedDraft(signedId));
    audits.push(input.audit);
    published.set(key(workspaceId, operationId), signedId);
    return { id: signedId };
  };
  const store: AsyncPdfSigningStore = {
    readDraft: async ({ workspaceId, id }) => { await later(); return structuredClone(drafts.get(key(workspaceId, id))); },
    writeDraft: async ({ workspaceId, id, expectedRevision, draft }) => {
      await later();
      if ((drafts.get(key(workspaceId, id))?.revision ?? 0) !== expectedRevision) return false;
      drafts.set(key(workspaceId, id), structuredClone(draft));
      return true;
    },
    readSignature: async ({ workspaceId, personId }) => signatures.get(key(workspaceId, personId)) ?? null,
    saveSignature: async ({ workspaceId, personId, appearance }) => {
      if (appearance) signatures.set(key(workspaceId, personId), appearance);
      else signatures.delete(key(workspaceId, personId));
    },
    findPublished: async ({ workspaceId, operationId }) => {
      const id = published.get(key(workspaceId, operationId));
      return id ? { id } : undefined;
    },
    publish: async (input) => {
      publications.push(input);
      await hooks.beforeCommit();
      const result = commit(input);
      hooks.afterCommit();
      return result;
    },
  };
  const source: PdfSigningSource = {
    entry: async ({ workspaceId, id }) => files.get(key(workspaceId, id)),
    read: async ({ workspaceId, id }) => files.get(key(workspaceId, id)),
  };
  const api = createNodePdf();
  const signer = (scope: PdfSigningScope) => createAsyncPdfSigning({ scope, store, source, api, changed: () => {} });
  const copies = (workspaceId: string) => [...files.entries()].filter(([path, file]) => path.startsWith(workspaceId + '/') && file.signed).length;
  return { store, source, signer, hooks, audits, publications, copies };
}
