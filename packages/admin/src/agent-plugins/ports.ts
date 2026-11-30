import { adminPort } from '@jini-ai/core/contracts/admin-module';
import type { AgentPluginActivationInput, AgentPluginSummary, AgentPluginFiles, AgentPluginRequestOptions, AgentPluginUninstallPreview } from './models.js';
/** Authenticated host lifecycle. Preview and uninstall must both recheck workspace ownership,
 * bundled origin and enabled dependents. Uninstall compares the confirmed digests atomically;
 * memory/data is retained unless deleteMemory is explicitly true. No endpoint is assumed here. */
export interface AgentPluginsLifecyclePort {
  previewUninstall(required: { readonly pluginId: string }, optional?: AgentPluginRequestOptions): Promise<AgentPluginUninstallPreview>;
  uninstall(required: { readonly pluginId: string; readonly confirmedPreview: AgentPluginUninstallPreview; readonly deleteMemory: boolean }, optional?: AgentPluginRequestOptions): Promise<{ readonly pluginId: string; readonly removedDigests: readonly string[] }>;
}
/** Host owns effects and authorization. Installed and the legacy embedded list share one workspace scope. */
export interface AgentPluginsApiPort {
  readonly lifecycle?: AgentPluginsLifecyclePort;
  list(required: Record<string, never>, optional?: AgentPluginRequestOptions): Promise<readonly AgentPluginSummary[]>;
  setEnabled(required: AgentPluginActivationInput, optional?: AgentPluginRequestOptions): Promise<AgentPluginSummary>;
  files(required: { readonly pluginId: string }, optional?: AgentPluginRequestOptions): Promise<AgentPluginFiles>;
}
export interface AgentPluginsTransportPort {
  request<T>(required: { readonly path: string; readonly method: 'GET' | 'PATCH'; readonly body?: unknown }, optional?: AgentPluginRequestOptions): Promise<T>;
}
export const agentPluginsApiToken = adminPort<AgentPluginsApiPort, 'admin.agent-plugins.api'>({ id: 'admin.agent-plugins.api' });
