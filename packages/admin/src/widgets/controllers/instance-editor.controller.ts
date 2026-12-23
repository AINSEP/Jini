import { describeLoadError, isReadNotFound } from '../../core/load-error.js';
import { createControllerStore } from '@jini-ai/core/admin-runtime';
import { resolveWidgetSaveError, widgetApiError, widgetSlugRedirectPath, widgetEntityKey } from '../rules.js';
import { widgetsEnglish } from '../messages.en.js';
import type { AdminWidgetsPort } from '../ports.js';
import type { AdminWidget, AdminWidgetWhereUsed, AdminWidgetType, WidgetsTranslate, WidgetEditorParams, WidgetSlugRedirectPath } from '../models.js';
interface WidgetInstanceEditorState {
  inTrash: boolean; isNew: boolean; widget: AdminWidget | null; whereUsed: AdminWidgetWhereUsed; title: string;
  config: Record<string, unknown>; message: string | null; error: string | null;
  fieldErrors: Array<{ field: string; reason: string }>; loading: boolean; saving: boolean;
  widgetType: AdminWidgetType | null | undefined;
}
function applyWidgetReadFailure({ store, error, t, checkOnly }: {
  store: ReturnType<typeof createControllerStore<WidgetInstanceEditorState>>;
  error: unknown; t: WidgetsTranslate; checkOnly: boolean;
}) {
  if (store.getSnapshot().widget && isReadNotFound(error)) {
    store.set({ patch: { inTrash: true, message: null, error: t('This widget is in Trash. Your draft is still here.') } });
    return;
  }
  if (!checkOnly) {
    store.set({ patch: { error: describeLoadError({ e: widgetApiError({ error }) ?? error, fallback: t('failed to load widget') }) } });
  }
}

function canLoadWidget(state: WidgetInstanceEditorState, checkOnly: boolean): boolean {
  return !state.inTrash && (!checkOnly || Boolean(state.widget) && !state.loading);
}

async function loadExistingWidget(
  { api, store, t, ticket, requestedId, isLiveLoad, navigate, slugRedirectPath, checkOnly }: { api: AdminWidgetsPort; store: ReturnType<typeof createControllerStore<WidgetInstanceEditorState>>; t: WidgetsTranslate; ticket: number; requestedId: string; isLiveLoad: (input: { ticket: number }) => boolean; navigate: ((path: string, options?: { replace?: boolean }) => void) | undefined; slugRedirectPath: WidgetSlugRedirectPath | undefined; checkOnly: boolean },
  _optional: Record<string, never> = {},
) {
  if (!checkOnly) store.set({ patch: { loading: true, error: null } });
  try {
    const result = await api.getWidget({ id: requestedId }, { signal: store.signal });
    if (!isLiveLoad({ ticket }) || checkOnly) return;
    store.set({ patch: { widget: result.widget, title: result.widget.title, config: result.widget.config, whereUsed: result.whereUsed, widgetType: result.widget.widgetType } });
    // Replace rather than push: an old id bookmark should not add a Back-button stop.
    const redirect = widgetSlugRedirectPath({ requestedId, widget: result.widget }, { slugRedirectPath });
    if (redirect) navigate?.(redirect, { replace: true });
  } catch (error) {
    if (isLiveLoad({ ticket })) applyWidgetReadFailure({ store, error, t, checkOnly });
  } finally {
    if (isLiveLoad({ ticket })) store.set({ patch: { loading: false } });
  }
}

async function persistWidget(
  { api, store, isNew, widget, widgetType, title, config, savingFor, isLiveSave, navigate, t }: { api: AdminWidgetsPort; store: ReturnType<typeof createControllerStore<WidgetInstanceEditorState>>; isNew: boolean; widget: AdminWidget | null; widgetType: AdminWidgetType; title: string; config: Record<string, unknown>; savingFor: string; isLiveSave: (input: { savingFor: string }) => boolean; navigate: ((path: string, options?: { replace?: boolean }) => void) | undefined; t: WidgetsTranslate },
  _optional: Record<string, never> = {},
) {
  if (isNew) {
    const { widget: created } = await api.createWidget({ widgetType, title, config }, { signal: store.signal });
    // Creation intentionally navigates even if route identity changed while it was in flight.
    navigate?.(`/widgets/${created.slug}`);
  } else if (widget) {
    const { widget: saved } = await api.updateWidget({ id: widget.id, baseVersion: widget.version, title, config }, { signal: store.signal });
    if (!isLiveSave({ savingFor }) || store.getSnapshot().inTrash) return;
    store.set({ patch: { widget: saved, title: saved.title, config: saved.config, widgetType: saved.widgetType, message: t('Saved · version {version}').replace('{version}', String(saved.version)) } });
  }
}

