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
  expect(catalog[0]).toMatchObject({ description: "Install in the second host", authorization: { permission: "second.plugins" }, sideEffects: "mutates-durable-state" });
  expect(catalog[1]).toMatchObject({ description: "Update in the second host", authorization: { permission: "second.plugins" } });
  expect(catalog[2]).toBe(customizer);
});

it("guidance accepts only an id and optional skill/file, using the host's permission", () => {
  const [tool] = createAgentPluginGuidanceCatalog({ permission: "second.assistant", description: "Read second host guidance" });
  expect(tool).toMatchObject({ name: "load_agent_plugin", description: "Read second host guidance", authorization: { permission: "second.assistant" }, sideEffects: "none" });
  const schema = new Validator(tool!.inputSchema as Schema);
  expect(tool!.inputExample).toEqual({ pluginId: "example-plugin" });
  expect(compileCommandValidator({ id: tool!.name, inputSchema: tool!.inputSchema, inputExample: tool!.inputExample! }, { generateExample: false }).validate(tool!.inputExample)).toEqual([]);
  expect(schema.validate({ pluginId: "second-plugin", skill: "guide", file: "details.md" }).valid).toBe(true);
  expect(schema.validate({ pluginId: "" }).valid).toBe(false);
  expect(schema.validate({ skill: "guide" }).valid).toBe(false);
  expect(schema.validate({ pluginId: "second-plugin", enabled: true }).valid).toBe(false);
  expect(agentPluginGuidanceRisk.get(tool!.name)).toBe("none");
});
