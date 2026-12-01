import { expect, test, vi } from "vitest";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import { buildByokConfigFromLedger, buildLocalCliConfigFromLedger, readExecutionMode, readByokProtocol, readByokProviderId, selectedLocalCliModel, selectedLocalCliReasoning, createExecutionSettingsLedger, hasTypedAdminKey, hasUsableAdminKey, reconcileExecutionConfigRefresh } from "../execution-settings-ledger.js";

test("reads, refreshes and diff writes keep both current and previous keys out of the ledger", async () => {
  const defaults: ExecutionConfig = { mode: "byok", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "https://example.test", model: "old" }, localCli: { agentId: null } };
  const setSetting = vi.fn(async () => {});
  const ledger = createExecutionSettingsLedger({
    defaults,
    port: { getSettingsEffective: async () => [{ key: "byok.apiKey", value: "sk-STORED" }], setSetting },
    isUnregisteredNamespace: () => false,
    reportRestoreFailure: vi.fn(),
  }, {});
  const loaded = await ledger.loadExecutionConfig({}, {});
  expect(loaded.byok.apiKey).toBe("");
  const current = { ...loaded, byok: { ...loaded.byok, apiKey: "sk-TYPED" } };
  const refreshed = reconcileExecutionConfigRefresh({ current, loaded }, {});
  expect(refreshed.byok.apiKey).toBe("sk-TYPED");
  await ledger.saveExecutionConfig({ next: refreshed, previous: loaded }, {});
  expect(setSetting).not.toHaveBeenCalled();
  const next = { ...loaded, byok: { ...loaded.byok, model: "new" } };
  expect(await ledger.saveExecutionConfig({ next, previous: current }, {})).toEqual(["byok.model"]);
  expect(setSetting.mock.calls).toEqual([[{ namespace: "core.execution", key: "byok.model", scope: "workspace", valueJson: "new" }, {}]]);
  expect(JSON.stringify(setSetting.mock.calls)).not.toContain("sk-");
});

test("selected Local CLI values write at user scope and the other fields at workspace scope", async () => {
  const defaults: ExecutionConfig = { mode: "byok", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  const setSetting = vi.fn(async () => {});
  const ledger = createExecutionSettingsLedger({ defaults, port: { getSettingsEffective: async () => [], setSetting }, isUnregisteredNamespace: () => false, reportRestoreFailure: vi.fn() }, {});
  const next: ExecutionConfig = { ...defaults, mode: "local-cli", localCli: { agentId: "selected", modelByAgentId: { selected: "model", other: "unused" }, reasoningByAgentId: { selected: "high", other: "low" } } };
  await ledger.saveExecutionConfig({ next, previous: defaults }, {});
  expect(setSetting.mock.calls).toEqual([
    [{ namespace: "core.execution", key: "mode", scope: "workspace", valueJson: "local-cli" }, {}],
    [{ namespace: "core.execution", key: "localCli.agentId", scope: "user", valueJson: "selected" }, {}],
    [{ namespace: "core.execution", key: "localCli.model", scope: "user", valueJson: "model" }, {}],
    [{ namespace: "core.execution", key: "localCli.reasoning", scope: "user", valueJson: "high" }, {}],
  ]);
});

test("distinguishes a typed key from a stored key, treating whitespace as empty", () => {
  expect(hasUsableAdminKey({ apiKey: " fixture ", stored: null })).toBe(true);
  expect(hasUsableAdminKey({ apiKey: " \t ", stored: { isSet: true } })).toBe(true);
  expect(hasUsableAdminKey({ apiKey: " \t ", stored: { isSet: false } })).toBe(false);
  expect(hasUsableAdminKey({ apiKey: "", stored: null })).toBe(false);
  expect(hasTypedAdminKey({ apiKey: " fixture " })).toBe(true);
  expect(hasTypedAdminKey({ apiKey: " \t " })).toBe(false);
});

test("hydrates a concrete token cap without reading key bytes and omits the unset cap", async () => {
  const defaults: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "" }, localCli: { agentId: null } };
  const getSettingsEffective = vi.fn()
    .mockResolvedValueOnce([{ key: "byok.maxTokens", value: 4096 }, { key: "byok.apiKey", value: "fixture" }])
    .mockResolvedValueOnce([{ key: "byok.maxTokens", value: 0 }])
    .mockResolvedValueOnce([{ key: "byok.maxTokens", value: "4096" }]);
  const ledger = createExecutionSettingsLedger({ defaults, port: { getSettingsEffective, setSetting: vi.fn() },
    isUnregisteredNamespace: () => false, reportRestoreFailure: vi.fn() });
  expect((await ledger.loadExecutionConfig({})).byok).toEqual({ ...defaults.byok, maxTokens: 4096 });
  expect((await ledger.loadExecutionConfig({})).byok).toStrictEqual(defaults.byok);
  expect((await ledger.loadExecutionConfig({})).byok).toStrictEqual(defaults.byok);
  expect(getSettingsEffective.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ namespace: "core.execution" }, {}]));
});

