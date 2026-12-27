import { expect, test, vi } from "vitest";
import { AGENT_BEHAVIOR_NAMESPACE, readAgentBehaviorSettings, type AgentBehaviorKey } from "../agent-behavior.js";
import { ensureSettingsUiTabDefinitions } from "../ui-tab-definitions.js";
import { fixture } from "./write-tool-fixture.js";

async function boot(overrides: Parameters<typeof fixture>[1] = {}) {
  const confirmWrite = "confirmWrite" in overrides ? overrides.confirmWrite : vi.fn(async () => true);
  const spy = confirmWrite && vi.fn(confirmWrite);
  const f = fixture([], { ...overrides, confirmWrite: spy });
  let next = 0;
  await ensureSettingsUiTabDefinitions({
    settingsRepo: f.settingsRepo, clock: f.deps.clock, ids: { newId: () => `setting-${++next}` },
    principals: f.deps.principalRepo,
  }, { systemPrincipalId: "00000000-0000-4000-8000-000000000001" });
  return { ...f, confirmWrite: spy };
}

const cases: [AgentBehaviorKey, boolean, boolean][] = [
  ["askBeforeBrowserPosting", true, true],
  ["allowBuiltInTools", true, true],
  ["allowDesktopControl", false, true],
  ["allowDeleteWithoutApproval", false, true],
  ["reuseExistingItem", true, false],
];

test.each(cases)("%s defaults to %s and persists a caller-only tool write", async (key, defaultValue, needsApproval) => {
  const f = await boot();
  const read = (principalId: string) => readAgentBehaviorSettings({
    repo: f.settingsRepo, scopeContext: { workspaceId: f.deps.workspaceId, principalId },
  });
  const namespace = AGENT_BEHAVIOR_NAMESPACE;
  expect(await f.call("settings_get_effective", { namespace })).toMatchObject({
    data: expect.arrayContaining([expect.objectContaining({ key, value: defaultValue })]),
  });
  await f.call("settings_set_value", { namespace, key, scope: "user", value: !defaultValue });
  expect(f.confirmWrite).toHaveBeenCalledTimes(needsApproval ? 1 : 0);
  expect((await read("caller"))[key]).toBe(!defaultValue);
  expect((await read("other"))[key]).toBe(defaultValue);
});

const noCard = { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowDeleteWithoutApproval" } as const;

test.each([
  ["the host replaces the confirmation list", { confirmationSettings: [] }, async () => false],
  ["the user declines the card", {}, async () => false],
  ["the host has no confirmation card", { confirmationSettings: [] }, undefined],
])("the assistant can not allow deleting without a card when %s", async (_why, extra, confirmWrite) => {
  const f = await boot({ ...extra, confirmWrite });
  await f.call("settings_set_value", { ...noCard, scope: "user", value: true }).catch(() => undefined);
  if (confirmWrite) expect(f.confirmWrite).toHaveBeenCalledTimes(1);
  expect((await readAgentBehaviorSettings({ repo: f.settingsRepo,
    scopeContext: { workspaceId: f.deps.workspaceId, principalId: "caller" },
  })).allowDeleteWithoutApproval).toBe(false);
});

test.each([[true, true], [false, false]])("lists the no-card switch as protected with a card available: %s", async (canConfirm, writable) => {
  const f = await boot({ confirmationSettings: [], ...(canConfirm ? {} : { confirmWrite: undefined }) });
  expect(await f.call("settings_list_definitions", {})).toMatchObject({
    data: expect.arrayContaining([expect.objectContaining({ ...noCard, confirmationRequired: true, agentWritable: writable })]),
  });
});
