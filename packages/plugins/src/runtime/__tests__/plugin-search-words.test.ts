import { createPluginRuntimeToolMetadata } from "@jini-ai/core/tool-metadata/plugin-runtime";
import assert from "node:assert/strict";
import { test } from "vitest";

import { createPluginAgentToolCatalog } from "../agent-tools.js";
import type { PluginHostCopy } from "../plugin-host-copy.js";
import { pluginManagementToolIds } from "../plugin-tool-ids.js";

const copy: PluginHostCopy = { productName: "Acme", sitePluginFormat: ".acme-plugin", localInstallEnv: "ACME_LOCAL_INSTALL", pluginListToolName: "acme_list_plugins" };

test("keeps every shared-table search word on the plugin management tools", () => {
  const shared = createPluginRuntimeToolMetadata({ pluginKeyword: "acme" });
  const byName = new Map(createPluginAgentToolCatalog({ copy }).map((tool) => [tool.name, tool]));
  for (const id of Object.values(pluginManagementToolIds) as (keyof typeof shared)[]) {
    const words = new Set(byName.get(id)?.metadata?.search?.keywords?.split(" "));
    assert.deepEqual(shared[id].search.keywords.split(" ").filter((word) => !words.has(word)), [], id);
  }
});

test("declares the request to turn off a named plugin, which hosts index from the definition", () => {
  const tool = createPluginAgentToolCatalog({ copy }).find(({ name }) => name === pluginManagementToolIds.setEnabled);
  assert.ok(tool?.metadata?.search?.queries?.includes("Turn off the comments plugin."));
});
