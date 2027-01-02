import { withErrorCode } from '../../core/load-error.js';
import { rebaseDraft } from '../../core/rebase-draft.js';
import { createControllerStore } from '@jini-ai/core/admin-runtime';
import type { AdminSeoPort } from '../ports.js';
import { initialSeoEntryState, describeSeoError } from '../models.js';
import type { SeoEntryState, SeoEntryOverridesPatch, SeoTranslator, SeoErrorFormatter } from '../models.js';
import { overrideOrClear } from '../rules.js';

/** Partial edits remain distinct from resolved values, including explicit null clears. */
export function createSeoEntryController(
  { api, entryId }: { api: AdminSeoPort; entryId: string },
  { t = key => key, describeError = describeSeoError }: { t?: SeoTranslator | undefined; describeError?: SeoErrorFormatter | undefined } = {},
) {
  const store = createControllerStore<SeoEntryState>({ initial: initialSeoEntryState });
  let analyzeGeneration = 0;
  let saveRunning = false;
  async function load(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    store.set({ patch: initialSeoEntryState });
    try {
      const [resolved, analysis] = await Promise.all([api.getSeoEntry({ entryId }), api.analyzeSeoEntry({ entryId })]);
      store.set({ patch: { resolved, analysis } });
    } catch (error) { store.set({ patch: { loadError: withErrorCode({ text: describeError({ error, fallback: t('failed to load entry SEO data') }), e: error }) } }); }
  }
  function fieldValue<K extends keyof SeoEntryOverridesPatch>(
    { key, resolvedValue }: { key: K; resolvedValue: SeoEntryOverridesPatch[K] }, _optional: Record<string, never> = {},
  ): SeoEntryOverridesPatch[K] {
    const { touched } = store.getSnapshot();
    return key in touched ? touched[key] : resolvedValue;
  }
  // Normalize at the single sink rather than the eleven input handlers: a future field cannot
  // silently miss the clear-override behavior. An untouched field remains absent from the PUT.
  function setField<K extends keyof SeoEntryOverridesPatch>(
    { key, value }: { key: K; value: SeoEntryOverridesPatch[K] }, _optional: Record<string, never> = {},
  ) {
    store.set({ patch: { touched: { ...store.getSnapshot().touched, [key]: overrideOrClear({ value }) } } });
  }
  async function save(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const { touched } = store.getSnapshot();
    if (saveRunning || Object.keys(touched).length === 0) return;
    saveRunning = true;
    store.set({ patch: { saving: true, saveError: null, notice: null } });
    try {
      const resolved = await api.putSeoEntry({ entryId }, touched);
      // An override edited since this save began is still unsaved; the ones it sent are done.
      const unsaved = rebaseDraft<SeoEntryOverridesPatch>({ current: store.getSnapshot().touched, sent: touched, saved: {} });
      store.set({ patch: { resolved, touched: unsaved, notice: t('Saved.') } });
      // Saving finishes with the PUT, before this best-effort analysis settles. A newer save's
      // analysis must supersede an earlier slow response (the source's 2026-09-07 race fix).
      analyzeGeneration += 1;
      const ticket = analyzeGeneration;
      void api.analyzeSeoEntry({ entryId }).then(analysis => {
        if (ticket === analyzeGeneration) store.set({ patch: { analysis } });
      }).catch(() => { /* analysis refresh is best-effort; the save already succeeded */ });
    } catch (error) { store.set({ patch: { saveError: describeError({ error, fallback: t('failed to save SEO overrides') }) } }); }
    finally { saveRunning = false; store.set({ patch: { saving: false } }); }
  }
  return { ...store, load, fieldValue, setField, save };
}
