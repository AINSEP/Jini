import { describeLoadError } from '../../core/load-error.js';
import { createControllerStore, describeApiError } from '@jini-ai/core/admin-runtime';
import { widgetApiError } from '../rules.js';
import { widgetsEnglish } from '../messages.en.js';
import type { AdminWidgetsPort } from '../ports.js';
import type { AdminWidget, AdminWidgetType, WidgetsTranslate } from '../models.js';
export interface WidgetsLibraryState {
  widgets: AdminWidget[] | null; error: string | null; skippedCount: number; skippedIds: string[];
  createType: AdminWidgetType; pendingTrash: AdminWidget | null; trashingId: string | null;
}
/** Active-only library. Latest read wins across mount, refresh and write-triggered reads. */
export function createWidgetsLibraryController({ api }: { api: AdminWidgetsPort }, { t = widgetsEnglish }: { t?: WidgetsTranslate | undefined } = {}) {
  const store = createControllerStore<WidgetsLibraryState>({ initial: { widgets: null, error: null, skippedCount: 0, skippedIds: [], createType: 'text', pendingTrash: null, trashingId: null } });
  let generation = 0;
  const isLiveRead = ({ ticket }: { ticket: number }) => ticket === generation && !store.signal.aborted;
  /** A first load that succeeds on retry drops its own failure; a later refresh keeps a write's error. */
  function recoveredFirstLoad(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    return store.getSnapshot().widgets === null ? { error: null } : {};
  }
  async function load(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    generation += 1;
    const ticket = generation;
    try {
      // No includeInactive: trashed widgets belong to the shared Trash screen.
      const result = await api.listWidgets({}, { signal: store.signal });
      if (isLiveRead({ ticket })) store.set({ patch: { widgets: result.widgets, skippedCount: result.skippedCount ?? 0, skippedIds: result.skippedIds ?? [], ...recoveredFirstLoad() } });
    } catch (e) {
      if (isLiveRead({ ticket })) store.set({ patch: { error: describeLoadError({ e: widgetApiError({ error: e }) ?? e, fallback: t('failed to load widgets') }) } });
    }
  }
  async function confirmTrash(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const widget = store.getSnapshot().pendingTrash;
    if (!widget) return;
    store.set({ patch: { trashingId: widget.id, error: null } });
    try {
      await api.trashWidget({ id: widget.id }, { signal: store.signal });
      void load();
    } catch (error) {
      handleTrashFailure({ error });
    } finally {
      settleTrash({ widget });
    }
  }
  function handleTrashFailure({ error }: { error: unknown }, _optional: Record<string, never> = {}) {
    const e = widgetApiError({ error });
    if (e?.code === 'NOT_FOUND') void load();
    else store.set({ patch: { error: e?.code === 'TRASH_VERSION_CHANGED' ? t('This item changed since you loaded it. Reload and try again.') : describeApiError({ e: e ?? error, fallback: t('delete failed') }) } });
  }
  function settleTrash({ widget }: { widget: AdminWidget }, _optional: Record<string, never> = {}) {
    // A's completion cannot close a newly opened confirmation for B.
    const current = store.getSnapshot();
    store.set({ patch: { trashingId: current.trashingId === widget.id ? null : current.trashingId, pendingTrash: current.pendingTrash?.id === widget.id ? null : current.pendingTrash } });
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load, confirmTrash,
    setCreateType({ type }: { type: AdminWidgetType }, _optional: Record<string, never> = {}) { store.set({ patch: { createType: type } }); },
    requestTrash({ widget }: { widget: AdminWidget }, _optional: Record<string, never> = {}) { store.set({ patch: { error: null, pendingTrash: widget } }); },
    cancelTrash(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) { store.set({ patch: { pendingTrash: null } }); },
    dispose: store.dispose,
  };
}
