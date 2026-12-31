/**
 * @module @jini-ai/mcp
 * Import capabilities through the public barrel or declared stable subpaths; internal source
 * paths remain private so lifecycle, install, and hosting modules can move without consumer churn.
 * Explicit named exports expose the public surface and catch collisions. Hosting,
 * daemon I/O and auth propagation are documented at their respective owners below.
 */

export { mailboxTools } from './server/mailbox-tools.js';
export { startMcpHttpToolServer, createMcpHttpToolServerRuntime, MCP_HTTP_SESSION_MODE_SUPPORTED } from './server/http-tool-server.adapter.js';
export type { McpHttpToolServerHandle } from './server/http-tool-server.adapter.js';
export { buildToolIndex, handleToolCall, daemonCallOptions, errorResult, okResult, requireString, toolsToList, projectMcpRegistration } from './server/tool-protocol.js';
export type { McpToolDef } from './server/tool-protocol.js';
export { startRunTool, getRunTool, cancelRunTool, getActiveContextTool, listAgentsTool, RUN_TOOLS } from './server/tools/run-tools.js';
export { createToolCatalogTools, searchToolsTool, describeToolTool, TOOL_CATALOG_TOOLS, type ToolCatalogOptions } from './server/tools/tool-catalog-tools.js';
export type { CommandCatalogMember, ToolCatalogBinding } from './server/command-surface-types.js';
export { createCommandSurface, type CommandSurfaceHost } from './server/command-surface.js';
export type { CommandSurface } from './server/command-surface.js';
export { defineCommand } from './server/command-surface-types.js';
export { waitTool } from './server/tools/wait.js';
export type { CommandDefinition, CommandDispatch, CommandObservation, CommandSurfaceRequest, LiveCommands, UnavailableTool } from './server/command-surface-types.js';
export { META_TOOLS, COMMAND_SURFACE_GUIDANCE, scriptedCall } from './server/command-meta.js';
export { CommandRefusal } from './server/command-refusal.js';
export { createMcpHttpHandler, createNodeMcpHttpHandler, type NodeMcpHttpHandlerOptions } from './server/adapters/mcp-http-handler.js';
export type { McpHttpBodyRejection, McpHttpCommandSurface, McpHttpHandlerOptions } from './server/adapters/mcp-http-handler.js';
export { bindBrowserBridgeTools, type BrowserBridgeTools, type BrowserBridgeToolsInput } from './server/tools/browser-bridge-tools.js';
export { searchComponentsTool, describeComponentTool, COMPONENT_CATALOG_TOOLS } from './server/tools/component-catalog-tools.js';
export { installOwnedJsonAgent } from './agent-install/owned-json-install.js';
export { AGENT_SLUGS, isAgentSlug, planAgentInstall, applyJsonInstall, removeJsonInstall, verifyJsonAgentInstall } from './agent-install/install.js';
export type { McpLaunchSpec, AgentSlug } from './agent-install/install.js';
export { assembleRunToolHost } from './server/run-tool-host.js';

export { createMcpToolServer } from './server/tool-server.js';

export * from './core/index.js';
export * from './core/install-info.js';
export * from './client/css-url-refs.js';

export type { McpConfigFilesPort } from './core/config.js';

// Public capability bindings point straight at their canonical implementations.
export { createMcpIdleExitController, extractRelativeRefs, isTextualMime } from './client/client.js';
export { CHROME_DEVTOOLS_MCP_PRESET } from './agent-install/chrome-devtools.js';
export { DaemonHttpError, DaemonResponseTooLargeError, getDaemonJson, postDaemonJson } from './server/daemon-client.js';
export { buildResourceIndex, handleResourceRead, resourcesToList } from './server/resource-protocol.js';
export { activeContextResource, KERNEL_RESOURCES } from './server/resources/active-resource.js';
export { createSiteGuideResource } from './server/resources/site-guide-resource.js';
export { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool } from './server/tools/delegated-tool.js';

export { createInheritedMcpPreparation } from './agent-install/inherited-preparation.js';
export type { InheritedMcpPreparation } from './agent-install/inherited-preparation.js';
export type { OwnedJsonInstallFiles } from './agent-install/owned-json-install.js';
export type { IsOwnEntryOptions, PlanContext, CliInstallPlan, JsonInstallPlan, ManualInstallPlan, InstallPlan } from './agent-install/install.js';
export type { McpIdleTimerPort } from './client/client.js';
export type { McpToolServerRequiredArgs, McpToolServerOptions, McpToolServerHandle } from './server/tool-server.js';
export type { McpServerLike } from './server/adapters/sdk-server.js';
export type { McpTransportLike } from './server/ports.js';
export type { McpHttpToolServerRuntime, McpHttpToolServerOptions } from './server/http-tool-server.adapter.js';
export type { McpToolContext } from './server/tool-protocol.js';
export type { DaemonRequestOptions } from './server/daemon-client.js';
export type { McpResourceDef, McpResourceReadResult } from './server/resource-protocol.js';
export { DEFAULT_DELEGATED_TOOL_TIMEOUT_MS } from './server/tools/delegated-tool.js';
export type { CreateExecuteDelegatedToolToolRequiredArgs, CreateExecuteDelegatedToolToolOptions } from './server/tools/delegated-tool.js';
export type { DelegatedOperationReceipt } from '@jini-ai/protocol';
export type { RunToolHostInput, RunToolHostOptions, RunToolHost } from './server/run-tool-host.js';
export { createMcpClientAccess } from './server/client-access.js';
