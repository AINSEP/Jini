import { expect, it } from "vitest";
import { Validator, type Schema } from "@cfworker/json-schema";
import { createPluginInstallSourceSchema } from "@jini-ai/core/contracts/headless/plugin-install-source";
import { createCommandValidation } from "@jini-ai/core/tool-command-validation";
import {
  createAgentPluginGuidanceCatalog, agentPluginGuidanceRisk, createAgentPluginsInstallCatalog,
  AGENT_PLUGINS_INSTALL_TOOL_ID, AGENT_PLUGINS_UPDATE_TOOL_ID,
} from "../tool-catalog.js";

const { compileCommandValidator } = createCommandValidation(schema => new Validator(schema as Schema, "2020-12", false));

const sourceSchema = createPluginInstallSourceSchema({ pathDescription: "Path on the second host." });
const customizer = {
  name: "agent_plugins_customize", description: "Second host copy", sideEffects: "mutates-durable-state" as const,
  authorization: { permission: "second.plugins" }, inputSchema: { type: "object" },
};
const catalog = createAgentPluginsInstallCatalog({
  permission: "second.plugins", sourceSchema, installDescription: "Install in the second host",
  updateDescription: "Update in the second host", bundledIdDescription: "A second host bundle", customizeTool: customizer,
});
const install = new Validator(catalog[0]!.inputSchema as Schema);
const update = new Validator(catalog[1]!.inputSchema as Schema);

it.each(catalog.slice(0, 2))("publishes a valid $name example using a single ZIP source", tool => {
  const expectedSource = { kind: "zip", attachmentRef: "attachment:example-plugin" };
  expect(tool.inputExample).toMatchObject({ source: expectedSource });
  const { name: id, inputExample, inputSchema } = tool;
  expect(compileCommandValidator({ id, inputSchema, inputExample: inputExample! }, { generateExample: false }).validate(inputExample)).toEqual([]);
});

it.each([
  { kind: "zip", path: "/second/plugin.zip" },
  { kind: "folder", path: "/second/plugin" },
  { kind: "zip", attachmentRef: "attachment:fixture-1234" },
  { kind: "bundled", bundledId: "second-plugin" },
])("admits one explicit install source: %j", source => {
  expect(install.validate({ source }).valid).toBe(true);
  expect(install.validate({ source, replace: true }).valid).toBe(true);
});

it.each([
  { kind: "zip" }, { kind: "folder", attachmentRef: "attachment:fixture-1234" },
  { kind: "zip", path: "/p.zip", attachmentRef: "attachment:fixture-1234" },
  { kind: "bundled", bundledId: "second-plugin", path: "/p.zip" },
  { kind: "bundled", bundledId: "second-plugin", attachmentRef: "attachment:fixture-1234" },
  { kind: "zip", bundledId: "second-plugin" }, { kind: "bundled", bundledId: "" },
  { kind: "zip", attachmentRef: "not-an-attachment" }, { kind: "zip", path: "/p.zip", extra: true },
])("rejects missing, mixed or malformed install sources: %j", source => {
  expect(install.validate({ source }).valid).toBe(false);
});

it("requires the pinned installed digest and excludes bundled sources from updates", () => {
  const input = { source: { kind: "zip", path: "/new.zip" }, pluginId: "second-plugin", expectedOldDigest: "a".repeat(64) };
  expect(update.validate(input).valid).toBe(true);
  expect(update.validate({ ...input, source: { kind: "bundled", bundledId: "second-plugin" } }).valid).toBe(false);
  expect(update.validate({ ...input, expectedOldDigest: "A".repeat(64) }).valid).toBe(false);
  expect(update.validate({ source: input.source, pluginId: input.pluginId }).valid).toBe(false);
  expect(update.validate({ ...input, replace: true }).valid).toBe(false);
});

