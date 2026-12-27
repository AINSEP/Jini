import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { PluginHostCopy } from "./plugin-host-copy.js";
import { pluginManagementToolIds } from "./plugin-tool-ids.js";
/** Plugin management declares tool shapes only; the host owns permissions and execution.
 * Both families require an explicit choice. Only uninstall asks for confirmation. Install has a separate catalog because it runs third-party code.
 * Risk is per tool ID: uninstall uses the worst family risk; enable can run schema DDL. */
/**
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * (`assistant/tool-registrations.ts`, which refuses to wire any tool lacking one). Required, not
 * optional — every entry in this catalog is wired.
 */
export type AgentToolDefinition = SharedAgentToolDefinition & { inputSchema: Readonly<Record<string, unknown>> };

/** The inventory tool takes no arguments. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

const setEnabledSchema = ({ copy }: { copy: PluginHostCopy }) => ({
  type: "object",
  additionalProperties: false,
  required: ["family", "pluginId", "enabled"],
  properties: {
    family: {
      type: "string",
      enum: ["site-runtime", "agent-plugin"],
      description:
        `Which plugin SYSTEM the id belongs to. Required, and never guessed — ${copy.productName} has two unrelated systems that share the word 'plugin'. ` +
        "Use 'agent-plugin' for an Agent Plugin (an agent-plugins.org package with a plugin.json, skills and an optional mcp.json — " +
        `anything search_agent_plugin_local returned, e.g. an image/video plugin). Use 'site-runtime' for a ${copy.sitePluginFormat} site/runtime plugin — ` +
        `anything ${copy.pluginListToolName} returned. If you did not get the id from one of those two tools, call the matching one first rather ` +
        "than picking a family.",
    },
    pluginId: {
      type: "string",
      minLength: 1,
      description:
        `The plugin id. For family 'site-runtime', as returned by ${copy.pluginListToolName}. For family 'agent-plugin', the plugin.json 'name' as ` +
        "returned by search_agent_plugin_local. An id that is not installed/discovered in THIS workspace is refused, and nothing is written.",
    },
    enabled: {
      type: "boolean",
      description:
        "true to enable, false to disable. Both take effect directly. Report a change only when the tool returns changed:true. " +
        "For family 'site-runtime', enabling a plugin whose " +
        "manifest declares a data module runs schema DDL against the live database (snapshot-protected, transactional schema changes" +
        ") and is refused unless the plugin's discovery status is 'valid'; disabling has no such precondition. For family 'agent-plugin', " +
        "enabling reports restartRequired:true for the legacy agent_plugin_<id> registration only. Load its guidance now with " +
        "load_agent_plugin and use agent_plugin_connect if it needs account sign-in. Continue with available tools; do not ask the person " +
        `to restart ${copy.productName} or claim an unavailable tool is ready.`,
    },
  },
} as const);

const uninstallSchema = ({ copy }: { copy: PluginHostCopy }) => ({
  type: "object",
  additionalProperties: false,
  required: ["family", "pluginId"],
  properties: {
    family: {
      type: "string",
      enum: ["site-runtime", "agent-plugin"],
      description:
        "Which plugin SYSTEM the id belongs to. Required, and never guessed — same rule as plugins_set_enabled's 'family' " +
        `argument, and the same reason: ${copy.productName} has two unrelated systems that share the word 'plugin'. Use 'agent-plugin' for an ` +
        "Agent Plugin (an agent-plugins.org package — anything search_agent_plugin_local returned). Use 'site-runtime' for a " +
        `${copy.sitePluginFormat} site/runtime plugin (anything ${copy.pluginListToolName} returned). If you did not get the id from one of those ` +
        "two tools, call the matching one first rather than picking a family.",
    },
    pluginId: {
      type: "string",
      minLength: 1,
      description:
        `The plugin id. For family 'site-runtime', as returned by ${copy.pluginListToolName} — must be a site-installed plugin (a ` +
        "built-in has no on-disk artifact to remove and this is refused). For family 'agent-plugin', the plugin.json 'name' as " +
        `returned by search_agent_plugin_local — must be installed in this workspace and not bundled with ${copy.productName}.`,
    },
  },
} as const);

function createPluginInventoryTool(): AgentToolDefinition {
  return {
    name: pluginManagementToolIds.list,
    purpose: "List installed site-runtime plugins and Agent Plugins with status and exports.",
    description: `Read the plugin inventory: every discovered site-runtime plugin (built-in and site-installed) and every installed Agent Plugin in this workspace.
Use when: You need to inspect installed plugins, find a plugin's family and ID, check enabled state, validation status, trust tier, conflicts, or list Agent Plugin skills and embeddable exports before enabling, uninstalling, or calling plugin tools.
Don't use when: You want to search local Agent Plugins by task or capability query — use search_agent_plugin_local instead. To turn a plugin on or off, use plugins_set_enabled; to install or remove a plugin, use plugins_install or plugins_uninstall.
Arguments: None ({}). Any supplied fields are rejected.
Returns: { plugins, agentPlugins }. Enabled site-runtime entries return id, name, version, source, trust tier, validation status, enabled state, validation errors, and conflicts; disabled site-runtime entries return { id, enabled: false, status, description }. Active Agent Plugins return { pluginId, version, archiveDigest, skills, exports }; inactive ones return { pluginId, enabled: false, description } (agentPlugins degrades to [] if Agent Plugin indexing fails). Both Agent Plugin row shapes include maturity when known.
Side effects: None — read-only discovery scan; changes no plugin state.
Fails when: Unexpected arguments are supplied (ToolInputError), caller lacks admin.plugins.read permission (ForbiddenError), or site-plugin discovery/activation storage fails.`,
    metadata: {
      search: {
        keywords: "plugins list inventory installed extensions site runtime agent plugins enabled status exports which plugins do i have available in my plugin list",
        queries: [
          "What plugins are installed on this site?",
          "Show me which plugins are enabled or disabled.",
        ],
      },
    },
    sideEffects: "none",
    authorization: { permission: "admin.plugins.read" },
    inputExample: {},
    inputSchema: NO_INPUT_SCHEMA,
  };
}

/** Read inventory before enabling or uninstalling; install is declared separately. */
export function createPluginAgentToolCatalog({ copy }: { copy: PluginHostCopy }, _optional = {}): AgentToolDefinition[] {
  return [
  createPluginInventoryTool(),
  {
    name: pluginManagementToolIds.setEnabled,
    purpose: "Enable or disable an installed site-runtime plugin or Agent Plugin.",
    description:
      `Turns an installed plugin ON or OFF. This covers BOTH of ${copy.productName}'s plugin systems.\n` +
      `Use when: The user asks to enable, disable, turn on, turn off, activate, or deactivate an installed ${copy.sitePluginFormat} site plugin (from ${copy.pluginListToolName}) or Agent Plugin (from search_agent_plugin_local), or when a needed installed plugin is currently off.\n` +
      `Don't use when: You do not yet know the plugin's family or ID — call ${copy.pluginListToolName} or search_agent_plugin_local first. To install or uninstall a plugin package, use plugins_install or plugins_uninstall instead. To sign an enabled Agent Plugin into an account, use agent_plugin_connect. To author site-local behavior, use plugin_source_create/open → write/edit → seal → enable.\n` +
      `Arguments: family (required: 'site-runtime' for a ${copy.sitePluginFormat} site plugin or 'agent-plugin' for an Agent Plugin), pluginId (required non-empty string from the matching list/search tool), and enabled (required boolean: true to turn on, false to turn off).\n` +
      "Returns: On success, { changed: true, cancelled: false, family, plugin | agentPlugin, warnings?, restartRequired, note } — report a change only when changed is true, and follow note (Agent Plugins load guidance with load_agent_plugin and may need account sign-in through agent_plugin_connect; site-runtime plugins support content filters, content types/fields, sdk.routes.add, sdk.tools.add, and sdk.widgets.add, and enabling sets restartRequired: true for contributed tools). Non-throwing refusals return { changed: false, cancelled, family, pluginId, restartRequired: false, reason, code?, providerPluginId?, note } with reason 'linked', 'host-incompatible', 'update-pending', 'activations-busy', 'activations-unreadable', or declined/abandoned confirmation.\n" +
      "Side effects: Mutates durable workspace activation state. Both switches run directly when no additional consent is needed. Enabling a site-runtime plugin with a data module runs live schema DDL (snapshot-protected, transactional schema changes). Enabling an Agent Plugin can provision MCP connections. For either family, disabling flips the activation flag back and takes effect immediately, lowering tool access while retaining saved Agent Plugin connection rows and credentials. Never installs or removes plugin packages.\n" +
      "Fails when: Input is not an object or family/pluginId/enabled is missing or invalid (ToolInputError), caller lacks admin.plugins.enable permission (ForbiddenError), pluginId is not installed or missing from discovery (ToolInputError), the installed plugin or access changed before commit (ToolInputError `PLUGINS_STALE_APPROVAL`), a site-runtime plugin's status is 'invalid'/'incompatible' or collides with another plugin's names (`PLUGINS_CONFLICT` via PluginConflictError), or activation storage fails.",
    metadata: {
      search: {
        keywords: "enable disable plugin turn on off activate deactivate toggle site runtime agent plugin switch plugins on or off agent-plugin agent-plugins extension addon add-on skill skills capability use it install already installed not active inactive",
        queries: [
          "Enable the plugin I just installed.",
          "Turn off this plugin in my workspace.",
          "Turn off the comments plugin.",
        ],
      },
    },
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.plugins.enable" },
    inputExample: { family: "site-runtime", pluginId: "example-plugin", enabled: false },
    usageNotes: `Use the matching family and ID from ${copy.pluginListToolName} or search_agent_plugin_local.`,
    inputSchema: setEnabledSchema({ copy }),
  },
  {
    name: pluginManagementToolIds.uninstall,
    purpose: "Uninstall a site-installed runtime plugin or workspace Agent Plugin after human confirmation.",
    description:
      `Uninstalls a plugin across both ${copy.productName} plugin systems after explicit human confirmation: moves a site-installed 'site-runtime' plugin to Admin Trash (restorable for 60 days) or permanently removes a workspace 'agent-plugin'.\n` +
      "Use when: The user explicitly asks to uninstall or remove a site-installed runtime plugin or a non-bundled workspace Agent Plugin.\n" +
      `Don't use when: You only want to disable a plugin (use plugins_set_enabled with enabled: false — required first everywhere a site-runtime plugin is enabled, and required for built-in or bundled plugins), inspect installed plugins (use ${copy.pluginListToolName} or search_agent_plugin_local), or install/replace a plugin (use plugins_install).\n` +
      `Arguments: family (required: 'site-runtime' for a ${copy.sitePluginFormat} site plugin from ${copy.pluginListToolName}, or 'agent-plugin' for an Agent Plugin from search_agent_plugin_local — never guessed) and pluginId (required non-empty string).\n` +
      "Returns: For confirmed site-runtime removal, { pluginId, trashed }; if declined, expired, abandoned, or changed during confirmation, returns { pluginId, uninstalled: false, cancelled, reason, note } (including reason 'changed-since-confirmation') instead of throwing. Agent Plugin removal returns the workspace Agent Plugin uninstall result.\n" +
      `Side effects: Always opens a human confirmation dialog first and removes nothing unless confirmed. For 'site-runtime', moves the shared on-disk plugin to Admin Trash across all workspaces (restorable for 60 days; only a human can delete permanently). For 'agent-plugin', permanently deletes the package and activation record from this workspace with no Trash inside ${copy.productName}.\n` +
      `Fails when: Input is not an object or family/pluginId is missing or invalid (ToolInputError), caller lacks admin.plugins.enable permission (ForbiddenError), site-runtime preview refuses an unknown plugin (PluginNotFoundError), built-in plugin (NotUninstallableError), or still-enabled plugin (EnabledError) before confirmation, or Agent Plugin uninstall refuses a plugin that is not installed or is BUNDLED with ${copy.productName}.`,
    metadata: {
      search: {
        keywords: "uninstall remove delete trash plugin site runtime agent plugin package get rid of a plugin extension agent-plugin agent-plugins plugins skill skills packages permanently",
        queries: [
          "Uninstall this plugin from my site.",
          "Remove the Agent Plugin I installed earlier.",
        ],
      },
    },
    sideEffects: "deletes-durable-state",
    authorization: { permission: "admin.plugins.enable" },
    inputExample: { family: "site-runtime", pluginId: "example-plugin" },
    usageNotes: `Use the matching family and ID from ${copy.pluginListToolName} or search_agent_plugin_local.`,
    inputSchema: uninstallSchema({ copy }),
  },
  ];
}

/** Which plugin system a `plugins_set_enabled` call is about. Explicit, never inferred — the two
 * systems share the word "plugin" and nothing else, and guessing between them has already produced
 * real work in the wrong directory. The catalog owns this contract; approval presentation consumes it. */
export type PluginFamily = 'site-runtime' | 'agent-plugin';
/** The tool id the common access card asks the Host to call back. Single source of truth for both halves. */
export const PLUGINS_SET_ENABLED_TOOL_ID = 'plugins_set_enabled';
