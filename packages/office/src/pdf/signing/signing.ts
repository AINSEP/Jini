import { requireImmediateCheck } from '../deferred.js';
import { CommandRefusal } from '../command-errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { StaleInverseError } from '../command-errors.js';
import type { PdfApi } from '../index.js';
import type { PdfSigningBridge, PdfSigningDraft, PdfSigningImageLimits } from '../workspace.js';
import type { PdfLibrary } from '../core/pdf-library.js';
import { checkAppearance, planSigningBatch, undoSigningBatch, updatedDraft, validateNewPages } from './signing-fields.js';
import { requireReadyToFinish, type PdfSigningService, type SigningBatchTarget } from '../core/pdf-signing-service.js';
import { createBlankCache } from './signing-blanks.js';
import type { PdfSigningRepository } from './signing-store.js';
import { createInspectionLookup, editablePageCount, fieldPlacer, requireExpectedSignature, signedPdfBytes, signedPdfName, signingLayout, signingSummary, isSignedFrom, value } from './signing-shared.js';

function sourcePdf(library: PdfLibrary, id: string) {
  const entry = library.entry({ id });
  if (!entry) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
  if (entry.signed) throw new CommandRefusal('INPUT', 'Open the original PDF to work on the signing draft.');
  return entry;
}

function finishSigning({ store, library, api, changed }: { store: PdfSigningRepository; library: PdfLibrary; api: PdfApi; changed: () => void }) {
  return async ({ id, revision, values, includeCertificate, chatId }: Parameters<PdfSigningService['finish']>[0], actor: 'user' | 'agent', signal?: AbortSignal,
    batch?: { draft: PdfSigningDraft; recheck: () => void }) => {
    const found = store.read(id);
    // Signing advances the revision once, so this is a repeat of the Finish that made the copy.
    if (!batch && isSignedFrom(found, revision)) return found;
    const current = store.requireRevision({ id, revision });
    if (!batch && current.signedCopy) return current;
    const draft = batch?.draft ?? current;
    requireReadyToFinish(draft, actor);
    const file = await library.read({ id });
    if (!file || file.signed) throw new CommandRefusal('INPUT', 'The original PDF is unavailable.');
    const certificate = { id: randomUUID(), sourceHash: createHash('sha256').update(file.bytes).digest('hex'), finalizedAt: new Date().toISOString() };
    const bytes = await signedPdfBytes({ api, file, draft, values, includeCertificate, certificate });
    const name = signedPdfName(file.name);
    await library.addSigned({ id: certificate.id, file: { name, bytes }, link: chatId ? { kind: 'chat', targetId: chatId } : undefined, onInsert: (item) => {
      signal?.throwIfAborted();
      sourcePdf(library, id);
      // A publication can outlive the source read. Bind audit and output to the bytes actually signed.
      if (library.digest(id) !== certificate.sourceHash) {
        throw new CommandRefusal('CHANGED', 'The source PDF changed while signing. Open it and review the draft again.');
      }
      batch?.recheck();
      store.commit({ id, revision, item, certificate, actor, prepared: batch?.draft });
    } });
    changed();
    return store.read(id);
  };
}

function draftUpdater({ store, library, inspect, changed, dateLocale, imageLimits, maxFields }: {
  store: PdfSigningRepository; library: PdfLibrary; inspect: ReturnType<typeof createInspectionLookup>; changed: () => void; dateLocale?: (() => string) | undefined; imageLimits?: PdfSigningImageLimits | undefined; maxFields?: number | undefined;
}): PdfSigningBridge['update'] {
  return async ({ id, revision, change }) => {
    sourcePdf(library, id);
    store.requireRevision({ id, revision });
    if (change.action === 'add' || change.action === 'edit') validateNewPages(change, editablePageCount(await inspect(id)));
    sourcePdf(library, id);
    const result = store.write(id, updatedDraft({ current: store.requireRevision({ id, revision }), change, saved: store.saved(), locale: dateLocale?.(), imageLimits, maxFields }));
    changed();
    return result;
  };
}

function batchApplier({ store, library, plan, changed }: {
  store: PdfSigningRepository; library: PdfLibrary;
  plan: (input: SigningBatchTarget) => ReturnType<typeof planSigningBatch>; changed: () => void;
}): PdfSigningService['applyBatch'] {
  return (input) => {
    const { draft, updates, created } = plan(input);
    store.write(input.id, draft);
    changed();
    return { draft, undo: () => {
      const restored = undoSigningBatch(store.read(input.id), updates, created);
      if (!restored || !library.entry({ id: input.id })) throw new StaleInverseError();
      store.write(input.id, restored);
      changed();
    } };
  };
}