it("binds the second host's permission and copy without changing tool identities or customizer", () => {
  expect(catalog.map(tool => tool.name)).toEqual([AGENT_PLUGINS_INSTALL_TOOL_ID, AGENT_PLUGINS_UPDATE_TOOL_ID, customizer.name]);
  expect(catalog[0]).toMatchObject({ description: `Install in the second host
Installs an Agent Plugin into this workspace from a local folder, local ZIP archive, chat ZIP attachment, or bundled plugin ID.
Use when: The user wants to add or install an Agent Plugin package (or re-seed a bundled Agent Plugin) or replace a disabled operator-installed Agent Plugin with replace: true.
Don't use when: You want to update an already-installed Agent Plugin in place while keeping it enabled (use agent_plugins_update instead), install a site runtime plugin (use plugins_install instead), or read an already-installed plugin's guidance (use load_agent_plugin instead).
Arguments: source (required exclusive union: { kind: "zip" | "folder", path }, { kind: "zip", attachmentRef }, or { kind: "bundled", bundledId }; never combine path, attachmentRef, and bundledId) and optional replace (boolean, default false; refused on bundled plugins and enabled plugins).
Returns: { installed: true, enabled: boolean | null, alreadyInstalled: boolean, plugin: { id, version?, upgradeFrom? }, warning?, note } where freshly uploaded plugins land OFF (enable with plugins_set_enabled using family "agent-plugin") and identical bytes leave activation unchanged.
Side effects: Extracts and publishes the verified Agent Plugin package into workspace durable storage and writes an inactive operator-installed activation record for fresh uploads (or seeds a missing bundled plugin). Never executes uploaded code; does not enable uploaded plugins.
Fails when: The caller lacks the install permission, input/source validation fails or replace: true is passed for a bundled plugin (ToolInputError), folder zipping fails (FolderZipError wrapped as ToolInputError), or archive/upload checks fail with ToolInputError with a message prefixed by ARCHIVE_UNREADABLE, PLUGIN_ID_TAKEN, PLUGIN_ENABLED, PLUGIN_BUNDLED, PLUGIN_ID_CONFLICT, ARCHIVE_TOO_LARGE, DIGEST_MISMATCH, TOO_MANY_ENTRIES, UNSAFE_ENTRY_PATH, SYMLINK_ENTRY_REJECTED, UNSUPPORTED_ENTRY_KIND, DUPLICATE_ENTRY, FILE_TOO_LARGE, DECOMPRESSION_BOMB, TOTAL_SIZE_EXCEEDED, MANIFEST_MISSING, MANIFEST_INVALID, IDENTITY_UNVERIFIABLE, PUBLISH_FAILED, or a host incompatibility code.
Keywords: install agent plugin, upload plugin zip, add bundled plugin. Example requests: "install this Agent Plugin zip I attached", "add the bundled plugin to my workspace"`, authorization: { permission: "second.plugins" }, sideEffects: "mutates-durable-state" });
  expect(catalog[1]).toMatchObject({ description: `Update in the second host
Updates an already-installed Agent Plugin in place from a local folder, local ZIP archive, or chat ZIP attachment while preserving its activation state and stored memory.
Use when: The user wants to upgrade an installed Agent Plugin to a newer archive version and you have its pluginId and current installed archiveDigest.
Don't use when: The Agent Plugin is not installed yet or is a bundled plugin (use agent_plugins_install instead), you want to install a site runtime plugin (use plugins_install instead), or you only want to read the plugin's guidance (use load_agent_plugin instead).
Arguments: source (required local folder/ZIP path or chat ZIP attachmentRef), pluginId (required 1-64 char valid installed Agent Plugin ID), and expectedOldDigest (required 64-char lowercase hex SHA-256 matching the currently installed archiveDigest).
Returns: { updated: boolean, alreadyInstalled: boolean, enabled: boolean, warnings: string[], plugin: { id, version? }, warning, note } where alreadyInstalled: true means identical bytes were already installed and nothing changed.
Side effects: Replaces the installed Agent Plugin archive in durable workspace storage and re-provisions its MCP server effects while keeping memory and enabled state intact; running chats keep previously loaded guidance and in-flight MCP calls may fail.
Fails when: The caller lacks the install permission, pluginId or expectedOldDigest or source is invalid (ToolInputError), folder zipping fails (FolderZipError wrapped as ToolInputError), or update/archive validation fails with ToolInputError with a message prefixed by the underlying update, upload, install, or host compatibility code, such as PLUGIN_ID_MISMATCH, PLUGIN_DOWNGRADE_REFUSED, ARCHIVE_UNREADABLE, PLUGIN_BUNDLED, ARCHIVE_TOO_LARGE, DIGEST_MISMATCH, MANIFEST_MISSING, MANIFEST_INVALID, IDENTITY_UNVERIFIABLE, or PUBLISH_FAILED.
Keywords: update agent plugin, upgrade plugin zip, replace plugin version. Example requests: "update my installed Agent Plugin with this new zip", "upgrade this plugin to the newer version"`, authorization: { permission: "second.plugins" } });
  expect(catalog[2]).toBe(customizer);
});

it("guidance accepts only an id and optional skill/file, using the host's permission", () => {
  const [tool] = createAgentPluginGuidanceCatalog({ permission: "second.assistant", description: "Read second host guidance" });
  expect(tool).toMatchObject({ name: "load_agent_plugin", description: `Read second host guidance
Loads guidance markdown, available skill listings, or a specific supporting file from an installed Agent Plugin visible to the current user.
Use when: You need instructions, skill guidance, or a reference file bundled inside an installed Agent Plugin.
Don't use when: You want to install a new Agent Plugin (use agent_plugins_install instead), update an installed Agent Plugin (use agent_plugins_update instead), change a plugin's UI look (use plugin_ui_set_look instead), or install a site runtime plugin (use plugins_install instead).
Arguments: pluginId (required non-empty ID of an installed Agent Plugin), optional skill (non-empty skill name within that plugin; omit for the plugin's default skill), and optional file (non-empty relative path to a supporting file inside that skill).
Returns: { pluginId, status, guidance, maturity?, note? }. status is loaded, installed-but-inactive, excluded, untrusted, missing, off, cancelled, or unavailable. guidance contains the loaded text, a safe refusal for some explicit skill or file requests, or an empty string. A non-loaded status adds a host note.
Side effects: Records successfully delivered primary guidance for the current turn without installing or enabling the plugin.
Fails when: ToolInputError for a bad input object, an unexpected field, or invalid pluginId, skill, or file. An unavailable or foreign run throws Error. Refusals from the guidance resolver are represented by status.
Keywords: load agent plugin, read plugin guidance, plugin skill instructions. Example requests: "load the guidance for this installed plugin", "open the reference doc from my agent plugin"`, authorization: { permission: "second.assistant" }, sideEffects: "none" });
  const schema = new Validator(tool!.inputSchema as Schema);
  expect(tool!.inputExample).toEqual({ pluginId: "example-plugin" });
  expect(compileCommandValidator({ id: tool!.name, inputSchema: tool!.inputSchema, inputExample: tool!.inputExample! }, { generateExample: false }).validate(tool!.inputExample)).toEqual([]);
  expect(schema.validate({ pluginId: "second-plugin", skill: "guide", file: "details.md" }).valid).toBe(true);
  expect(schema.validate({ pluginId: "" }).valid).toBe(false);
  expect(schema.validate({ skill: "guide" }).valid).toBe(false);
  expect(schema.validate({ pluginId: "second-plugin", enabled: true }).valid).toBe(false);
  expect(agentPluginGuidanceRisk.get(tool!.name)).toBe("none");
});
