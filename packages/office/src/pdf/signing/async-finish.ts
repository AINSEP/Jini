import { createHash } from 'node:crypto';
import { CommandRefusal } from '../command-errors.js';
import type { PdfApi } from '../index.js';
import type { PdfSigningDraft } from '../workspace.js';
import { requireReadyToFinish, type PdfSigningService, type SigningBatch } from '../core/pdf-signing-service.js';
import { requireLibraryId, staleDraft, type AsyncAccess } from './async-access.js';
import type { AsyncPdfSigningStore, PdfSigningScope } from './async-port.js';
import { signingOperationId } from './operation-id.js';
import { signedPdfBytes, signedPdfName } from './signing-shared.js';

type FinishInput = Parameters<PdfSigningService['finish']>[0];
export type AsyncBatchFinish = {
  batch: SigningBatch;
  authorize: () => void | Promise<void>;
  plan: () => Promise<PdfSigningDraft>;
  checkSaved: () => Promise<unknown>;
};
type Deps = { scope: PdfSigningScope; store: AsyncPdfSigningStore; access: AsyncAccess; api: PdfApi; changed: () => void };

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function sourceFile(access: AsyncAccess, id: string) {
  await access.sourcePdf(id);
  const file = await access.file(id);
  if (!file || file.signed) throw new CommandRefusal('INPUT', 'The original PDF is unavailable.');
  return file;
}

function matchingPublication(current: PdfSigningDraft, publishedId: string): PdfSigningDraft {
  if (current.signedCopy?.id !== publishedId) throw staleDraft();
  return current;
}

/** A retry whose first reply was lost: the draft has moved on because this very signing was published. */
async function publishedDraft({ store, scope: { workspaceId } }: Deps, current: PdfSigningDraft, operationId: string) {
  const published = await store.findPublished({ workspaceId, operationId });
  if (!published) throw staleDraft();
  return matchingPublication(current, requireLibraryId(published.id));
}

function auditFields({ fields }: PdfSigningDraft) {
  return fields.map(({ id, page, kind, signer, required, value }) => ({ id, page, kind, signer, required, at: value?.at }));
}

/** The last checks Jini can make: from here the host's transaction decides. */
async function lastChecks({ access, id }: { access: AsyncAccess; id: string }, { batch, signal }: { batch: AsyncBatchFinish | undefined; signal: AbortSignal | undefined }) {
  await batch?.authorize();
  await batch?.checkSaved();
  await access.sourcePdf(id);
  signal?.throwIfAborted();
}

export function asyncFinisher(deps: Deps) {
  const { scope, store, access, api, changed } = deps;
  return async ({ id, revision, values, includeCertificate, chatId }: FinishInput, actor: 'user' | 'agent', signal?: AbortSignal,
    batch?: AsyncBatchFinish) => {
    const file = await sourceFile(access, id);
    await batch?.authorize();
    const sourceHash = sha256(file.bytes);
    const operationId = signingOperationId({ ...scope, sourceId: id, revision, sourceHash,
      includeCertificate: Boolean(includeCertificate), values: values ?? {}, batch: batch?.batch ?? null });
    const current = await access.draft(id);
    if (current.revision !== revision) return publishedDraft(deps, current, operationId);
    if (!batch && current.signedCopy) return current;
    const draft = batch ? await batch.plan() : current;
    requireReadyToFinish(draft, actor);
    const certificate = { id: operationId, sourceHash, finalizedAt: new Date().toISOString() };
    const bytes = await signedPdfBytes({ api, file, draft, values, includeCertificate, certificate });
    const name = signedPdfName(file.name);
    await lastChecks({ access, id }, { batch, signal });
    const published = await store.publish({
      ...scope, operationId, sourceId: id, sourceSha256: sourceHash, expectedRevision: revision, name, bytes, sha256: sha256(bytes), chatId, signal,
      signedDraft: (signedId) => ({ ...draft, revision: revision + 1, appearances: {}, signedCopy: { id: signedId, name, status: 'local', signed: true } }),
      audit: { certificateId: certificate.id, actor, finalizedAt: certificate.finalizedAt, fields: auditFields(draft) },
    });
    const publishedId = requireLibraryId(published.id);
    changed();
    // A concurrent edit can advance the draft as soon as the publication commits.
    return matchingPublication(await access.draft(id), publishedId);
  };
}
