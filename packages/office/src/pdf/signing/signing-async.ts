/** Signing over an asynchronous store. `signing.ts` is the synchronous SQLite counterpart. */
import { CommandRefusal, StaleInverseError } from '../command-errors.js';
import type { PdfApi } from '../index.js';
import type { PdfSigningBridge, PdfSigningDraft, PdfSigningImageLimits } from '../workspace.js';
import type { AsyncPdfSigningService, SigningBatchTarget } from '../core/pdf-signing-service.js';
import { createAsyncAccess, type AsyncAccess } from './async-access.js';
import { asyncFinisher } from './async-finish.js';
import type { AsyncPdfSigningStore, PdfSigningScope, PdfSigningSource } from './async-port.js';
import { createBlankCache } from './signing-blanks.js';
import { checkAppearance, planSigningBatch, undoSigningBatch, updatedDraft, validateNewPages } from './signing-fields.js';
import { createInspectionLookup, editablePageCount, fieldPlacer, requireExpectedSignature, signingLayout, signingSummary, value } from './signing-shared.js';

type Shared = { access: AsyncAccess; changed: () => void };
type DateLocale = (() => string) | undefined;

function draftUpdater({ access, changed, inspect, dateLocale, imageLimits, maxFields }: Shared & {
  inspect: ReturnType<typeof createInspectionLookup>; dateLocale: DateLocale; imageLimits?: PdfSigningImageLimits | undefined; maxFields?: number | undefined;
}): PdfSigningBridge['update'] {
  return async ({ id, revision, change }) => {
    await access.sourcePdf(id);
    await access.requireRevision(id, revision);
    if (change.action === 'add' || change.action === 'edit') validateNewPages(change, editablePageCount(await inspect(id)));
    await access.sourcePdf(id);
    const saved = await access.saved();
    const current = await access.requireRevision(id, revision);
    const result = await access.write(id, revision, updatedDraft({ current, change, saved, locale: dateLocale?.(), imageLimits, maxFields }));
    changed();
    return result;
  };
}

function batchPlanner(access: AsyncAccess, dateLocale: DateLocale, imageLimits?: PdfSigningImageLimits, maxFields?: number): AsyncPdfSigningService['planBatch'] {
  return async ({ id, revision, batch, expectedAppearance }) => {
    await access.sourcePdf(id);
    const saved = requireExpectedSignature(await access.saved(), expectedAppearance);
    return planSigningBatch(await access.requireRevision(id, revision), saved, batch, new Date().toISOString(), dateLocale?.(), imageLimits, maxFields);
  };
}

function batchApplier({ access, changed, plan }: Shared & { plan: AsyncPdfSigningService['planBatch'] }): AsyncPdfSigningService['applyBatch'] {
  return async (input: SigningBatchTarget) => {
    const { draft, updates, created } = await plan(input);
    await access.write(input.id, input.revision, draft);
    changed();
    return { draft, undo: async () => {
      const current = await access.draft(input.id);
      const restored = undoSigningBatch(current, updates, created);
      if (!restored || !await access.entry(input.id)) throw new StaleInverseError();
      await access.undoWrite(input.id, current.revision, restored);
      changed();
    } };
  };
}

function removableFields({ access, changed }: Shared) {
  const receipts = new Map<string, () => Promise<PdfSigningDraft>>();
  const removeField: AsyncPdfSigningService['removeField'] = async ({ id, revision, fieldId }) => {
    await access.sourcePdf(id);
    const before = await access.requireRevision(id, revision);
    const draft = await access.write(id, revision, updatedDraft({ current: before, change: { action: 'remove', fieldId }, saved: null }));
    changed();
    const key = id + ':' + fieldId;
    const undo = async () => {
      const current = await access.draft(id);
      if (!await access.entry(id) || current.signedCopy || JSON.stringify(current.fields) !== JSON.stringify(draft.fields)) throw new StaleInverseError();
      const restored = await access.undoWrite(id, current.revision, { ...current, fields: before.fields, appearances: before.appearances, revision: current.revision + 1 });
      receipts.delete(key);
      changed();
      return restored;
    };
    receipts.set(key, undo);
    return { draft, undo: async () => { await undo(); } };
  };
  const restoreField: AsyncPdfSigningService['restoreField'] = async ({ id, fieldId }) => {
    const undo = receipts.get(id + ':' + fieldId);
    if (!undo) throw new CommandRefusal('INPUT', 'This removed field is no longer available to undo.');
    try { return await undo(); }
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

function draftRestarter({ access, changed, forgetRemoved }: Shared & { forgetRemoved: (id: string) => void }): AsyncPdfSigningService['newDraft'] {
  return async ({ id, revision }) => {
    await access.sourcePdf(id);
    const before = await access.requireRevision(id, revision);
    if (!before.signedCopy) throw new CommandRefusal('INPUT', 'This PDF is not signed. Keep working on the current draft.');
    const draft = await access.write(id, revision, { revision: revision + 1, fields: [], appearances: {} });
    forgetRemoved(id);
    changed();
    return { draft, undo: async () => {
      if (!await access.entry(id) || (await access.draft(id)).revision !== draft.revision) throw new StaleInverseError();
      await access.undoWrite(id, draft.revision, { ...before, revision: draft.revision + 1 });
      changed();
    } };
  };
}

export function createAsyncPdfSigning({ scope, store, source, api, changed, dateLocale, imageLimits, maxFields }: {
  scope: PdfSigningScope; store: AsyncPdfSigningStore; source: PdfSigningSource; api: PdfApi; changed: () => void; dateLocale?: DateLocale; imageLimits?: PdfSigningImageLimits | undefined; maxFields?: number | undefined;
}): AsyncPdfSigningService {
  const access = createAsyncAccess({ scope, store, source });
  const read = access.file;
  const inspect = createInspectionLookup(api, read);
  const blanks = createBlankCache();
  const finish = asyncFinisher({ scope, store, access, api, changed });
  const plan = batchPlanner(access, dateLocale, imageLimits, maxFields);
  const { forgetRemoved, ...removal } = removableFields({ access, changed });
  return {
    inspect,
    pageCount: async (id) => (await inspect(id)).pageCount,
    state: async ({ id }) => {
      await access.sourcePdf(id);
      return { draft: await access.draft(id), saved: await access.saved() };
    },
    summary: async ({ id }) => signingSummary(await access.draft(id)),
    detect: async ({ id }) => {
      await access.sourcePdf(id);
      const file = await read(id);
      if (!file) throw new CommandRefusal('INPUT', 'PDF library item is unavailable.');
      return value(await api.detectSignFields(file));
    },
    layout: signingLayout(api, read, blanks),
    blank: blanks.read, placeFields: fieldPlacer(api, read), ...removal,
    newDraft: draftRestarter({ access, changed, forgetRemoved }),
    planBatch: plan,
    update: draftUpdater({ access, changed, inspect, dateLocale, imageLimits, maxFields }),
    applyBatch: batchApplier({ access, changed, plan }),
    finishBatch: (input, actor, authorize, signal) => finish(input, actor, signal, {
      batch: input.batch, authorize, plan: async () => (await plan(input)).draft,
      checkSaved: async () => requireExpectedSignature(await access.saved(), input.expectedAppearance),
    }),
    adopt: async ({ appearance }) => {
      checkAppearance(appearance, imageLimits);
      await store.saveSignature({ ...scope, appearance });
      changed();
    },
    finish,
  };
}
