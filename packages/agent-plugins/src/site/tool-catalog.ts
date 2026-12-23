/** Tool schemas belong to the plugin owner; the host supplies permission and product copy. */
import type { AgentToolDefinition, AgentToolSideEffect } from "@jini-ai/core";
import type { createPluginInstallSourceSchema } from "@jini-ai/core/contracts/headless/plugin-install-source";

export const AGENT_PLUGINS_INSTALL_TOOL_ID = "agent_plugins_install";
export const AGENT_PLUGINS_UPDATE_TOOL_ID = "agent_plugins_update";

const exampleZipSource = { kind: "zip", attachmentRef: "attachment:example-plugin" } as const;
const useCurrentZipAttachment = "Replace the example ref with a ZIP attachment from the current message. Do not send a path with attachmentRef.";

/** Root-added tool contract; hosts register it before constructing tool search. */
export function createAgentPluginGuidanceCatalog(required: { permission: string; description: string }, _optional = {}): AgentToolDefinition[] {
  return [{
    name: "load_agent_plugin",
    purpose: "Load guidance markdown, skill instructions, or a supporting file from an installed Agent Plugin.",
    description: `${required.description}
Loads guidance markdown, available skill listings, or a specific supporting file from an installed Agent Plugin visible to the current user.
Use when: You need instructions, skill guidance, or a reference file bundled inside an installed Agent Plugin.
Don't use when: You want to install a new Agent Plugin (use agent_plugins_install instead), update an installed Agent Plugin (use agent_plugins_update instead), change a plugin's UI look (use plugin_ui_set_look instead), or install a site runtime plugin (use plugins_install instead).
Arguments: pluginId (required non-empty ID of an installed Agent Plugin), optional skill (non-empty skill name within that plugin; omit for the plugin's default skill), and optional file (non-empty relative path to a supporting file inside that skill).
Returns: { pluginId, status, guidance, maturity?, note? }. status is loaded, installed-but-inactive, excluded, untrusted, missing, off, cancelled, or unavailable. guidance contains the loaded text, a safe refusal for some explicit skill or file requests, or an empty string. A non-loaded status adds a host note.
Side effects: Records successfully delivered primary guidance for the current turn without installing or enabling the plugin.
Fails when: ToolInputError for a bad input object, an unexpected field, or invalid pluginId, skill, or file. An unavailable or foreign run throws Error. Refusals from the guidance resolver are represented by status.
Keywords: load agent plugin, read plugin guidance, plugin skill instructions. Example requests: "load the guidance for this installed plugin", "open the reference doc from my agent plugin"`,
    sideEffects: "none", authorization: { permission: required.permission },
    inputExample: { pluginId: "example-plugin" },
    usageNotes: "Use the ID of an installed Agent Plugin visible to the current user.",
    inputSchema: { type: "object", additionalProperties: false, required: ["pluginId"], properties: {
      pluginId: { type: "string", minLength: 1 }, skill: { type: "string", minLength: 1 }, file: { type: "string", minLength: 1 },
    } },
  }];
}

/** Never mutated after construction; typed read-only like every other `derivedRisk` slice (`DerivedRiskByToolId`). */
export const agentPluginGuidanceRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([["load_agent_plugin", "none"]]);

type InstallCatalogInput = {
  permission: string;
  sourceSchema: ReturnType<typeof createPluginInstallSourceSchema>;
  installDescription: string;
  updateDescription: string;
  bundledIdDescription: string;
  customizeTool: AgentToolDefinition;
};

/** Source variants are exclusive, so a bundled id can never smuggle a path or attachment. */
function installSource(required: Pick<InstallCatalogInput, "sourceSchema" | "bundledIdDescription">, _optional = {}) {
  return { ...required.sourceSchema,
    oneOf: [
      { required: ["path"], properties: { kind: { type: "string", enum: ["zip", "folder"] } }, not: { anyOf: [{ required: ["attachmentRef"] }, { required: ["bundledId"] }] } },
      { required: ["attachmentRef"], properties: { kind: { const: "zip" } }, not: { anyOf: [{ required: ["path"] }, { required: ["bundledId"] }] } },
      { required: ["bundledId"], properties: { kind: { const: "bundled" } }, not: { anyOf: [{ required: ["path"] }, { required: ["attachmentRef"] }] } },
    ],
    properties: { ...required.sourceSchema.properties, kind: { type: "string", enum: ["zip", "folder", "bundled"] },
      bundledId: { type: "string", minLength: 1, maxLength: 64, description: required.bundledIdDescription },
    },
  };
}

