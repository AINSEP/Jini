import assert from "node:assert/strict";
import { test } from "vitest";

import { ToolInputError } from "@jini-ai/core";
import type { DetectedAgent } from "@jini-ai/core/contracts/site/agent-runtime";
import { InMemorySettingsRepo, type SettingDefinitionRecord } from "@jini-ai/core/settings";

import { CHAT_EXECUTION_KEYS, prepareChatExecutionWrite } from "../chat-execution-write.js";
import type { ValidateRuntimeSelectionPort } from "../tool-deps.js";

/**
 * @file The chat selection check is the host-injected `validateRuntimeSelection`: the spy passed in
 * is the one called, once, with the live inventory and the resulting selection, and its refusal
 * text is what the tool reports.
 */

const agent = { id: "fixture", defaultModelResolution: { status: "resolved", id: "model-a" } } as unknown as DetectedAgent;

function fixture(refusal: string | null) {
  const definitions = CHAT_EXECUTION_KEYS.map((key, index) => ({
    settingId: key, version: 1, workspaceId: null, namespace: "core.execution", key, ownerKind: "core", ownerId: null,
    schema: { type: "string" }, defaultValue: ["fixture", "", ""][index], scopes: 6, secret: false,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: "now", updatedAt: "now",
  })) as SettingDefinitionRecord[];
  const calls: Array<Parameters<ValidateRuntimeSelectionPort>[0]> = [];
  const validateRuntimeSelection: ValidateRuntimeSelectionPort = (required) => { calls.push(required); return refusal; };
  const deps = {
    settingsRepo: new InMemorySettingsRepo({ definitions }), workspaceId: "workspace",
    authorize: async () => ({ allowed: true, reason: "fixture" }),
    assistantAgentInventory: { listAssistantAgents: async () => [], listDetectedAssistantAgents: async () => [agent] },
  };
  const request = { namespace: "core.execution", key: "localCli.model", scope: "user", value: "model-a", ctx: { principal: { id: "person" } }, toolId: "settings_set_value" };
  return { deps, request, calls, validateRuntimeSelection };
}

test("the injected selection check receives the live inventory and the resulting selection", async () => {
  const f = fixture(null);
  const bound = await prepareChatExecutionWrite(f);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0], { agents: [agent], agentId: "fixture", modelId: "model-a", effort: "" });
  assert.equal(bound, JSON.stringify({ previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "model-a", effort: "" }, resolvedDefaultModel: null }));
});

test("the injected check's refusal is the tool's error", async () => {
  const f = fixture("Unknown model for this agent.");
  await assert.rejects(prepareChatExecutionWrite(f), /Unknown model for this agent\./);
});

test("blanking the model override repairs that axis without validating stale sibling values", async () => {
  const f = fixture("The saved reasoning effort is stale.");
  await f.deps.settingsRepo.saveUserValue({
    scope: "user", workspaceId: "workspace", principalId: "person", settingId: "localCli.model",
    valueJson: "removed-model", state: "set", defVersion: 1, updatedBy: "person", originPluginId: null, seq: 1, updatedAt: "2026-11-23T00:00:00.000Z",
  });
  assert.deepEqual(JSON.parse((await prepareChatExecutionWrite({ ...f, request: { ...f.request, value: "" } })) ?? "null"),
    { previous: "removed-model", selection: { "localCli.model": "" } });
  assert.deepEqual(f.calls, []);
});

test("clearing the model value validates the nonempty inherited workspace model", async () => {
  const f = fixture(null);
  await f.deps.settingsRepo.saveWorkspaceValue({
    scope: "workspace", workspaceId: "workspace", principalId: null, settingId: "localCli.model",
    valueJson: "inherited-model", state: "set", defVersion: 1, updatedBy: "person", originPluginId: null, seq: 1, updatedAt: "2026-11-23T00:00:00.000Z",
  });
  await f.deps.settingsRepo.saveUserValue({
    scope: "user", workspaceId: "workspace", principalId: "person", settingId: "localCli.model",
    valueJson: "my-model", state: "set", defVersion: 1, updatedBy: "person", originPluginId: null, seq: 2, updatedAt: "2026-11-23T00:00:00.000Z",
  });
  const { value: _value, ...request } = f.request;
  assert.deepEqual(JSON.parse((await prepareChatExecutionWrite({ ...f, request: { ...request, toolId: "settings_clear_value" } })) ?? "null"),
    { previous: ["fixture", "my-model", ""], selection: { agentId: "fixture", modelId: "inherited-model", effort: "" }, resolvedDefaultModel: null });
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: "inherited-model", effort: "" }]);
});


