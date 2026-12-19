import type { IdGenerator } from '../primitives/index.js';

type PluginScope = { workspaceId: string; pluginId: string };
export type ApprovalActivation = { readonly id: string; readonly signal: AbortSignal };

function scopeKey({ workspaceId, pluginId }: PluginScope): string {
  return JSON.stringify([workspaceId, pluginId]);
}

/** Host-owned activation leases. Uninstall invalidates old approvals and aborts waiting consumers. */
export function createApprovalScopes({ ids }: { ids: IdGenerator }, _optional = {}) {
  const scopes = new Map<string, { activation: ApprovalActivation; controller: AbortController }>();
  return {
    activate(scope: PluginScope): ApprovalActivation {
      const key = scopeKey(scope);
      const existing = scopes.get(key);
      // Calls from the working activation share its lease until lifecycle revocation.
      if (existing) return existing.activation;
      const controller = new AbortController();
      const activation = Object.freeze({ id: ids.newId(), signal: controller.signal });
      scopes.set(key, { activation, controller });
      return activation;
    },
    revoke(scope: PluginScope): void {
      const key = scopeKey(scope);
      const existing = scopes.get(key);
      scopes.delete(key);
      existing?.controller.abort(new Error('The plugin activation was revoked'));
    },
  };
}
