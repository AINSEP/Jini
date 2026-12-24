import { createControllerStore } from '@jini-ai/core/admin-runtime';
import type { AgentPluginsApiPort } from '../ports.js';
import type { AgentPluginSummary, AgentPluginsState, AgentPluginActivationInput, AgentPluginDisableRequest } from '../models.js';
import { agentPluginSummary, AGENT_PLUGINS_READ, AGENT_PLUGINS_WRITE } from '../rules.js';
import { agentPluginsMessagesEn as m } from '../messages.en.js';
import { createOperatorAgentPluginsController, type OperatorAgentPluginsOptions } from './operator.controller.js';

interface LegacyControllerOptions {
  api: AgentPluginsApiPort;
  permissions?: readonly string[];
}

function isOperatorOptions(input: LegacyControllerOptions | OperatorAgentPluginsOptions): input is OperatorAgentPluginsOptions {
  // A host passing the existing file-capable API keeps its legacy controller behavior.
  return !('files' in input.api) && 'install' in input.api && 'uninstall' in input.api;
}

function createPluginActivationWriter(api: AgentPluginsApiPort, store: ReturnType<typeof createControllerStore<AgentPluginsState>>, { rowFor, canWrite, onAccepted, onRejected }: { rowFor: (id: string) => AgentPluginSummary | undefined; canWrite: () => boolean; onAccepted: () => void; onRejected: () => Promise<void> }) {
  return async function setEnabled(input: AgentPluginActivationInput, _optional = {}) {
    const row = rowFor(input.pluginId), state = store.getSnapshot();
    if (!canWrite() || !row || row.enabled === input.enabled || state.busyIds.includes(input.pluginId)) return false;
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
    } catch {
      store.set({ patch: { actionError: m.actionError } });
      // The server can save the switch and then fail a follow-up step: read what it holds now.
      await onRejected();
    }
    finally { store.set({ patch: { busyIds: store.getSnapshot().busyIds.filter(id => id !== input.pluginId) } }); }
    return false;
  }
}

function createLegacyAgentPluginsController({ api, permissions = [] }: LegacyControllerOptions) {
  const grants = new Set(permissions);
  const store = createControllerStore<AgentPluginsState>({ initial: { plugins: null, loading: false, error: null, actionError: null, busyIds: [], expandedIds: [], pendingDisable: null, inspectedId: null } });
  let generation = 0, revision = 0;
  const canRead = () => !store.signal.aborted && grants.has(AGENT_PLUGINS_READ);
  const canWrite = () => canRead() && grants.has(AGENT_PLUGINS_WRITE);
  const rowFor = (id: string) => store.getSnapshot().plugins?.find(p => p.pluginId === id);
  function acceptList({ plugins }: { plugins: readonly AgentPluginSummary[] }, _optional = {}) {
    const rows = Object.freeze(plugins.map(row => agentPluginSummary({ row })));
    const state = store.getSnapshot(), listed = (id: string | null | undefined) => rows.some(p => p.pluginId === id);
    const pendingStillEnabled = rows.some(p => p.pluginId === state.pendingDisable?.pluginId && p.enabled);
    store.set({ patch: { plugins: rows, inspectedId: listed(state.inspectedId) ? state.inspectedId : null, pendingDisable: pendingStillEnabled ? state.pendingDisable : null, expandedIds: state.expandedIds.filter(id => listed(id)) } });
  }
  async function load(_required: Record<string, never>, _optional = {}) {
    if (!canRead()) return;
    generation += 1;
    const ticket = generation, version = revision;
    store.set({ patch: { loading: true, error: null } });
    try {
      const plugins = await api.list({}, { signal: store.signal });
      // Older reads cannot overwrite accepted writes; each updated row replaces itself once.
      // Disposal bumps generation, so a current ticket also means the store is not disposed.
      if (ticket === generation && version === revision) acceptList({ plugins });
    } catch { if (ticket === generation) store.set({ patch: { error: m.loadError } }); }
    finally { if (ticket === generation) store.set({ patch: { loading: false } }); }
  }
  const setEnabled = createPluginActivationWriter(api, store, { rowFor, canWrite, onAccepted: () => { revision++; }, onRejected: () => load({}) });
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, load, setEnabled,
    requestDisable(input: AgentPluginDisableRequest, _optional = {}) {
      if (canWrite() && !store.getSnapshot().pendingDisable && rowFor(input.pluginId)?.enabled && !store.getSnapshot().busyIds.includes(input.pluginId)) store.set({ patch: { pendingDisable: { ...input } } });
    },
    cancelDisable(_required: Record<string, never>, _optional = {}) { const p = store.getSnapshot().pendingDisable; if (!p || store.getSnapshot().busyIds.includes(p.pluginId)) return;
      store.set({ patch: { pendingDisable: null } }); },
    async confirmDisable(_required: Record<string, never>, _optional = {}) {
      const pending = store.getSnapshot().pendingDisable;
      if (!pending || !canWrite() || !rowFor(pending.pluginId)?.enabled) { store.set({ patch: { pendingDisable: null } }); return false; }
      if (store.getSnapshot().busyIds.includes(pending.pluginId)) return false;
      // Explicit false, never invert a stale plugin object captured when the dialog opened.
      const accepted = await setEnabled({ pluginId: pending.pluginId, enabled: false });
      if (accepted) store.set({ patch: { pendingDisable: null } });
      return accepted;
    },
    toggleExpanded({ pluginId }: { pluginId: string }, _optional = {}) { if (!canRead() || !rowFor(pluginId)) return;
      const ids = store.getSnapshot().expandedIds; store.set({ patch: { expandedIds: ids.includes(pluginId) ? ids.filter(id => id !== pluginId) : [...ids, pluginId] } }); },
    inspect({ pluginId }: { pluginId: string }, _optional = {}) { if (canRead() && rowFor(pluginId)) store.set({ patch: { inspectedId: pluginId } }); },
    closeInspector(_required: Record<string, never>, _optional = {}) { store.set({ patch: { inspectedId: null } }); },
    dispose(_required: Record<string, never> = {}, _optional = {}) { generation++; store.set({ patch: { pendingDisable: null, inspectedId: null, busyIds: [] } }); store.dispose(); },
  };
}

export function createAgentPluginsController(input: OperatorAgentPluginsOptions): ReturnType<typeof createOperatorAgentPluginsController>;
export function createAgentPluginsController(input: LegacyControllerOptions, optional?: unknown): ReturnType<typeof createLegacyAgentPluginsController>;
export function createAgentPluginsController(input: LegacyControllerOptions | OperatorAgentPluginsOptions, _optional?: unknown) {
  return isOperatorOptions(input) ? createOperatorAgentPluginsController(input) : createLegacyAgentPluginsController(input);
}
