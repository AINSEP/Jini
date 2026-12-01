import { expect, it } from "vitest";
import { InMemorySettingsRepo, SCOPE_BIT, type ensureSettingDefinitions } from "@jini-ai/core/settings";
import { ADMIN_INTERFACE_NAMESPACE, ensureAdminInterfaceSettingDefinitions } from "../admin-interface.js";

/** Capture the actual registration through its injected port; no database or global hook. */
async function registeredDefaults(_required: Record<string, never>, _optional = {}) {
  const definitions: Parameters<typeof ensureSettingDefinitions>[1]["definitions"][number][] = [];
  const register: typeof ensureSettingDefinitions = async (_deps, input) => {
    if (input.namespace === ADMIN_INTERFACE_NAMESPACE) definitions.push(...input.definitions);
  };
  await ensureAdminInterfaceSettingDefinitions({
    settingsRepo: new InMemorySettingsRepo(),
    clock: { nowIso: () => "2026-11-30T00:00:00.000Z", nowMs: () => 0 },
    ids: { newId: () => "setting" }, principals: { findActiveById: async () => null },
    ensureSettingDefinitions: register,
  }, { systemPrincipalId: "system" });
  return definitions;
}

// owner decision 2026-11-30: every assistant/admin-interface toggle defaults ON.
it.each(["hideChatFabWhileOpen", "wrapTabs", "chatShowUsageLine", "chatShowThinking",
  "preferSubagents", "useClaudeInChrome"])("registers %s ON for user and workspace inheritance", async key => {
  const definitions = await registeredDefaults({});
  expect(definitions.find(definition => definition.key === key)).toEqual({ key,
    schema: { type: "boolean" }, defaultValue: true, scopes: SCOPE_BIT.user | SCOPE_BIT.workspace });
});

it("keeps tool rows enabled and plugin discovery automatic without changing reply verbosity", async () => {
  const definitions = await registeredDefaults({});
  const defaults = Object.fromEntries(definitions.map(definition => [definition.key, definition.defaultValue]));
  expect(defaults).toMatchObject({ chatToolCalls: "collapsed", chatAgentPlugins: "auto", replyLength: "normal" });
  expect(definitions.filter(definition => definition.schema.type === "boolean").map(definition => definition.key).sort())
    .toEqual(["hideChatFabWhileOpen", "wrapTabs", "chatShowUsageLine", "chatShowThinking", "preferSubagents", "useClaudeInChrome"].sort());
});