test("returns defaults only for an unregistered namespace, preserving any other read failure", async () => {
  const defaults: ExecutionConfig = { mode: "local-cli", byok: { protocol: "openai", providerId: null, apiKey: "", baseUrl: "", model: "default-model" }, localCli: { agentId: null } };
  const cold = new Error("No execution definitions");
  const offline = new Error("Ledger offline");
  const getSettingsEffective = vi.fn().mockRejectedValueOnce(cold).mockRejectedValueOnce(offline);
  const isUnregisteredNamespace = vi.fn(({ error }: { error: unknown }) => error === cold);
  const ledger = createExecutionSettingsLedger({ defaults, port: { getSettingsEffective, setSetting: vi.fn() },
    isUnregisteredNamespace, reportRestoreFailure: vi.fn() });
  await expect(ledger.loadExecutionConfig({})).resolves.toBe(defaults);
  await expect(ledger.loadExecutionConfig({})).rejects.toBe(offline);
  expect(isUnregisteredNamespace.mock.calls).toEqual([[{ error: cold }, {}], [{ error: offline }, {}]]);
});


test.each([[undefined, "host-provider"], [null, null], [7, "host-provider"], [true, "host-provider"], ["unknown", "unknown"]] as const)("invalid ledger values (%s) retain non-default host defaults", (raw, providerId) => {
  expect(readExecutionMode({ raw, fallback: "byok" })).toBe("byok");
  expect(readByokProtocol({ raw, fallback: "azure" })).toBe("azure");
  expect(readByokProviderId({ raw, fallback: "host-provider" })).toBe(providerId);
});

test.each([
  { raw: 'local-cli', fallback: 'byok' },
  { raw: 'byok', fallback: 'local-cli' },
] as const)('honors stored execution mode $raw over host default $fallback', ({ raw, fallback }) => {
  expect(readExecutionMode({ raw, fallback })).toBe(raw);
});

test("hydrates explicit provider and CLI picks while ignoring orphaned model and reasoning rows", () => {
  const defaults: ExecutionConfig = { mode: "byok", byok: { protocol: "azure", providerId: "default", apiKey: "", baseUrl: "https://default.test", model: "fallback" }, localCli: { agentId: null } };
  expect(buildByokConfigFromLedger({ byKey: new Map<string, unknown>([["byok.protocol", "google"], ["byok.providerId", null], ["byok.baseUrl", 12], ["byok.model", "chosen"]]), defaults })).toEqual({ protocol: "google", providerId: null, apiKey: "", baseUrl: "https://default.test", model: "chosen" });
  const byKey = new Map<string, unknown>([["localCli.agentId", "  cli  "], ["localCli.model", "  model  "], ["localCli.reasoning", " high "]]);
  expect(buildLocalCliConfigFromLedger({ byKey })).toEqual({ agentId: "cli", modelByAgentId: { cli: "model" }, reasoningByAgentId: { cli: "high" } });
  byKey.set("localCli.agentId", " ");
  expect(buildLocalCliConfigFromLedger({ byKey })).toStrictEqual({ agentId: null });
  const config: ExecutionConfig = { ...defaults, localCli: { agentId: "selected", modelByAgentId: { other: "wrong" }, reasoningByAgentId: { other: "wrong" } } };
  expect(selectedLocalCliModel({ config })).toBe("");
  expect(selectedLocalCliReasoning({ config })).toBe("");
  expect(selectedLocalCliModel({ config: { ...defaults, localCli: { agentId: "selected" } } })).toBe("");
  expect(selectedLocalCliReasoning({ config: { ...defaults, localCli: { agentId: "selected" } } })).toBe("");
});
