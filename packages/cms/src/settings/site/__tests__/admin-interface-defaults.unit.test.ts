import { expect, it } from "vitest";
import { getEffective, InMemorySettingsRepo, SCOPE_BIT, ensureSettingDefinitions } from "@jini-ai/core/settings";
import { ADMIN_INTERFACE_NAMESPACE, REPLY_LENGTH_KEY, ensureAdminInterfaceSettingDefinitions } from "../admin-interface.js";

/** Capture the actual registration through its injected port; no database or global hook. */
async function registeredDefaults(_required: Record<string, never>, _optional = {}) {
  const definitions: Parameters<typeof ensureSettingDefinitions>[1]["definitions"][number][] = [];
  const register: typeof ensureSettingDefinitions = async (_deps, input) => {
    if (input.namespace === ADMIN_INTERFACE_NAMESPACE) definitions.push(...input.definitions);
  };
  await ensureAdminInterfaceSettingDefinitions({
    settingsRepo: new InMemorySettingsRepo(),
    clock: { nowMs: () => 0 },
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

it("keeps tool rows enabled and plugin discovery automatic with short replies by default", async () => {
  const definitions = await registeredDefaults({});
  const defaults = Object.fromEntries(definitions.map(definition => [definition.key, definition.defaultValue]));
  expect(defaults).toMatchObject({ chatToolCalls: "collapsed", chatAgentPlugins: "auto", replyLength: "short" });
  expect(definitions.filter(definition => definition.schema.type === "boolean").map(definition => definition.key).sort())
    .toEqual(["hideChatFabWhileOpen", "wrapTabs", "chatShowUsageLine", "chatShowThinking", "preferSubagents", "useClaudeInChrome"].sort());
});

it("updates the old inherited reply length without replacing workspace and personal choices", async () => {
  let nextId = 0;
  const deps = {
    settingsRepo: new InMemorySettingsRepo(),
    clock: { nowMs: () => 0 },
    ids: { newId: () => `setting-${++nextId}` },
    principals: { findActiveById: async () => null },
    ensureSettingDefinitions,
  };
  const input = { systemPrincipalId: "system" };
  const namespace = ADMIN_INTERFACE_NAMESPACE;
  const key = REPLY_LENGTH_KEY;
  const schema = { type: "enum" as const, values: ["short", "normal", "detailed"] };
  await ensureSettingDefinitions(deps, {
    ...input, namespace, definitions: [{ key, schema, defaultValue: "normal", scopes: SCOPE_BIT.user | SCOPE_BIT.workspace }],
  });
  const old = (await deps.settingsRepo.findActiveDefinition({ namespace, key, workspaceId: null }))!;
  const value = { settingId: old.settingId, state: "set" as const, defVersion: old.version,
    seq: 1, updatedAt: "2026-12-07T00:00:00.000Z", updatedBy: "operator", originPluginId: null };
  await deps.settingsRepo.saveWorkspaceValue({ ...value, scope: "workspace", workspaceId: "picked", principalId: null, valueJson: "detailed" });
  await deps.settingsRepo.saveUserValue({ ...value, scope: "user", workspaceId: "picked", principalId: "operator", valueJson: "normal" });
  const read = (workspaceId: string, principalId: string) => getEffective({
    deps: { repo: deps.settingsRepo }, namespace, key, scopeContext: { workspaceId, principalId },
  });
  expect(await read("unset", "operator")).toMatchObject({ value: "normal", sourceLayer: "default" });

  await ensureAdminInterfaceSettingDefinitions(deps, input);
  expect(await read("unset", "operator")).toMatchObject({ value: "short", sourceLayer: "default" });
  expect(await read("picked", "another")).toMatchObject({ value: "detailed", sourceLayer: "workspace" });
  expect(await read("picked", "operator")).toMatchObject({ value: "normal", sourceLayer: "user" });
  expect(await deps.settingsRepo.findActiveDefinition({ namespace, key, workspaceId: null })).toMatchObject({
    settingId: old.settingId, schema, defaultValue: "short", version: old.version,
  });
});
