/**
 * @module @jini-ai/mcp
 * Import capabilities through the public barrel or declared stable subpaths; internal source
 * paths remain private so the core/client/install/hosting split can move without consumer churn.
 * Explicit named exports expose the public surface and catch collisions. Core binding, hosting,
 * daemon I/O and auth propagation are documented at their respective owners below.
 */

export { startMcpHttpToolServer, createMcpHttpToolServerRuntime, MCP_HTTP_SESSION_MODE_SUPPORTED } from './server/http-tool-server.adapter.js';
export type { McpHttpToolServerHandle } from './server/http-tool-server.adapter.js';
export { buildToolIndex, handleToolCall } from './server/tool-protocol.js';
export type { McpToolDef } from './server/tool-protocol.js';
export { getActiveContextTool } from './server/tools/run-tools.js';
export { searchToolsTool } from './server/tools/tool-catalog-tools.js';
export { searchComponentsTool, describeComponentTool } from './server/tools/component-catalog-tools.js';
export { installOwnedJsonAgent, planAgentInstall } from './agent-install/index.js';
export type { McpLaunchSpec, AgentSlug } from './agent-install/index.js';
export { assembleRunToolHost } from './server/run-tool-host.js';