function installTool(required: InstallCatalogInput, _optional = {}): AgentToolDefinition {
  return {
    name: AGENT_PLUGINS_INSTALL_TOOL_ID,
    purpose: "Install an Agent Plugin from a local folder, local ZIP, chat ZIP attachment, or bundled ID.",
    description: `${required.installDescription}
Installs an Agent Plugin into this workspace from a local folder, local ZIP archive, chat ZIP attachment, or bundled plugin ID.
Use when: The user wants to add or install an Agent Plugin package (or re-seed a bundled Agent Plugin) or replace a disabled operator-installed Agent Plugin with replace: true.
Don't use when: You want to update an already-installed Agent Plugin in place while keeping it enabled (use agent_plugins_update instead), install a site runtime plugin (use plugins_install instead), or read an already-installed plugin's guidance (use load_agent_plugin instead).
Arguments: source (required exclusive union: { kind: "zip" | "folder", path }, { kind: "zip", attachmentRef }, or { kind: "bundled", bundledId }; never combine path, attachmentRef, and bundledId) and optional replace (boolean, default false; refused on bundled plugins and enabled plugins).
Returns: { installed: true, enabled: boolean | null, alreadyInstalled: boolean, plugin: { id, version?, upgradeFrom? }, warning?, note } where freshly uploaded plugins land OFF (enable with plugins_set_enabled using family "agent-plugin") and identical bytes leave activation unchanged.
Side effects: Extracts and publishes the verified Agent Plugin package into workspace durable storage and writes an inactive operator-installed activation record for fresh uploads (or seeds a missing bundled plugin). Never executes uploaded code; does not enable uploaded plugins.
Fails when: The caller lacks the install permission, input/source validation fails or replace: true is passed for a bundled plugin (ToolInputError), folder zipping fails (FolderZipError wrapped as ToolInputError), or archive/upload checks fail with ToolInputError with a message prefixed by ARCHIVE_UNREADABLE, PLUGIN_ID_TAKEN, PLUGIN_ENABLED, PLUGIN_BUNDLED, PLUGIN_ID_CONFLICT, ARCHIVE_TOO_LARGE, DIGEST_MISMATCH, TOO_MANY_ENTRIES, UNSAFE_ENTRY_PATH, SYMLINK_ENTRY_REJECTED, UNSUPPORTED_ENTRY_KIND, DUPLICATE_ENTRY, FILE_TOO_LARGE, DECOMPRESSION_BOMB, TOTAL_SIZE_EXCEEDED, MANIFEST_MISSING, MANIFEST_INVALID, IDENTITY_UNVERIFIABLE, PUBLISH_FAILED, or a host incompatibility code.
Keywords: install agent plugin, upload plugin zip, add bundled plugin. Example requests: "install this Agent Plugin zip I attached", "add the bundled plugin to my workspace"`,
    sideEffects: "mutates-durable-state", authorization: { permission: required.permission },
    inputExample: { source: exampleZipSource },
    usageNotes: useCurrentZipAttachment,
    inputSchema: { type: "object", additionalProperties: false, required: ["source"], properties: {
      source: installSource(required),
      replace: { type: "boolean", description: "Explicitly replace the same plugin id. Default false." },
    } },
  };
}

function updateTool(required: InstallCatalogInput, _optional = {}): AgentToolDefinition {
  return {
    name: AGENT_PLUGINS_UPDATE_TOOL_ID,
    purpose: "Update an installed Agent Plugin in place from a new folder or ZIP archive using its digest.",
    description: `${required.updateDescription}
Updates an already-installed Agent Plugin in place from a local folder, local ZIP archive, or chat ZIP attachment while preserving its activation state and stored memory.
Use when: The user wants to upgrade an installed Agent Plugin to a newer archive version and you have its pluginId and current installed archiveDigest.
Don't use when: The Agent Plugin is not installed yet or is a bundled plugin (use agent_plugins_install instead), you want to install a site runtime plugin (use plugins_install instead), or you only want to read the plugin's guidance (use load_agent_plugin instead).
Arguments: source (required local folder/ZIP path or chat ZIP attachmentRef), pluginId (required 1-64 char valid installed Agent Plugin ID), and expectedOldDigest (required 64-char lowercase hex SHA-256 matching the currently installed archiveDigest).
Returns: { updated: boolean, alreadyInstalled: boolean, enabled: boolean, warnings: string[], plugin: { id, version? }, warning, note } where alreadyInstalled: true means identical bytes were already installed and nothing changed.
Side effects: Replaces the installed Agent Plugin archive in durable workspace storage and re-provisions its MCP server effects while keeping memory and enabled state intact; running chats keep previously loaded guidance and in-flight MCP calls may fail.
Fails when: The caller lacks the install permission, pluginId or expectedOldDigest or source is invalid (ToolInputError), folder zipping fails (FolderZipError wrapped as ToolInputError), or update/archive validation fails with ToolInputError with a message prefixed by the underlying update, upload, install, or host compatibility code, such as PLUGIN_ID_MISMATCH, PLUGIN_DOWNGRADE_REFUSED, ARCHIVE_UNREADABLE, PLUGIN_BUNDLED, ARCHIVE_TOO_LARGE, DIGEST_MISMATCH, MANIFEST_MISSING, MANIFEST_INVALID, IDENTITY_UNVERIFIABLE, or PUBLISH_FAILED.
Keywords: update agent plugin, upgrade plugin zip, replace plugin version. Example requests: "update my installed Agent Plugin with this new zip", "upgrade this plugin to the newer version"`,
    sideEffects: "mutates-durable-state", authorization: { permission: required.permission },
    inputExample: { source: exampleZipSource, pluginId: "example-plugin", expectedOldDigest: "0".repeat(64) },
    usageNotes: `${useCurrentZipAttachment} Use the installed plugin's real ID and current archive digest.`,
    inputSchema: { type: "object", additionalProperties: false, required: ["source", "pluginId", "expectedOldDigest"], properties: {
      source: required.sourceSchema,
      pluginId: { type: "string", minLength: 1, maxLength: 64, description: "The installed Agent Plugin id to update." },
      expectedOldDigest: { type: "string", pattern: "^[a-f0-9]{64}$", description: "The installed archiveDigest the update replaces." },
    } },
  };
}

/** Installation and customization share one catalog; product descriptions remain host input. */
export function createAgentPluginsInstallCatalog(required: InstallCatalogInput, _optional = {}): AgentToolDefinition[] {
  return [installTool(required), updateTool(required), required.customizeTool];
}
