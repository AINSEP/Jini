/**
 * @module @jini-ai/mcp
 * Import capabilities through the public barrel or declared stable subpaths; internal source
 * paths remain private so lifecycle, install, and hosting modules can move without consumer churn.
 * Explicit named exports expose the public surface and catch collisions. Hosting,
 * daemon I/O and auth propagation are documented at their respective owners below.
 */

// ── client: stdio-server lifecycle ──────────────────────────────────────────
export { createMcpIdleExitController } from './client/client.js';

// ── server: the generic MCP tool-hosting mechanism + kernel-run tool defs ───
export {
  cancelRunTool,
  createMcpToolServer,
  startMcpHttpToolServer,
  createMcpHttpToolServerRuntime,
  daemonCallOptions,
  errorResult,
  getActiveContextTool,
  getDaemonJson,
  getRunTool,
  listAgentsTool,
  okResult,
  postDaemonJson,
  requireString,
  RUN_TOOLS,
  startRunTool,
  toolsToList,
  buildToolIndex,
  handleToolCall,
  DaemonResponseTooLargeError,
} from './server/index.js';
export type {
  DaemonRequestOptions,
  McpServerLike,
  McpToolContext,
  McpToolDef,
  McpToolServerHandle,
  McpHttpToolServerHandle,
  McpHttpToolServerRuntime,
  McpHttpToolServerOptions,
  McpToolServerOptions,
  McpTransportLike,
} from './server/index.js';

// ── server: the generic MCP resource surface + kernel resource defs ────────
export {
  activeContextResource,
  createSiteGuideResource,
  buildResourceIndex,
  handleResourceRead,
  KERNEL_RESOURCES,
  resourcesToList,
} from './server/index.js';
export type { McpResourceDef, McpResourceReadResult } from './server/index.js';

// ── server: the tool-catalog discovery defs (search_tools / describe_tool) ──
export { searchToolsTool, describeToolTool, TOOL_CATALOG_TOOLS } from './server/index.js';

// ── server: the component-catalog discovery defs (search_components / describe_component) ──
export { searchComponentsTool, describeComponentTool, COMPONENT_CATALOG_TOOLS } from './server/index.js';

// ── server: gap 3's MCP-callback delegated-tool-execution def ──────────────
export {
  createExecuteDelegatedToolTool,
  createExecuteReadonlyDelegatedToolTool,
  DEFAULT_DELEGATED_TOOL_TIMEOUT_MS,
} from './server/index.js';
export type { CreateExecuteDelegatedToolToolOptions } from './server/index.js';

// ── agent-install: register an MCP server into external agents ──────────────
export {
  AGENT_SLUGS,
  isAgentSlug,
  planAgentInstall,
  applyJsonInstall,
} from './agent-install/install.js';
export type {
  AgentSlug,
  McpLaunchSpec,
  PlanContext,
  CliInstallPlan,
  JsonInstallPlan,
  ManualInstallPlan,
  InstallPlan,
} from './agent-install/install.js';

export { CHROME_DEVTOOLS_MCP_PRESET } from './agent-install/chrome-devtools.js';
export { installOwnedJsonAgent, type OwnedJsonInstallFiles } from './agent-install/owned-json-install.js';

// Object-argument contracts and injected ports.
export type { McpIdleTimerPort } from './client/client.js';
export type { McpToolServerRequiredArgs } from './server/tool-server.js';
export type { CreateExecuteDelegatedToolToolRequiredArgs } from './server/tools/delegated-tool.js';
export { DaemonHttpError } from './server/daemon-client.js';

export { assembleRunToolHost } from './server/run-tool-host.js';
export type { RunToolHostInput, RunToolHostOptions, RunToolHost } from './server/run-tool-host.js';

export { MCP_HTTP_SESSION_MODE_SUPPORTED } from './server/http-tool-server.adapter.js';
