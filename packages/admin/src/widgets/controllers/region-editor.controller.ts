import { describeLoadError } from '../../core/load-error.js';
import { createControllerStore } from '@jini-ai/core/admin-runtime';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { buildDraftPlacement, movePlacement, resolveWidgetRegionSaveError, widgetApiError } from '../rules.js';
import { widgetsEnglish } from '../messages.en.js';
import type { AdminWidgetsPort } from '../ports.js';
import type { AdminWidgetArea, AdminWidgetPlacement, WidgetsTranslate } from '../models.js';
interface WidgetRegionEditorState { area: AdminWidgetArea | null; placements: AdminWidgetPlacement[]; message: string | null; error: string | null; loading: boolean; saving: boolean }
/** One generation guards both load call sites (route changes and post-save rereads). */
export function createWidgetRegionEditorController({ api, regionKey: initialKey }: { api: AdminWidgetsPort; regionKey: string }, { t = widgetsEnglish }: { t?: WidgetsTranslate | undefined } = {}) {
  const store = createControllerStore<WidgetRegionEditorState>({ initial: { area: null, placements: [], message: null, error: null, loading: true, saving: false } });
  let regionKey = initialKey, generation = 0;
  const isLiveRead = ({ ticket }: { ticket: number }) => ticket === generation && !store.signal.aborted;
  async function load(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    if (store.getSnapshot().saving) return;
    await readRegion();
  }
  async function readRegion() {
    const ticket = ++generation;
    store.set({ patch: { loading: true, error: null, saving: false } });
    try {
      const result = await api.getWidgetRegion({ regionKey }, { signal: store.signal });
      if (isLiveRead({ ticket })) store.set({ patch: { area: result.area, placements: result.placements } });
    } catch (error) {
      if (isLiveRead({ ticket })) store.set({ patch: { error: describeLoadError({ e: widgetApiError({ error }) ?? error, fallback: t('failed to load region') }) } });
    } finally {
      if (isLiveRead({ ticket })) store.set({ patch: { loading: false } });
    }
  }
  function canEdit() {
    const { area, saving, loading } = store.getSnapshot();
    return area !== null && !saving && !loading && !store.signal.aborted;
  }
  function addPlacement({ widgetInstanceId }: { widgetInstanceId: string }, _optional: Record<string, never> = {}) {
    if (!canEdit()) return;
    const draft = buildDraftPlacement({ widgetInstanceId });
    store.set({ patch: { placements: [...store.getSnapshot().placements, draft] } });
    // A failed lookup keeps the draft saveable; the post-save reread supplies its title/type.
    void orFallback({ work: () => api.getWidget({ id: widgetInstanceId }, { signal: store.signal }).then(({ widget }) => {
      store.set({ patch: { placements: store.getSnapshot().placements.map(p => p.placementId === draft.placementId ? { ...p, widgetTitle: widget.title, widgetType: widget.widgetType } : p) } });
    }), fallback: undefined, step: 'read draft widget details' });
  }
  async function refreshAfterSave({ ticket, saved }: { ticket: number; saved: AdminWidgetArea }) {
    if (!isLiveRead({ ticket })) return;
    store.set({ patch: { area: saved, message: t('Saved · version {version}').replace('{version}', String(saved.version)) } });
    // A stale save must never mint a read generation that supersedes the new region's load.
    if (isLiveRead({ ticket })) await readRegion();
  }
  async function save(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const { area, placements, loading, saving } = store.getSnapshot();
    if (!area || loading || saving) return;
    const ticket = generation;
    store.set({ patch: { saving: true, message: null, error: null } });
    try {
      const { area: saved } = await api.mutateWidgetRegionPlacements({ regionKey, baseVersion: area.version, placements: placements.map(p => ({ placementId: p.placementId, widgetEntryId: p.widgetEntryId, enabled: p.enabled })) }, { signal: store.signal });
      await refreshAfterSave({ ticket, saved });
    } catch (error) {
      if (isLiveRead({ ticket })) store.set({ patch: { error: resolveWidgetRegionSaveError({ error }, { t }) } });
    } finally { if (isLiveRead({ ticket })) store.set({ patch: { saving: false } }); }
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load, save, addPlacement,
    setRegionKey({ regionKey: next }: { regionKey: string }, _optional: Record<string, never> = {}) {
      if (next !== regionKey) {
        regionKey = next;
        store.set({ patch: { area: null, placements: [], message: null } });
        void readRegion();
      } else {
        void load();
      }
    },
    removeAt({ placementId }: { placementId: string }, _optional: Record<string, never> = {}) { if (!canEdit()) return; store.set({ patch: { placements: store.getSnapshot().placements.filter(p => p.placementId !== placementId) } }); },
    moveAt({ index, direction }: { index: number; direction: -1 | 1 }, _optional: Record<string, never> = {}) { if (!canEdit()) return; store.set({ patch: { placements: movePlacement({ items: store.getSnapshot().placements, index, direction }) } }); },
    toggleEnabled({ placementId }: { placementId: string }, _optional: Record<string, never> = {}) { if (!canEdit()) return; store.set({ patch: { placements: store.getSnapshot().placements.map(p => p.placementId === placementId ? { ...p, enabled: !p.enabled } : p) } }); },
    dispose: store.dispose,
  };
}
