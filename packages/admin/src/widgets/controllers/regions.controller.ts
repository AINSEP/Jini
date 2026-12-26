import { describeLoadError } from '../../core/load-error.js';
import { createControllerStore, describeApiError } from '@jini-ai/core/admin-runtime';
import { widgetApiError } from '../rules.js';
import { widgetsEnglish } from '../messages.en.js';
import type { AdminWidgetsPort } from '../ports.js';
import type { AdminWidgetRegionBinding, WidgetsTranslate } from '../models.js';
export interface WidgetRegionsState { regions: AdminWidgetRegionBinding[] | null; error: string | null; newRegionKey: string; binding: boolean }
/** Region keys stay free text: no admin-listable theme registry exists. Latest refresh wins. */
export function createWidgetRegionsController({ api }: { api: AdminWidgetsPort }, { t = widgetsEnglish, navigate }: { t?: WidgetsTranslate | undefined; navigate?: ((path: string) => void) | undefined } = {}) {
  const store = createControllerStore<WidgetRegionsState>({ initial: { regions: null, error: null, newRegionKey: '', binding: false } });
  let generation = 0;
  async function load(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    generation += 1;
    const ticket = generation;
    try {
      const result = await api.listWidgetRegions({}, { signal: store.signal });
      if (ticket === generation && !store.signal.aborted) store.set({ patch: { regions: result.regions, ...(store.getSnapshot().regions === null ? { error: null } : {}) } });
    } catch (error) {
      if (ticket === generation && !store.signal.aborted) store.set({ patch: { error: describeLoadError({ e: widgetApiError({ error }) ?? error, fallback: t('failed to load regions') }) } });
    }
  }
  function recordBindError({ error }: { error: unknown }) {
    store.set({ patch: { error: describeApiError({ e: widgetApiError({ error }) ?? error, fallback: t('bind failed') }) } });
  }
  async function bind(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const { newRegionKey, binding } = store.getSnapshot();
    const regionKey = newRegionKey.trim();
    const isCurrent = () => !store.signal.aborted && store.getSnapshot().newRegionKey === newRegionKey;
    if (!regionKey || binding || store.signal.aborted) return;
    store.set({ patch: { binding: true, error: null } });
    try {
      await api.bindWidgetRegion({ regionKey }, { signal: store.signal });
      if (!isCurrent()) return;
      store.set({ patch: { newRegionKey: '' } });
      navigate?.(`/widgets/regions/${encodeURIComponent(regionKey)}`);
    } catch (error) {
      if (isCurrent()) recordBindError({ error });
    } finally { store.set({ patch: { binding: false } }); }
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load, bind,
    setNewRegionKey({ value }: { value: string }, _optional: Record<string, never> = {}) { store.set({ patch: { newRegionKey: value } }); },
    dispose: store.dispose,
  };
}
