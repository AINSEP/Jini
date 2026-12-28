/**
 * @file Public surface of `@jini-ai/agent-plugins/lifecycle/tools`: executable Agent Plugin tools.
 * A separate subpath because it needs the optional `@cfworker/json-schema` peer; consumers of
 * `./lifecycle` alone do not. The plugin tool contract arrives as host ports, never an import. See this folder's README.md.
 */
export { parseAgentPluginToolsFile, type AgentPluginToolDescriptor, type AgentPluginToolEffect } from './manifest.js';
export { defineAgentPluginToolContribution, type AgentPluginToolModule, type LoadedAgentPluginTool } from './definition.js';
export type { SandboxScriptCall, SandboxScriptRunner } from './sandboxed-tool.js';
export {
  WITHHELD_OUTPUT_MESSAGE, createIssuedTokenMemories, type IssuedTokenMemories,
  type AgentPluginToolCapabilities, type AgentPluginToolCapabilitiesPort, type AgentPluginToolCapabilityScope,
  type AgentPluginHttpUpload, type AgentPluginUploadCheckpoint, type AgentPluginHttpOptions, type AgentPluginLimitResult, type AgentPluginStateReader, type AgentPluginStateValue,
} from './capabilities.js';
export {
  createAgentPluginToolProjection, type AgentPluginToolDisclosure, type AgentPluginToolProjectionPorts,
  type AgentPluginAdditionalTool, type AgentPluginToolSnapshot, type AgentPluginContractTool, type AgentPluginToolInvocation,
} from './projection.js';
