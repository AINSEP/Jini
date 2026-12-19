import { adminPort } from '@jini-ai/core/contracts/admin-module';
import type { AgentPluginActivationInput, AgentPluginSummary, AgentPluginFiles, AgentPluginRequestOptions } from './models.js';
/** Host owns lifecycle effects and authorization. Both list tabs read this same workspace scope. */
export interface AgentPluginsApiPort {
  list(required: Record<string, never>, optional?: AgentPluginRequestOptions): Promise<readonly AgentPluginSummary[]>;
  setEnabled(required: AgentPluginActivationInput, optional?: AgentPluginRequestOptions): Promise<AgentPluginSummary>;
  files(required: { readonly pluginId: string }, optional?: AgentPluginRequestOptions): Promise<AgentPluginFiles>;
}
export interface AgentPluginsTransportPort {
  request<T>(required: { readonly path: string; readonly method: 'GET' | 'PATCH'; readonly body?: unknown }, optional?: AgentPluginRequestOptions): Promise<T>;
}
export const agentPluginsApiToken = adminPort<AgentPluginsApiPort, 'admin.agent-plugins.api'>({ id: 'admin.agent-plugins.api' });

export type OperatorInstallSource =
  | { kind: 'local-folder'; path: string }
  | { kind: 'zip-upload'; name: string; bytes: Uint8Array };

/** The host's operator route authorizes effects and derives install provenance. */
export interface AgentPluginAdminMutationPort {
  install(input: { source: OperatorInstallSource }): Promise<void>;
  uninstall(input: { pluginId: string }): Promise<void>;
  setEnabled(input: AgentPluginActivationInput): Promise<void>;
  list(): Promise<readonly import('./models.js').AgentPluginListRow[]>;
}
