import { toolMetadata } from "@jini-ai/core/tool-metadata/site-evidence";
import { expect, it } from "vitest";
import { siteEvidenceAgentToolCatalog } from "../agent-tools.js";

it("keeps every shared-table search word on the site-evidence tool", () => {
  const byId = new Map(siteEvidenceAgentToolCatalog.map((tool) => [tool.name, tool]));
  for (const [id, shared] of Object.entries(toolMetadata)) {
    const words = new Set(byId.get(id)?.metadata?.search?.keywords?.split(" "));
    expect(shared.search.keywords.split(" ").filter((word) => !words.has(word)), id).toEqual([]);
  }
});
