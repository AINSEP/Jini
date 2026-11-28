import { expect, it } from "vitest";
import { deploymentsAgentToolCatalog } from "../agent-tools.js";

it("BUG J-B21: tells agents asset failures make completed exports not ok", () => {
  const statusTool = deploymentsAgentToolCatalog.find(({ name }) => name === "deployment_get_export_status");
  expect(statusTool?.description.toLowerCase()).toContain("ok is true only when every route and asset exported successfully");
});
