import type { AgentToolDefinition } from '@jini-ai/core';
import type { PluginHostCopy } from "./plugin-host-copy.js";

export const PLUGINS_INSTALL_TOOL_ID = "plugins_install";

const DEFAULT_ACTIVATION_POLICY = "A first install starts enabled in the current workspace by default and may run plugin code. The host can disable default activation.";

/** Builds the `plugins_install` catalog from host copy, the install-source schema and optional first-install activation guidance. */
export function createInstallToolCatalog(
  { copy, installSourceSchema }: { copy: PluginHostCopy; installSourceSchema: Readonly<Record<string, unknown>> },
  { activationPolicy = DEFAULT_ACTIVATION_POLICY }: { activationPolicy?: string } = {},
): AgentToolDefinition[] {
  return [{
  name: PLUGINS_INSTALL_TOOL_ID,
  purpose: "Install a site runtime plugin package from a local folder, local ZIP, or chat ZIP attachment.",
  description: `Installs a SITE plugin (${copy.sitePluginFormat}, listed by ${copy.pluginListToolName}) from a local folder or .zip on the machine ${copy.productName} runs on, or a chat ZIP attachment (source.attachmentRef from chat_list_pending_attachments) after inspecting its manifest and file integrity.
Use when: The user asks to install, add, or replace a packaged site plugin from a local folder or ZIP file.
Don't use when: You want to install an Agent Plugin (use agent_plugins_install instead), turn an already-installed plugin on or off (use plugins_set_enabled instead), list installed plugins (use plugins_list instead), or author a site plugin from scratch (use plugin_source_create or plugin_source_open instead). Does not install themes or standalone skills, and does not download remote URLs.
Arguments: source (required: { kind: "folder" | "zip", path } with an absolute local path, or { kind: "zip", attachmentRef } with an attachment:<uuid> ref; never supply both path and attachmentRef) and optional replace (boolean, default false; set true to replace an existing disabled version of the same plugin id).
Returns: { installed: true, enabled: boolean, plugin: { id, name, version, tier, upgradeFrom? }, warning, note } on success (always relay the trust tier and code-execution warning to the user, and report the activation state), or { installed: false, pluginId?, reason, note } when local installs are disabled or a post-preview check refuses the install. Hosted servers refuse installs without ${copy.localInstallEnv}=1; desktop and development hosts can allow them directly.
Side effects: Stages and writes the verified plugin package into the host's site-plugin install directory (retiring older versions on upgrade). ${activationPolicy} Replacements preserve workspace activation decisions.
Fails when: Caller lacks admin.plugins.enable permission, input or archive reading fails (ToolInputError), local installs are disabled on a hosted server (returns reason PLUGIN_LOCAL_INSTALL_DISABLED), or package/destination checks refuse via ToolInputError (during preview) or { installed: false, reason } (during commit) with PluginInstallError codes PLUGIN_SOURCE_INVALID, PLUGIN_PACKAGE_UNSAFE, PLUGIN_PACKAGE_TOO_LARGE, PLUGIN_MANIFEST_INVALID, PLUGIN_INTEGRITY_INVALID, PLUGIN_SHADOWS_BUILT_IN, PLUGIN_ID_CONFLICT, PLUGIN_IN_TRASH, PLUGIN_ENABLED, PLUGIN_DOWNGRADE, PLUGIN_VERSION_EXISTS, PLUGIN_INSTALL_BUSY, PLUGIN_CHANGED_SINCE_PREVIEW, or PLUGIN_INSTALL_RECOVERY_REQUIRED.
Keywords: install site plugin, add plugin zip, sideload plugin folder. Example requests: "install this site plugin zip from my chat attachment", "add a local plugin folder to my site"`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: "admin.plugins.enable" },
  inputExample: { source: { kind: "zip", attachmentRef: "attachment:example-plugin" } },
  usageNotes: "Use the ZIP ref from the current chat attachment, or an approved local path instead of attachmentRef.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["source"],
    properties: {
      source: installSourceSchema,
      replace: { type: "boolean", description: "true to replace an installed version of the same plugin id. Default false." },
    },
  },
}];
}
