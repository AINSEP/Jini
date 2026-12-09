import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { PluginHostCopy } from "./plugin-host-copy.js";
import { pluginManagementToolIds } from "./plugin-tool-ids.js";
/** Plugin management declares tool shapes only; the host owns permissions and execution.
 * Both families require an explicit choice. Enabling and uninstalling ask the human; disabling
 * removes capability. Install has a separate catalog because it runs third-party code.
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
        "true to enable, false to disable. ENABLING ALWAYS ASKS THE HUMAN FIRST — this tool opens a confirmation dialog and waits for the " +
        "answer, because turning a plugin on changes what you yourself can do next; do not promise the user it is on until this call returns " +
        "with changed:true. Disabling is not confirmed (it only removes capability). For family 'site-runtime', enabling a plugin whose " +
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

/** Read inventory before enabling or uninstalling; install is declared separately. */
export function createPluginAgentToolCatalog({ copy }: { copy: PluginHostCopy }, _optional = {}): AgentToolDefinition[] {
  return [
  {
    name: pluginManagementToolIds.list,
    description:
      "Read the plugin inventory: every discovered plugin (built-in and site-installed) with its id, name, version, source, trust tier, validation status, current enabled state, and any validation errors. Read-only. Also returns agentPlugins: every installed Agent Plugin (pluginId, version, archiveDigest, skill names, and exports with component/version/props schema/consent/availability and a ready embed snippet).",
    sideEffects: "none",
    authorization: { permission: "admin.plugins.read" },
    inputExample: {},
    inputSchema: NO_INPUT_SCHEMA,
  },
  {
    name: pluginManagementToolIds.setEnabled,
    description:
      `Turns a plugin ON or OFF. This is the ONE tool for enabling and disabling plugins, and it covers BOTH of ${copy.productName}'s plugin systems — ` +
      "say which with the required 'family' argument: 'agent-plugin' for an Agent Plugin found by search_agent_plugin_local (e.g. the " +
      `image/video plugin), 'site-runtime' for a ${copy.sitePluginFormat} site plugin listed by ${copy.pluginListToolName}. Use this when the ` +
      "user asks to enable, disable, turn on, turn off, activate or deactivate a plugin, or when a plugin you need is installed but not " +
      "active. Every enable opens the owner's approval card, including site plugins sealed here with plugin_source_seal. " +
      "For Agent Plugins the same card lists the external MCP sources, declared tools and may-write grants to turn on; discovery reloads after approval. " +
      "Disabling is not confirmed. Author site-local behavior with plugin_source_create/open → write/edit → seal → enable (family 'site-runtime'). " +
      "Site plugins support content filters, content types and fields, plus sdk.routes.add (http.route.register + contributes.routes, mounted under /api/p/<plugin-id>), sdk.tools.add (tools.register + contributes.tools, ids p_<normalized-plugin-id>__<name>), and sdk.widgets.add (render.contribute + contributes.widgets, public SSR partials). Refuses to enable a site-runtime plugin whose discovery status is 'invalid' " +
      "or 'incompatible'; enabling one with a data module runs live schema DDL (snapshot-protected, transactional schema changes) — reversible in the sense that disabling flips the " +
      "activation flag back, but not a pure no-op toggle. Installing and uninstalling are SEPARATE tools, deliberately: this one only flips " +
      "an already-installed plugin's switch and its listed access; it never installs or removes plugin packages.",
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.plugins.enable" },
    inputExample: { family: "site-runtime", pluginId: "example-plugin", enabled: false },
    usageNotes: `Use the matching family and ID from ${copy.pluginListToolName} or search_agent_plugin_local.`,
    inputSchema: setEnabledSchema({ copy }),
  },
  {
    name: pluginManagementToolIds.uninstall,
    description:
      `Uninstalls a plugin. This is the ONE tool for uninstalling plugins, and it covers BOTH of ${copy.productName}'s plugin systems — say ` +
      "which with the required 'family' argument, same as plugins_set_enabled. For family 'site-runtime': moves a " +
      "site-installed plugin to the Trash (restorable for 60 days from Admin → Trash; only a human can delete it permanently), " +
      "removing it for all workspaces on this site. Refused if the plugin is a built-in (nothing to remove), or if it is " +
      "currently enabled in ANY workspace (the on-disk artifact is shared across every workspace this instance serves, so " +
      "removing it while another workspace still has it enabled would silently break that workspace) — call " +
      "plugins_set_enabled with enabled:false everywhere it is on first. For family 'agent-plugin': PERMANENTLY removes the " +
      `Agent Plugin from THIS workspace — its package and activation record. This is NOT reversible from inside ${copy.productName}: there ` +
      "is no Trash for this family, and reinstalling means re-running the install with the plugin's archive. Refused if the " +
      `id is not installed in this workspace or is BUNDLED with ${copy.productName} (bundled plugins are re-seeded on every boot) — call ` +
      "plugins_set_enabled with family 'agent-plugin' and enabled false instead. Either way, ALWAYS ASKS THE HUMAN FIRST: " +
      "this tool opens a confirmation dialog and waits for their answer; nothing is removed unless they confirm, and a " +
      "cancel or no answer comes back as a result, not an error.",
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
