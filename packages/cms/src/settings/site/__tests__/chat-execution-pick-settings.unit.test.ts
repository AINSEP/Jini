import { expect, test, vi } from "vitest";
import { SCOPE_BIT } from "@jini-ai/core/settings";
import { ensureChatExecutionPickSettings } from "../chat-execution-write.js";

test("registers the per-agent pick maps as per-person json settings", async () => {
  const ensureSettingDefinitions = vi.fn(async () => {});
  const deps = { ensureSettingDefinitions } as unknown as Parameters<typeof ensureChatExecutionPickSettings>[0];
  await ensureChatExecutionPickSettings(deps, { systemPrincipalId: "system" });
  const json = { schema: { type: "json" }, defaultValue: {}, scopes: SCOPE_BIT.user | SCOPE_BIT.workspace };
  expect(ensureSettingDefinitions).toHaveBeenCalledWith(deps, {
    namespace: "core.execution",
    definitions: [{ key: "localCli.modelByAgentId", ...json }, { key: "localCli.reasoningByAgentId", ...json }],
    systemPrincipalId: "system",
  });
});
