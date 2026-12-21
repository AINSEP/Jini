import { CommandRefusal } from '../command-errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { StaleInverseError } from '../command-errors.js';
import { avoidPrintedText, type PdfApi, type PdfInspection, type PdfResult } from '../index.js';
import type { PdfSigningBridge, PdfSigningDraft } from '../workspace.js';
import type { PdfLibrary } from '../core/pdf-library.js';
import { appearanceKey, checkAppearance, planSigningBatch, undoSigningBatch, updatedDraft, validateNewPages } from './signing-fields.js';
import { requireReadyToFinish, type PdfSigningService, type SigningBatchTarget } from '../core/pdf-signing-service.js';
import { createBlankCache } from './signing-blanks.js';
import type { PdfSigningRepository } from './signing-store.js';

function value<T>(result: PdfResult<T>) {
  if (result.kind !== 'ok') throw new CommandRefusal('INPUT', result.message);
  return result.value;
}

function sourcePdf(library: PdfLibrary, id: string) {
  const entry = library.entry({ id });
  if (!entry) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
  if (entry.signed) throw new CommandRefusal('INPUT', 'Open the original PDF to work on the signing draft.');
  return entry;
}

function createInspectionLookup(api: PdfApi, library: PdfLibrary) {
  const inspections = new Map<string, Promise<PdfInspection>>();
  const inspect = async (id: string) => {
    const file = await library.read({ id });
    if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
    return value(await api.inspect(file));
  };
  return (id: string) => {
    const known = inspections.get(id);
    if (known) return known;
    if (inspections.size >= 32) inspections.delete(inspections.keys().next().value!);
    const result = inspect(id).catch((error: unknown) => {
      if (inspections.get(id) === result) inspections.delete(id);
      throw error;
    });
    inspections.set(id, result);
    return result;
  };
}

function editablePageCount({ encrypted, signed, xfa, acroFormFallback, pageCount }: PdfInspection) {
  if (encrypted || signed || (xfa && !acroFormFallback) || !pageCount) {
    throw new CommandRefusal('INPUT', 'This PDF is protected or does not support editing.');
  }
  return pageCount;
}

