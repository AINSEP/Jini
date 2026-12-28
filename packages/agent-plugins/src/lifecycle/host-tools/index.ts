/**
 * @file Public surface of `@jini-ai/agent-plugins/lifecycle/host-tools`: the host-facing Agent Plugin
 * tools that stay inside one domain (the skill tool, plugin search, plugin memory tools, write-note,
 * provider status and the plugin UI look). Anything that crosses domains or shows a card stays with the host, which
 * wires it through each domain's own contract.
 *
 * Each tool reaches the host through ports (`ports.ts`), never an import of a same-layer package.
 *
 * @agent-note A host that imports this entry must install the optional peer `semver`. Plugin search
 * (`search-tool.ts`) loads `../compatibility.js`, which imports it by value, so without it this
 * import fails with ERR_MODULE_NOT_FOUND for `semver`.
 */
export * from './ports.js';
export type { AgentPluginScopeResolver, AgentPluginScopeContext, ScopeActivationReads } from './scope.js';
export { listToolIdsHiddenForScope, type ScopeHiddenToolsRequired } from './scope-hidden-tools.js';
export { readPluginMaturity, readProviderPluginLink, readInstalledAgentPluginIdentity, UNTESTED_PLUGIN_GUIDANCE, type PluginMaturity } from './identity.js';
export {
  loadInstalledAgentPluginToolSources, agentPluginToolDerivedRisk, createAgentPluginToolGate, buildAgentPluginToolRegistrations,
  registerInstalledAgentPluginTools, toAgentPluginToolId,
  type AgentPluginSkillDetail, type AgentPluginToolSource, type AgentPluginToolIdentity, type AgentPluginToolGate,
} from './skill-tool.js';
export { listInstalledAgentPluginSkills, type InstalledAgentPluginSkill } from './list-skills.js';
export {
  agentPluginSearchToolCatalog, agentPluginSearchDerivedRisk, loadAgentPluginSearchCandidates, buildAgentPluginSearchRegistrations,
  type AgentPluginSearchToolDeps as AgentPluginSearchToolInput, type IdentifiedAgentPluginSearchCandidate,
} from './search-tool.js';
export { buildPluginMemoryRegistrations } from './memory-tools.js';
export { WRITE_PLUGIN_NOTE, pluginNoteToolCatalog, pluginNoteRisk, pluginNoteHandler } from './write-note-tool.js';

export { createProviderStatusTools, PROVIDER_STATUS_TOOL_ID, type ProviderStatusMessages, type ProviderStatusRow, type ProviderStatusPorts, type ProviderSettingFieldProjection } from './provider-status-tool.js';
export { PLUGIN_UI_SET_LOOK, pluginUiLookToolCatalog, pluginUiLookRisk, pluginUiLookHandler, type PluginLookPort, type PluginUiLookHandlerSources, type SetPluginUiLook } from './plugin-ui-look-tool.js';