test("unregistered coordinates do not bind a chat selection", async () => {
  const f = fixture("must not validate");
  assert.equal(await prepareChatExecutionWrite({ ...f, request: { ...f.request, key: "unregistered" } }), null);
  assert.deepEqual(f.calls, []);
});

test.each([
  ["workspace scope", "Chat agent/model/effort changes require scope='user' for the current person."],
  ["denied permission", "Chat selection requires permission 'admin.assistant.use'."],
  ["missing inventory", "Chat agent inventory is unavailable. Try again after the assistant starts."],
  ["empty agent", "Set core.execution localCli.agentId at scope='user' first, using an available agent from the chat picker."],
] as const)("refuses %s before runtime validation", async (scenario, message) => {
  const f = fixture(null);
  const { assistantAgentInventory, ...baseDeps } = f.deps;
  const deps = { ...baseDeps,
    authorize: async () => ({ allowed: scenario !== "denied permission", reason: "fixture" }),
    ...(scenario === "missing inventory" ? {} : { assistantAgentInventory }),
  };
  const request = { ...f.request, scope: scenario === "workspace scope" ? "workspace" : "user",
    ...(scenario === "empty agent" ? { key: "localCli.agentId", value: "" } : {}),
  };
  await assert.rejects(prepareChatExecutionWrite({ ...f, deps, request }),
    (error: unknown) => error instanceof ToolInputError && error.message === message);
  assert.deepEqual(f.calls, []);
});

test.each(["default", ""])("binds the concrete default model when selecting %j", async (value) => {
  const f = fixture(null);
  // Clearing the override reaches inherited Default; setting empty explicitly is a repair.
  const request = { ...f.request, value, toolId: value === "" ? "settings_clear_value" : "settings_set_value" };
  assert.equal(await prepareChatExecutionWrite({ ...f, request }), JSON.stringify({
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: value, effort: "" }, resolvedDefaultModel: "model-a",
  }));
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: value, effort: "" }]);
});

test("an unresolved default does not invent a concrete model", async () => {
  const f = fixture(null);
  const { defaultModelResolution: _resolution, ...unresolved } = agent;
  const agents: DetectedAgent[] = [unresolved];
  const deps = { ...f.deps, assistantAgentInventory: { ...f.deps.assistantAgentInventory, listDetectedAssistantAgents: async () => agents } };
  assert.equal(await prepareChatExecutionWrite({ ...f, deps, request: { ...f.request, value: "default" } }), JSON.stringify({
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "default", effort: "" }, resolvedDefaultModel: null,
  }));
});


test("a registered unrelated setting bypasses chat selection policy", async () => {
  const f = fixture("must not validate");
  const definition: SettingDefinitionRecord = {
    settingId: "theme", version: 1, workspaceId: null, namespace: "core.display", key: "theme", ownerKind: "core", ownerId: null,
    schema: { type: "string" }, defaultValue: "dark", scopes: 6, secret: false,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: "now", updatedAt: "now",
  };
  const deps = { ...f.deps, settingsRepo: new InMemorySettingsRepo({ definitions: [definition] }) };
  assert.equal(await prepareChatExecutionWrite({ ...f, deps,
    request: { ...f.request, namespace: "core.display", key: "theme", value: "light", scope: "workspace" },
  }), null);
  assert.deepEqual(f.calls, []);
});

test("missing model and effort definitions bind empty siblings instead of undefined", async () => {
  const f = fixture(null);
  const definition: SettingDefinitionRecord = {
    settingId: "agent", version: 1, workspaceId: null, namespace: "core.execution", key: "localCli.agentId", ownerKind: "core", ownerId: null,
    schema: { type: "string" }, defaultValue: "fixture", scopes: 6, secret: false,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: "now", updatedAt: "now",
  };
  const deps = { ...f.deps, settingsRepo: new InMemorySettingsRepo({ definitions: [definition] }) };
  assert.equal(await prepareChatExecutionWrite({ ...f, deps, request: { ...f.request, key: "localCli.agentId", value: "fixture" } }), JSON.stringify({
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "", effort: "" }, resolvedDefaultModel: "model-a",
  }));
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: "", effort: "" }]);
});

test("clearing a retired model definition binds an empty inherited model", async () => {
  const f = fixture(null);
  const definition = await f.deps.settingsRepo.findDefinitionBySettingId({ settingId: "localCli.model" });
  assert.ok(definition);
  await f.deps.settingsRepo.saveDefinition({ ...definition, status: "tombstone" });
  const request = { ...f.request, toolId: "settings_clear_value" };

  assert.equal(await prepareChatExecutionWrite({ ...f, request }), JSON.stringify({
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "", effort: "" }, resolvedDefaultModel: "model-a",
  }));
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: "", effort: "" }]);
});