/** Build fresh state at the caller's existing render/controller initialization boundary. */
export function createWidgetEditorState({ params, defaultConfig }: { params: WidgetEditorParams; defaultConfig: (type: AdminWidgetType) => Record<string, unknown> }, _optional: Record<string, never> = {}): WidgetInstanceEditorState {
  const isNew = params.widgetId === null;
  return {
    isNew, inTrash: false, widget: null, whereUsed: { count: 0, references: [] }, title: '',
    config: isNew ? defaultConfig(params.widgetType ?? 'text') : {}, message: null, error: null, fieldErrors: [],
    loading: !isNew, saving: false, widgetType: isNew ? params.widgetType : undefined,
  };
}

/** Editor identity includes both route params. Reads and saves cannot overwrite a different editor. */
export function createWidgetInstanceEditorController(
  { api, params: initialParams, defaultConfig }: { api: AdminWidgetsPort; params: WidgetEditorParams; defaultConfig: (type: AdminWidgetType) => Record<string, unknown> },
  { t = widgetsEnglish, navigate, slugRedirectPath, getEntityKey }: { t?: WidgetsTranslate | undefined; navigate?: ((path: string, options?: { replace?: boolean }) => void) | undefined; slugRedirectPath?: WidgetSlugRedirectPath | undefined; getEntityKey?: (() => string) | undefined } = {},
) {
  let params = initialParams;
  const currentKey = () => getEntityKey?.() ?? activeKey;
  let activeKey = widgetEntityKey({ params }), generation = 0;
  const store = createControllerStore({ initial: createWidgetEditorState({ params, defaultConfig }) });
  const isLiveLoad = ({ ticket }: { ticket: number }) => ticket === generation && !store.signal.aborted;
  const isLiveSave = ({ savingFor }: { savingFor: string }) => currentKey() === savingFor && !store.signal.aborted;
  async function load(_required: Record<string, never> = {}, { checkOnly = false } = {}) {
    if (!canLoadWidget(store.getSnapshot(), checkOnly)) return;
    generation += 1;
    const ticket = generation;
    if (params.widgetId === null) {
      store.set({ patch: createWidgetEditorState({ params, defaultConfig }) });
      return;
    }
    if (!checkOnly) store.set({ patch: { isNew: false, saving: false } });
    await loadExistingWidget({ api, store, t, ticket, requestedId: params.widgetId, isLiveLoad, navigate, slugRedirectPath, checkOnly });
  }
  const canApplySaveError = (savingFor: string) => isLiveSave({ savingFor }) && !store.getSnapshot().inTrash;
  async function save(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const { widgetType, isNew, widget, title, config, inTrash } = store.getSnapshot();
    if (!widgetType || inTrash) return;
    const savingFor = currentKey();
    store.set({ patch: { saving: true, message: null, error: null, fieldErrors: [] } });
    try {
      if (isNew || widget) await persistWidget({ api, store, isNew, widget, widgetType, title, config, savingFor, isLiveSave, navigate, t });
    } catch (error) {
      if (canApplySaveError(savingFor)) store.set({ patch: resolveWidgetSaveError({ error }, { t }) });
    } finally {
      if (isLiveSave({ savingFor })) store.set({ patch: { saving: false } });
    }
  }
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load, save, checkForTrash,
    setParams({ params: next }: { params: WidgetEditorParams }, _optional: Record<string, never> = {}) {
      params = next;
      activeKey = widgetEntityKey({ params });
      store.set({ patch: createWidgetEditorState({ params, defaultConfig }) });
      void load();
    },
    setTitle({ title }: { title: string }, _optional: Record<string, never> = {}) { store.set({ patch: { title } }); },
    setConfig({ config }: { config: Record<string, unknown> }, _optional: Record<string, never> = {}) { store.set({ patch: { config } }); },
    dispose: store.dispose,
  };
}
