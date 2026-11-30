import { createAgentPluginUninstaller } from './agent-plugin-uninstall.controller.js';
import { createControllerStore } from '@jini-ai/core/admin-runtime';
import type { AgentPluginsApiPort } from '../ports.js';
import type { AgentPluginSummary, AgentPluginsState, AgentPluginActivationInput, AgentPluginDisableRequest } from '../models.js';
import { agentPluginSummary, AGENT_PLUGINS_READ, AGENT_PLUGINS_WRITE } from '../rules.js';
import { agentPluginsMessagesEn as m } from '../messages.en.js';

type Store = ReturnType<typeof createControllerStore<AgentPluginsState>>;
interface WriteContext {
  readonly api: AgentPluginsApiPort; readonly store: Store;
  readonly rowFor: (id: string) => AgentPluginSummary | undefined;
  readonly canWrite: () => boolean; readonly onAccepted: () => void;
}
function activationAllowed({ row, input, state }: { row: AgentPluginSummary; input: AgentPluginActivationInput; state: Readonly<AgentPluginsState> }, _optional = {}) {
  if (state.pendingUninstall?.pluginId === input.pluginId || row.providerPlugin) return false;
  if (!input.enabled) return !row.requiredBy?.length;
  return row.hostOk !== false && row.maturity !== 'soon' && !row.missingRequires?.length;
}
function createPluginActivationWriter({ api, store, rowFor, canWrite, onAccepted }: WriteContext, _optional = {}) {
  return async function setEnabled(input: AgentPluginActivationInput, _options = {}) {
    const row = rowFor(input.pluginId), state = store.getSnapshot();
    if (!canWrite() || !row || row.enabled === input.enabled || state.busyIds.includes(input.pluginId)) return false;
    if (!activationAllowed({ row, input, state })) return false;
    store.set({ patch: { busyIds: [...state.busyIds, input.pluginId], actionError: null } });
    try {
      const updated = await api.setEnabled(input, { signal: store.signal });
      if (store.signal.aborted) return false;
      if (updated.pluginId !== input.pluginId) throw new Error('Invalid activation response');
      onAccepted();
      // No optimistic flip: independent rows always splice into the newest snapshot.
      // rowFor found this row above and plugins is never reset to null, so the list exists here.
      const current = store.getSnapshot();
      store.set({ patch: { plugins: Object.freeze(current.plugins!.map(p => p.pluginId === updated.pluginId ? agentPluginSummary({ row: updated }) : p)) } });
      return true;
    } catch { store.set({ patch: { actionError: m.actionError } }); }
    finally { store.set({ patch: { busyIds: store.getSnapshot().busyIds.filter(id => id !== input.pluginId) } }); }
    return false;
  };
}
function acceptList({ store, plugins }: { store: Store; plugins: readonly AgentPluginSummary[] }, _optional = {}) {
  const rows = Object.freeze(plugins.map(row => agentPluginSummary({ row })));
  const state = store.getSnapshot(), listed = (id: string | null | undefined) => rows.some(p => p.pluginId === id);
  const pendingStillEnabled = rows.some(p => p.pluginId === state.pendingDisable?.pluginId && p.enabled);
  store.set({ patch: { plugins: rows, inspectedId: listed(state.inspectedId) ? state.inspectedId : null,
    pendingDisable: pendingStillEnabled ? state.pendingDisable : null,
    pendingUninstall: listed(state.pendingUninstall?.pluginId) ? state.pendingUninstall ?? null : null,
    expandedIds: state.expandedIds.filter(id => listed(id)) } });
}
function createPluginReader({ api, store, canRead }: { api: AgentPluginsApiPort; store: Store; canRead: () => boolean }, _optional = {}) {
  let generation = 0, revision = 0;
  return {
    onAccepted() { revision++; },
    invalidate() { generation++; },
    async load(_required: Record<string, never>, _options = {}) {
      if (!canRead()) return;
      generation += 1;
      const ticket = generation, version = revision;
      store.set({ patch: { loading: true, error: null } });
      try {
        const plugins = await api.list({}, { signal: store.signal });
        // Older reads cannot overwrite accepted writes; each updated row replaces itself once.
        // Disposal bumps generation, so a current ticket also means the store is not disposed.
        if (ticket === generation && version === revision) acceptList({ store, plugins });
      } catch { if (ticket === generation) store.set({ patch: { error: m.loadError } }); }
      finally { if (ticket === generation) store.set({ patch: { loading: false } }); }
    },
  };
}
function createDisableActions({ store, rowFor, canWrite, setEnabled }: Pick<WriteContext, 'store' | 'rowFor' | 'canWrite'> & { setEnabled: ReturnType<typeof createPluginActivationWriter> }, _optional = {}) {
  return {
    requestDisable(input: AgentPluginDisableRequest, _options = {}) {
      const state = store.getSnapshot(), row = rowFor(input.pluginId);
      if (!canWrite() || state.pendingUninstall || state.pendingDisable || !row?.enabled || state.busyIds.includes(input.pluginId)) return;
      if (activationAllowed({ row, input: { pluginId: input.pluginId, enabled: false }, state })) store.set({ patch: { pendingDisable: { ...input } } });
    },
    cancelDisable(_required: Record<string, never>, _options = {}) {
      const p = store.getSnapshot().pendingDisable;
      if (!p || store.getSnapshot().busyIds.includes(p.pluginId)) return;
      store.set({ patch: { pendingDisable: null } });
    },
    async confirmDisable(_required: Record<string, never>, _options = {}) {
      const pending = store.getSnapshot().pendingDisable;
      if (!pending || !canWrite() || !rowFor(pending.pluginId)?.enabled) { store.set({ patch: { pendingDisable: null } }); return false; }
      if (store.getSnapshot().busyIds.includes(pending.pluginId)) return false;
      // Explicit false, never invert a stale plugin object captured when the dialog opened.
      const accepted = await setEnabled({ pluginId: pending.pluginId, enabled: false });
      if (accepted) store.set({ patch: { pendingDisable: null } });
      return accepted;
    },
  };
}
export function createAgentPluginsController({ api, permissions = [] }: { api: AgentPluginsApiPort; permissions?: readonly string[] }, _optional = {}) {
  const grants = new Set(permissions);
  const store = createControllerStore<AgentPluginsState>({ initial: { plugins: null, loading: false, error: null, actionError: null, busyIds: [], expandedIds: [], pendingDisable: null, pendingUninstall: null, inspectedId: null } });
  const canRead = () => !store.signal.aborted && grants.has(AGENT_PLUGINS_READ);
  const canWrite = () => canRead() && grants.has(AGENT_PLUGINS_WRITE);
  const rowFor = (id: string) => store.getSnapshot().plugins?.find(p => p.pluginId === id);
  const reader = createPluginReader({ api, store, canRead });
  const context = { api, store, rowFor, canWrite, onAccepted: reader.onAccepted };
  const setEnabled = createPluginActivationWriter(context);
  return {
    ...createAgentPluginUninstaller(context), ...createDisableActions({ ...context, setEnabled }),
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load: reader.load, setEnabled,
    toggleExpanded({ pluginId }: { pluginId: string }, _options = {}) {
      if (!canRead() || !rowFor(pluginId)) return;
      const ids = store.getSnapshot().expandedIds;
      store.set({ patch: { expandedIds: ids.includes(pluginId) ? ids.filter(id => id !== pluginId) : [...ids, pluginId] } });
    },
    inspect({ pluginId }: { pluginId: string }, _options = {}) { if (canRead() && rowFor(pluginId)) store.set({ patch: { inspectedId: pluginId } }); },
    closeInspector(_required: Record<string, never>, _options = {}) { store.set({ patch: { inspectedId: null } }); },
    dispose(_required: Record<string, never> = {}, _options = {}) {
      reader.invalidate(); store.set({ patch: { pendingDisable: null, pendingUninstall: null, inspectedId: null, busyIds: [] } }); store.dispose();
    },
  };
}
