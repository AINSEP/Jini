import type { createControllerStore } from '@jini-ai/core/admin-runtime';
import type { AgentPluginsApiPort } from '../ports.js';
import type { AgentPluginSummary, AgentPluginsState, AgentPluginUninstallPreview } from '../models.js';
import { agentPluginsMessagesEn as m } from '../messages.en.js';
import { humanizeAgentPluginId } from '../rules.js';

type Store = ReturnType<typeof createControllerStore<AgentPluginsState>>;
interface UninstallContext {
  readonly api: AgentPluginsApiPort;
  readonly store: Store;
  readonly canWrite: () => boolean;
  readonly onAccepted: () => void;
}
function removable({ row }: { row: AgentPluginSummary | undefined }, _optional = {}) {
  return row?.origin === 'operator-installed' && !row.providerPlugin && !row.requiredBy?.length;
}
function release({ store, pluginId }: { store: Store; pluginId: string }, _optional = {}) {
  store.set({ patch: { busyIds: store.getSnapshot().busyIds.filter(id => id !== pluginId) } });
}
function uninstallError({ error, pluginId }: { error: unknown; pluginId: string }, _optional = {}) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  const reasons = new Map<string, string>([
    ['AGENT_PLUGIN_CHANGED_SINCE_PREVIEW', m.changedPreview],
    ['AGENT_PLUGIN_REQUIRED', m.requiredForUninstall],
    ['AGENT_PLUGIN_NOT_UNINSTALLABLE', m.managedForUninstall],
    ['FORBIDDEN', m.removalForbidden],
    ['AGENT_PLUGIN_NOT_FOUND', m.removalNotFound],
  ]);
  // Only recognized reason codes enter UI copy; host messages may contain paths or credentials.
  const reason = typeof code === 'string' ? reasons.get(code) : undefined;
  return m.cannotUninstall.replace('{name}', humanizeAgentPluginId({ pluginId })).replace('{reason}', reason ?? m.removalFailed);
}
function validDigests({ digests }: { digests: readonly string[] }, _optional = {}) {
  return digests.length > 0 && new Set(digests).size === digests.length && digests.every(d => /^[a-f0-9]{64}$/.test(d));
}
function previewSnapshot({ value, pluginId }: { value: AgentPluginUninstallPreview; pluginId: string }, _optional = {}) {
  if (value.pluginId !== pluginId || !validDigests({ digests: value.archiveDigests })) {
    throw new Error('The uninstall preview did not identify the requested package archives');
  }
  return Object.freeze({ pluginId, versions: Object.freeze([...value.versions]), archiveDigests: Object.freeze([...value.archiveDigests]) });
}
function sameDigests({ left, right }: { left: readonly string[]; right: readonly string[] }, _optional = {}) {
  return [...left].sort().join('\n') === [...right].sort().join('\n');
}
function beginPreview({ api, store, canWrite, pluginId }: UninstallContext & { pluginId: string }, _optional = {}) {
  const state = store.getSnapshot();
  if (!canWrite() || !api.lifecycle || state.pendingDisable || state.pendingUninstall || state.busyIds.includes(pluginId)) return null;
  if (!removable({ row: state.plugins?.find(p => p.pluginId === pluginId) })) return null;
  const pending = Object.freeze({ pluginId, preview: null, deleteMemory: false });
  store.set({ patch: { pendingUninstall: pending, busyIds: [...state.busyIds, pluginId], actionError: null } });
  return pending;
}
function createUninstallPreviewer(context: UninstallContext, _optional = {}) {
  const { api, store } = context;
  return async function requestUninstall({ pluginId }: { pluginId: string }, _options = {}) {
    const pending = beginPreview({ ...context, pluginId });
    if (!pending) return false;
    try {
      const value = await api.lifecycle!.previewUninstall({ pluginId }, { signal: store.signal });
      if (store.signal.aborted || store.getSnapshot().pendingUninstall !== pending) return false;
      const preview = previewSnapshot({ value, pluginId });
      const row = store.getSnapshot().plugins?.find(p => p.pluginId === pluginId);
      if (!removable({ row })) { store.set({ patch: { pendingUninstall: null } }); return false; }
      store.set({ patch: { pendingUninstall: Object.freeze({ pluginId, preview, deleteMemory: false }) } });
      return true;
    } catch (error) {
      if (store.getSnapshot().pendingUninstall === pending) store.set({ patch: { pendingUninstall: null, actionError: uninstallError({ error, pluginId }) } });
      return false;
    } finally { release({ store, pluginId }); }
  };
}
function confirmedTarget({ api, store, canWrite }: UninstallContext, _optional = {}) {
  const state = store.getSnapshot(), pending = state.pendingUninstall;
  if (!canWrite() || !api.lifecycle || !pending?.preview) return null;
  if (state.busyIds.includes(pending.pluginId)) return null;
  const row = state.plugins?.find(p => p.pluginId === pending.pluginId);
  if (!removable({ row })) {
    // Consent never overrides newer provider/dependency policy metadata.
    const code = row?.requiredBy?.length ? 'AGENT_PLUGIN_REQUIRED' : 'AGENT_PLUGIN_NOT_UNINSTALLABLE';
    store.set({ patch: { pendingUninstall: null, actionError: uninstallError({ error: { code }, pluginId: pending.pluginId }) } }); return null;
  }
  return { ...pending, preview: pending.preview };
}
function createUninstallWriter(context: UninstallContext, _optional = {}) {
  const { api, store, onAccepted } = context;
  return async function confirmUninstall(_required: Record<string, never>, _options = {}) {
    const pending = confirmedTarget(context);
    if (!pending) return false;
    const { pluginId, preview: confirmedPreview, deleteMemory } = pending;
    const state = store.getSnapshot();
    store.set({ patch: { busyIds: [...state.busyIds, pluginId], actionError: null } });
    try {
      const result = await api.lifecycle!.uninstall({ pluginId, confirmedPreview, deleteMemory }, { signal: store.signal });
      if (store.signal.aborted) return false;
      if (result.pluginId !== pluginId || !sameDigests({ left: result.removedDigests, right: confirmedPreview.archiveDigests })) throw new Error('The host returned a different uninstall target');
      onAccepted();
      // Splice the latest snapshot so another row's accepted toggle is never lost.
      const current = store.getSnapshot();
      store.set({ patch: { plugins: Object.freeze(current.plugins!.filter(p => p.pluginId !== pluginId)), pendingUninstall: null,
        inspectedId: current.inspectedId === pluginId ? null : current.inspectedId,
        expandedIds: current.expandedIds.filter(id => id !== pluginId) } });
      return true;
    } catch (error) {
      store.set({ patch: { actionError: uninstallError({ error, pluginId }), pendingUninstall: null } }); return false;
    } finally { release({ store, pluginId }); }
  };
}
export function createAgentPluginUninstaller(context: UninstallContext, _optional = {}) {
  const { store } = context;
  return {
    requestUninstall: createUninstallPreviewer(context), confirmUninstall: createUninstallWriter(context),
    cancelUninstall(_required: Record<string, never>, _options = {}) {
      const state = store.getSnapshot(), pending = state.pendingUninstall;
      // A preview is read-only and can be cancelled; an in-flight deletion cannot be recalled.
      if (pending?.preview && state.busyIds.includes(pending.pluginId)) return;
      store.set({ patch: { pendingUninstall: null } });
    },
    setDeleteMemory({ checked }: { checked: boolean }, _options = {}) {
      const state = store.getSnapshot(), pending = state.pendingUninstall;
      if (!context.canWrite() || !pending?.preview || state.busyIds.includes(pending.pluginId)) return;
      store.set({ patch: { pendingUninstall: Object.freeze({ ...pending, deleteMemory: checked }) } });
    },
    canUninstall({ pluginId }: { pluginId: string }, _options = {}) {
      const state = store.getSnapshot();
      return context.canWrite() && !!context.api.lifecycle && removable({ row: state.plugins?.find(p => p.pluginId === pluginId) });
    },
  };
}