function removableFields(store: PdfSigningRepository, library: PdfLibrary, changed: () => void) {
  const receipts = new Map<string, () => PdfSigningDraft>();
  const removeField: PdfSigningService['removeField'] = ({ id, revision, fieldId }) => {
    sourcePdf(library, id);
    const before = store.requireRevision({ id, revision });
    const draft = store.write(id, updatedDraft({ current: before, change: { action: 'remove', fieldId }, saved: null }));
    changed();
    const key = id + ':' + fieldId;
    const undo = () => {
      const current = store.read(id);
      if (!library.entry({ id }) || current.signedCopy || JSON.stringify(current.fields) !== JSON.stringify(draft.fields)) throw new StaleInverseError();
      const restored = store.write(id, { ...current, fields: before.fields, appearances: before.appearances, revision: current.revision + 1 });
      receipts.delete(key);
      changed();
      return restored;
    };
    receipts.set(key, undo);
    return { draft, undo: () => { undo(); } };
  };
  const restoreField: PdfSigningService['restoreField'] = ({ id, fieldId }) => {
    const undo = receipts.get(id + ':' + fieldId);
    if (!undo) throw new CommandRefusal('INPUT', 'This removed field is no longer available to undo.');
    try { return undo(); }
    catch (error) {
      if (error instanceof StaleInverseError) throw new CommandRefusal('INPUT', 'The draft changed after the field was removed. The removal cannot be undone.');
      throw error;
    }
  };
  const forgetRemoved = (id: string) => {
    for (const key of receipts.keys()) if (key.startsWith(id + ':')) receipts.delete(key);
  };
  return { removeField, restoreField, forgetRemoved };
}

function draftRestarter(store: PdfSigningRepository, library: PdfLibrary, changed: () => void,
  forgetRemoved: (id: string) => void): PdfSigningService['newDraft'] {
  return (target) => {
    const { id, revision } = target;
    sourcePdf(library, id);
    const before = store.requireRevision(target);
    if (!before.signedCopy) throw new CommandRefusal('INPUT', 'This PDF is not signed. Keep working on the current draft.');
    const draft = store.write(id, { revision: revision + 1, fields: [], appearances: {} });
    forgetRemoved(id);
    changed();
    return { draft, undo: () => {
      if (!library.entry({ id }) || store.read(id).revision !== draft.revision) throw new StaleInverseError();
      store.write(id, { ...before, revision: draft.revision + 1 });
      changed();
    } };
  };
}

export function createPdfSigning({ store, library, api, changed, dateLocale, imageLimits, maxFields }: { store: PdfSigningRepository; library: PdfLibrary; api: PdfApi; changed: () => void; dateLocale?: (() => string) | undefined; imageLimits?: PdfSigningImageLimits | undefined; maxFields?: number | undefined }): PdfSigningService {
  const read = (id: string) => library.read({ id });
  const inspect = createInspectionLookup(api, read);
  const blanks = createBlankCache();
  const finish = finishSigning({ store, library, api, changed });
  const { forgetRemoved, ...removal } = removableFields(store, library, changed);
  const checkSaved = (expectedAppearance?: string) => requireExpectedSignature(store.saved(), expectedAppearance);
  const plan = ({ id, revision, batch, expectedAppearance }: SigningBatchTarget) => {
    sourcePdf(library, id);
    return planSigningBatch(store.requireRevision({ id, revision }), checkSaved(expectedAppearance), batch, new Date().toISOString(), dateLocale?.(), imageLimits, maxFields);
  };
  return {
    inspect,
    pageCount: async (id: string) => (await inspect(id)).pageCount,
    state: ({ id }: { id: string }) => { sourcePdf(library, id); return { draft: store.read(id), saved: store.saved() }; },
    summary: ({ id }: { id: string }) => signingSummary(store.read(id)),
    detect: async ({ id }: { id: string }) => {
      sourcePdf(library, id);
      const file = await library.read({ id });
      if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
      return value(await api.detectSignFields(file));
    },
    /** Text runs and blank lines (underscores and rules) with page-fraction bounds, to anchor fields. */
    layout: signingLayout(api, read, blanks),
    blank: blanks.read, placeFields: fieldPlacer(api, read), ...removal,
    newDraft: draftRestarter(store, library, changed, forgetRemoved),
    planBatch: plan,
    update: draftUpdater({ store, library, inspect, changed, dateLocale, imageLimits, maxFields }),
    applyBatch: batchApplier({ store, library, plan, changed }),
    finishBatch: (input, actor, authorize, signal) => finish(input, actor, signal, { draft: plan(input).draft,
      recheck: () => { requireImmediateCheck(authorize()); checkSaved(input.expectedAppearance); } }),
    adopt: ({ appearance }: Parameters<PdfSigningBridge['adopt']>[0]) => {
      checkAppearance(appearance, imageLimits);
      store.adopt(appearance);
      changed();
    },
    finish,
  };
}
