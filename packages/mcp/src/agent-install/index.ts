/**
 * @module @jini-ai/mcp/agent-install
 * Plans and applies registration of a stdio MCP server into external coding
 * agents' own configs (`<cli> mcp install <agent>`). Owns the agent-slug
 * registry, the install-plan shapes (CLI / JSON / manual), and the JSON-config
 * apply/remove primitives. Pure planning logic; no sibling MCP imports.
 */
export * from './install.js';
export { CHROME_DEVTOOLS_MCP_PRESET } from './chrome-devtools.js';

export { installOwnedJsonAgent, type OwnedJsonInstallFiles } from './owned-json-install.js';
export { createInheritedMcpPreparation, type InheritedMcpPreparation } from './inherited-preparation.js';
