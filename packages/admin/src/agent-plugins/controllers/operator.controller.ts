import { createControllerStore } from '@jini-ai/core/admin-runtime';
import type { AgentPluginListRow } from '../models.js';
import type { AgentPluginAdminMutationPort, OperatorInstallSource } from '../ports.js';

export interface OperatorAgentPluginsState {
  readonly plugins: readonly AgentPluginListRow[] | null;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly actionError: unknown;
  readonly refreshError: unknown;
}

export interface OperatorAgentPluginsOptions {
  api: AgentPluginAdminMutationPort;
  subscribeExternalRefresh?(refresh: () => void): () => void;
}

export function createOperatorAgentPluginsController({ api, subscribeExternalRefresh }: OperatorAgentPluginsOptions) {
  const store = createControllerStore<OperatorAgentPluginsState>({
    initial: { plugins: null, busy: false, loading: false, actionError: null, refreshError: null },
  });
  let generation = 0;
  let refreshPending = false;
  const alive = () => !store.signal.aborted;

  async function reload(): Promise<void> {
    const ticket = ++generation;
    const current = () => alive() && ticket === generation;
    store.set({ patch: { loading: true, refreshError: null } });
    try {
      const plugins = await api.list();
      // A mutation invalidates any list issued before its publication boundary.
      if (current()) store.set({ patch: { plugins } });
    } catch (error) {
      if (current()) store.set({ patch: { refreshError: error } });
    } finally {
      if (current()) store.set({ patch: { loading: false } });
    }
  }

  async function refresh(): Promise<void> {
    if (!alive()) return;
    // A notification during publication is covered by the mutation's authoritative reload.
    if (store.getSnapshot().busy) { refreshPending = true; return; }
    await reload();
  }

  async function invoke(mutation: () => Promise<void>): Promise<boolean> {
    try {
      await mutation();
      return true;
    } catch (error) {
      // Preserve typed server errors even when the authoritative list also fails.
      if (alive()) store.set({ patch: { actionError: error } });
      return false;
    }
  }

  async function mutate(mutation: () => Promise<void>): Promise<boolean> {
    // Serialize actions so the visible list and action error refer to a single publication.
    if (!alive() || store.getSnapshot().busy) return false;
    generation++;
    store.set({ patch: { busy: true, actionError: null, loading: false } });
    const committed = await invoke(mutation);
    if (!alive()) return committed;
    refreshPending = false;
    await reload();
    if (!alive()) return committed;
    const trailingRefresh = refreshPending;
    refreshPending = false;
    store.set({ patch: { busy: false } });
    // An event during the final read may describe a newer publication than that read saw.
    if (trailingRefresh) await refresh();
    return committed;
  }

  const unsubscribe = subscribeExternalRefresh?.(() => { void refresh(); });
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    refresh,
    install: (source: OperatorInstallSource) => mutate(() => api.install({ source })),
    uninstall: (pluginId: string) => mutate(() => api.uninstall({ pluginId })),
    setEnabled: (pluginId: string, enabled: boolean) => mutate(() => api.setEnabled({ pluginId, enabled })),
    dispose() {
      if (!alive()) return;
      store.dispose();
      unsubscribe?.();
    },
  };
}
