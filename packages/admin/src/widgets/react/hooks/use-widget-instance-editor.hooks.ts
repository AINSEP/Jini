import { blockPort } from '../../blocks.js';
import { useWidgetInstanceQuery } from './WidgetsQuery.hooks.js';
import type { AdminWidget, AdminWidgetType, AdminWidgetWhereUsed, WidgetsTranslate as Translate } from '../../models.js';
import type { DirtyGuard } from '../../../react/kit.js';
export interface WidgetInstanceEditorController {
  blocks?: AdminWidgetsPort | undefined;
  inTrash?: boolean;
  isNew: boolean;
  widget: AdminWidget | null;
  whereUsed: AdminWidgetWhereUsed;
  title: string;
  setTitle: (title: string) => void;
  config: Record<string, unknown>;
  setConfig: (config: Record<string, unknown>) => void;
  message: string | null;
  error: string | null;
  fieldErrors: Array<{ field: string; reason: string }>;
  loading: boolean;
  saving: boolean;
  /** The type this editor is configuring — the `?type=` query param while creating, the loaded
   *  widget's own type once one exists. `null` when neither is available. */
  widgetType: AdminWidgetType | null;
  save: () => Promise<void>;
  /** `useDirtyGuard`'s `confirmLeave` for the title/config pair — `WidgetInstanceEditor.tsx`'s back
   *  link calls it before leaving (Opus themes+widgets review, OPEN item 2: this editor previously
   *  had no unsaved-changes guard at all, unlike Posts/Pages). Always `true` with no prompt while
   *  `widget` is `null` (a brand-new, not-yet-saved widget) — same "nothing loaded to compare
   *  against yet" contract `useDirtyGuard`'s own doc describes; matches every other editor's
   *  identical carve-out. */
  confirmLeave: DirtyGuard["confirmLeave"];
  /** Bound translator — `WidgetInstanceEditor.tsx`'s only source of UI copy; see this file's own
   *  header. */
  t: Translate;
  /** Reads it again. */
  reload?: (() => unknown) | undefined;
}
import { useEffect, useRef } from 'react';
import { useDirtyGuard } from '../../../react/kit.js';
import { useWidgetsController } from './WidgetsPorts.hooks.js';
import { createWidgetInstanceEditorController, createWidgetEditorState } from '../../controllers/instance-editor.controller.js';
import type { AdminWidgetsPort, WidgetsEventsPort } from '../../ports.js';
import type { WidgetEditorParams, WidgetSlugRedirectPath } from '../../models.js';
import { widgetsEnglish } from '../../messages.en.js';
import { WIDGETS_LIBRARY_RESOURCE, widgetEntityKey } from '../../rules.js';
import { useWidgetsPorts, useWidgetsOptions } from './WidgetsPorts.hooks.js';
import { useWidgetsNavigate } from './navigation.hooks.js';
import { useLeaveWhenTrashed } from '../../../core/react/use-leave-when-trashed.js';
import { useAgentScreenEntry } from '../../../shell/hooks/use-agent-screen-context.hooks.js';
export function useWidgetInstanceEditor(
  { params, api, defaultConfig }: { params: WidgetEditorParams; api: AdminWidgetsPort; defaultConfig: (type: AdminWidgetType) => Record<string, unknown> },
  { t = widgetsEnglish, navigate, slugRedirectPath, events }: { events?: WidgetsEventsPort | undefined; t?: Translate | undefined; navigate?: ((path: string, options?: { replace?: boolean }) => void) | undefined; slugRedirectPath?: WidgetSlugRedirectPath | undefined } = {},
): WidgetInstanceEditorController {
  const cachedApi = useWidgetInstanceQuery({ api, widgetId: params.widgetId });
  const paramsRef = useRef(params);
  // Saves compare with the latest rendered identity, before a route effect can run.
  const renderedKey = useRef(widgetEntityKey({ params })); renderedKey.current = widgetEntityKey({ params });
  const latest = useRef({ t, navigate, slugRedirectPath }); latest.current = { t, navigate, slugRedirectPath };
  const { controller, snapshot } = useWidgetsController({ create: () => createWidgetInstanceEditorController({ api: cachedApi, params: paramsRef.current, defaultConfig }, {
    getEntityKey: () => renderedKey.current, t: key => latest.current.t(key), navigate: (path, options) => latest.current.navigate?.(path, options),
    slugRedirectPath: (base, id, item) => latest.current.slugRedirectPath?.(base, id, item) ?? null,
  }), dependencies: [cachedApi, defaultConfig] }, { start: ({ controller }) => { void controller.load(); } });
  useEffect(() => {
    if (paramsRef.current.widgetId === params.widgetId && paramsRef.current.widgetType === params.widgetType) return;
    paramsRef.current = params; controller?.setParams({ params });
  }, [controller, params.widgetId, params.widgetType]);
  useEffect(() => {
    if (!controller || !events || params.widgetId === null) return undefined;
    return events.subscribe({ resource: WIDGETS_LIBRARY_RESOURCE, onRefresh: () => { void controller.load({}, { checkOnly: true }); } });
  }, [controller, events, params.widgetId]);
  const state = snapshot ?? createWidgetEditorState({ params, defaultConfig });
  // Tells the assistant which widget "this widget" is, as the page editor does for the page a list opens.
  useAgentScreenEntry({ entry: screenEntry({ widget: state.inTrash ? null : state.widget, routeId: params.widgetId }) });
  // New unsaved widgets have no original to compare with and leave without a prompt.
  const { isDirty, confirmLeave } = useDirtyGuard({ current: { title: state.title, config: state.config }, original: state.widget ? { title: state.widget.title, config: state.widget.config } : null }, { host: window, translate: t });
  useLeaveWhenTrashed({ inTrash: state.inTrash, leaveIfClean: () => { if (!isDirty) latest.current.navigate?.('/widgets', { replace: true }); } });
  return { blocks: blockPort(api), ...state, widgetType: state.widgetType as AdminWidgetType | null, setTitle: title => controller?.setTitle({ title }), setConfig: config => controller?.setConfig({ config }), save: async () => { await controller?.save(); }, reload: () => controller?.load(), confirmLeave, t };
}
/** The saved widget this route names; a row from the previous route is not reported while the next loads. */
function screenEntry({ widget, routeId }: { widget: AdminWidget | null; routeId: string | null }) {
  if (!widget || (widget.id !== routeId && widget.slug !== routeId)) return null;
  return { kind: 'widget', id: widget.id, title: widget.title, slug: widget.slug, status: widget.status };
}
export function useWiredWidgetInstanceEditor(params: WidgetEditorParams): WidgetInstanceEditorController {
  const { widgetsApi: api, widgetsNavigation, widgetsEvents } = useWidgetsPorts();
  const { t, defaultConfig, slugRedirectPath, navigationBase = '/admin' } = useWidgetsOptions();
  const navigate = useWidgetsNavigate({ navigation: widgetsNavigation, navigationBase });
  return useWidgetInstanceEditor({ params, api, defaultConfig }, { t, navigate, slugRedirectPath, events: widgetsEvents });
}