function finishSigning({ store, library, api, changed }: { store: PdfSigningRepository; library: PdfLibrary; api: PdfApi; changed: () => void }) {
  return async ({ id, revision, values, includeCertificate, chatId }: Parameters<PdfSigningService['finish']>[0], actor: 'user' | 'agent', signal?: AbortSignal,
    batch?: { draft: PdfSigningDraft; recheck: () => void }) => {
    const current = store.requireRevision({ id, revision });
    if (!batch && current.signedCopy) return current;
    const draft = batch?.draft ?? current;
    requireReadyToFinish(draft, actor);
    const file = await library.read({ id });
    if (!file || file.signed) throw new CommandRefusal('INPUT', 'The original PDF is unavailable.');
    const input = values && Object.keys(values).length ? value(await api.fillForm({ bytes: file.bytes, values })) : file.bytes;
    const certificate = { id: randomUUID(), sourceHash: createHash('sha256').update(file.bytes).digest('hex'), finalizedAt: new Date().toISOString() };
    const bytes = value(await api.signCopy({ bytes: input, fields: draft.fields, appearances: draft.appearances, certificate, includeCertificate }));
    const name = file.name.replace(/\.pdf$/iu, '').slice(0, 229) + '-signed.pdf';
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

function draftUpdater({ store, library, inspect, changed, dateLocale }: {
  store: PdfSigningRepository; library: PdfLibrary; inspect: ReturnType<typeof createInspectionLookup>; changed: () => void; dateLocale?: (() => string) | undefined;
}): PdfSigningBridge['update'] {
  return async ({ id, revision, change }) => {
    sourcePdf(library, id);
    store.requireRevision({ id, revision });
    if (change.action === 'add' || change.action === 'edit') validateNewPages(change, editablePageCount(await inspect(id)));
    sourcePdf(library, id);
    const result = store.write(id, updatedDraft({ current: store.requireRevision({ id, revision }), change, saved: store.saved(), locale: dateLocale?.() }));
    changed();
    return result;
  };
}

function fieldPlacer(api: PdfApi, library: PdfLibrary): PdfSigningService['placeFields'] {
  return async (id, fields) => {
    const file = await library.read({ id });
    if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
    const pages = [...new Set(fields.map(({ page }) => page))];
    const layout = value(await api.layout({ bytes: file.bytes, pages, forSigning: true, includeRules: fields.some(({ kind }) => kind === 'signature') }));
    const byPage = new Map(layout.map((page) => [page.page, page]));
    return fields.map((field) => {
      const page = byPage.get(field.page);
      const { x, y, width, height } = field;
      const rect = page && avoidPrintedText({ rect: { x, y, width, height }, kind: field.kind, page });
      if (!rect) throw new CommandRefusal('INPUT', 'There is no clear writing space near this field. Use pdf.find_text to choose another location.');
      return { ...field, ...rect };
    });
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

function signingLayout(api: PdfApi, library: PdfLibrary, blanks: ReturnType<typeof createBlankCache>): PdfSigningService['layout'] {
  return async ({ id, pages, includeRules }) => {
    const file = await library.read({ id });
    if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
    return blanks.remember(id, value(await api.layout({ bytes: file.bytes, pages, includeRules, forSigning: includeRules !== false })));
  };
}

export function createPdfSigning({ store, library, api, changed, dateLocale }: { store: PdfSigningRepository; library: PdfLibrary; api: PdfApi; changed: () => void; dateLocale?: (() => string) | undefined }): PdfSigningService {
  const inspect = createInspectionLookup(api, library);
  const blanks = createBlankCache();
  const finish = finishSigning({ store, library, api, changed });
  const { forgetRemoved, ...removal } = removableFields(store, library, changed);
  const checkSaved = (expectedAppearance?: string) => {
    const saved = store.saved();
    if (expectedAppearance !== undefined && expectedAppearance !== appearanceKey(saved)) throw new CommandRefusal('INPUT', 'The saved signature changed. Review the draft again.');
    return saved;
  };
  const plan = ({ id, revision, batch, expectedAppearance }: SigningBatchTarget) => {
    sourcePdf(library, id);
    return planSigningBatch(store.requireRevision({ id, revision }), checkSaved(expectedAppearance), batch, new Date().toISOString(), dateLocale?.());
  };
  return {
    inspect,
    pageCount: async (id: string) => (await inspect(id)).pageCount,
    state: ({ id }: { id: string }) => { sourcePdf(library, id); return { draft: store.read(id), saved: store.saved() }; },
    /** Signing progress for the PDFs list. Never includes signature appearances or values. */
    summary: ({ id }: { id: string }) => {
      const { fields, signedCopy } = store.read(id);
      const pending = signedCopy ? 0 : fields.filter(({ value }) => !value).length;
      return { fields: fields.length, pending, ...(signedCopy ? { signedCopyId: signedCopy.id } : {}) };
    },
    detect: async ({ id }: { id: string }) => {
      sourcePdf(library, id);
      const file = await library.read({ id });
      if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
      return value(await api.detectSignFields(file));
    },
    /** Text runs and blank lines (underscores and rules) with page-fraction bounds, to anchor fields. */
    layout: signingLayout(api, library, blanks),
    blank: blanks.read, placeFields: fieldPlacer(api, library), ...removal,
    newDraft: draftRestarter(store, library, changed, forgetRemoved),
    planBatch: plan,
    update: draftUpdater({ store, library, inspect, changed, dateLocale }),
    applyBatch: batchApplier({ store, library, plan, changed }),
    finishBatch: (input, actor, authorize, signal) => finish(input, actor, signal, { draft: plan(input).draft,
      recheck: () => { authorize(); checkSaved(input.expectedAppearance); } }),
    adopt: ({ appearance }: Parameters<PdfSigningBridge['adopt']>[0]) => {
      checkAppearance(appearance);
      store.adopt(appearance);
      changed();
    },
    finish,
  };
}
