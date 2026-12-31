import assert from "node:assert/strict";
import { test } from "vitest";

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
  return { deps, request, calls, validateRuntimeSelection, definitions };
}

test("the injected selection check receives the live inventory and the resulting selection", async () => {
  const f = fixture(null);
  const bound = await prepareChatExecutionWrite(f);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0], { agents: [agent], agentId: "fixture", modelId: "model-a", effort: "" });
  assert.equal(bound, JSON.stringify({ previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "model-a", effort: "" }, resolvedDefaultModel: null }));
});

test("unregistered and unrelated settings bypass the chat selection validator", async () => {
  const f = fixture("must not validate");
  assert.equal(await prepareChatExecutionWrite({ ...f, request: { ...f.request, key: "unregistered" } }), null);
  const definitions = f.definitions.map(d => ({ ...d, namespace: "other" }));
  const deps = { ...f.deps, settingsRepo: new InMemorySettingsRepo({ definitions }) };
  assert.equal(await prepareChatExecutionWrite({ ...f, deps, request: { ...f.request, namespace: "other" } }), null);
  assert.deepEqual(f.calls, []);
});

test("workspace changes and missing assistant entitlement refuse before discovery", async () => {
  const f = fixture(null);
  const authorizations: unknown[] = [];
  const deps = { ...f.deps, assistantAgentInventory: {
    listAssistantAgents: async () => { throw new Error("discovery must follow authorization"); },
    listDetectedAssistantAgents: async () => { throw new Error("inventory must follow authorization"); },
  }, authorize: async (input: unknown) => {
    authorizations.push(input); return { allowed: false, reason: "denied" };
  } };
  await assert.rejects(prepareChatExecutionWrite({ ...f, deps, request: { ...f.request, scope: "workspace" } }),
    { message: "Chat agent/model/effort changes require scope='user' for the current person." });
  assert.deepEqual(authorizations, []);
  await assert.rejects(prepareChatExecutionWrite({ ...f, deps }),
    { message: "Chat selection requires permission 'admin.assistant.use'." });
  assert.deepEqual(authorizations, [{ principalId: "person", workspaceId: "workspace", permission: "admin.assistant.use" }]);
  assert.deepEqual(f.calls, []);
});

test.each(["", 42, null])("rejects an invalid resulting agent %j before runtime validation", async value => {
  const f = fixture(null);
  await assert.rejects(prepareChatExecutionWrite({ ...f, request: { ...f.request, key: "localCli.agentId", value } }),
    { message: "Set core.execution localCli.agentId at scope='user' first, using an available agent from the chat picker." });
  assert.deepEqual(f.calls, []);
});

test("requires the shared live inventory rather than silently accepting a selection", async () => {
  const f = fixture(null);
  const { assistantAgentInventory: _inventory, ...deps } = f.deps;
  await assert.rejects(prepareChatExecutionWrite({ ...f, deps }),
    { message: "Chat agent inventory is unavailable. Try again after the assistant starts." });
  assert.deepEqual(f.calls, []);
});

test.each(["", "default"])("clearing to inherited %j binds its concrete default model after discovery", async inherited => {
  const f = fixture(null);
  await f.deps.settingsRepo.saveWorkspaceValue({
    scope: "workspace", workspaceId: "workspace", principalId: null, settingId: "localCli.model",
    valueJson: inherited, state: "set", defVersion: 1, updatedBy: "person", originPluginId: null, seq: 1, updatedAt: "now",
  });
  const discovery: unknown[] = [];
  f.deps.assistantAgentInventory.listAssistantAgents = async (...args: unknown[]) => { discovery.push(args); return []; };
  f.deps.assistantAgentInventory.listDetectedAssistantAgents = async () => { discovery.push("detected"); return [agent]; };
  const result = await prepareChatExecutionWrite({ ...f, request: { ...f.request, toolId: "settings_clear_value" } });
  assert.deepEqual(JSON.parse(result ?? "null"), {
    previous: ["fixture", inherited, ""], selection: { agentId: "fixture", modelId: inherited, effort: "" }, resolvedDefaultModel: "model-a",
  });
  assert.deepEqual(discovery, [[{}, { waitForProbe: true }], "detected"]);
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: inherited, effort: "" }]);
});

test("an agent without native default-model diagnostics records no concrete resolution", async () => {
  const f = fixture(null);
  const detected = { ...agent };
  delete detected.defaultModelResolution;
  f.deps.assistantAgentInventory.listDetectedAssistantAgents = async () => [detected];
  const result = await prepareChatExecutionWrite({ ...f, request: { ...f.request, value: "default" } });
  assert.deepEqual(JSON.parse(result ?? "null"), {
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "default", effort: "" }, resolvedDefaultModel: null,
  });
  assert.deepEqual(f.calls, [{ agents: [detected], agentId: "fixture", modelId: "default", effort: "" }]);
});

test("waits for the shared probe before validating a selection with an unregistered sibling axis", async () => {
  const f = fixture(null);
  const settingsRepo = new InMemorySettingsRepo({ definitions: f.definitions.filter(d => d.key !== "localCli.reasoning") });
  let releaseProbe!: () => void;
  let enteredProbe!: () => void;
  const probe = new Promise<void>(resolve => { releaseProbe = resolve; });
  const entered = new Promise<void>(resolve => { enteredProbe = resolve; });
  const discovery: string[] = [];
  const deps = { ...f.deps, settingsRepo, assistantAgentInventory: {
    listAssistantAgents: async () => { enteredProbe(); await probe; discovery.push("finished"); },
    listDetectedAssistantAgents: async () => { discovery.push("detected"); return [agent]; },
  } };
  const pending = prepareChatExecutionWrite({ ...f, deps });
  await entered;
  assert.deepEqual(discovery, []);
  assert.deepEqual(f.calls, []);
  releaseProbe();
  assert.deepEqual(JSON.parse((await pending) ?? "null"), {
    previous: ["fixture", "", ""], selection: { agentId: "fixture", modelId: "model-a", effort: "" }, resolvedDefaultModel: null,
  });
  assert.deepEqual(discovery, ["finished", "detected"]);
  assert.deepEqual(f.calls, [{ agents: [agent], agentId: "fixture", modelId: "model-a", effort: "" }]);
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

test.each([
  ["localCli.reasoning", "high", { savedModelId: "retired-model" }],
  ["localCli.agentId", "other", {}],
])("a change of %s passes the saved model to the check only while its agent stays", async (key, value, expected) => {
  const f = fixture(null);
  await f.deps.settingsRepo.saveUserValue({
    scope: "user", workspaceId: "workspace", principalId: "person", settingId: "localCli.model",
    valueJson: "retired-model", state: "set", defVersion: 1, updatedBy: "person", originPluginId: null, seq: 1, updatedAt: "now",
  });
  const saved: unknown[] = [];
  await prepareChatExecutionWrite({ ...f, request: { ...f.request, key, value },
    validateRuntimeSelection: (_required, optional) => { saved.push(optional); return null; } });
  assert.deepEqual(saved, [expected]);
});
