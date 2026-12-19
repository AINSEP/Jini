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
    name: "load_agent_plugin", description: required.description,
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
    name: AGENT_PLUGINS_INSTALL_TOOL_ID, description: required.installDescription,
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
    name: AGENT_PLUGINS_UPDATE_TOOL_ID, description: required.updateDescription,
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
