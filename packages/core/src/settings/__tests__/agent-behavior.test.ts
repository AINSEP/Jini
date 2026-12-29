import { describe, expect, test, vi } from "vitest";
import { AGENT_BEHAVIOR_NAMESPACE, readAgentBehaviorSettings, type AgentBehaviorKey } from "../agent-behavior.js";
import { ensureSettingsUiTabDefinitions } from "../ui-tab-definitions.js";
import { fixture } from "./write-tool-fixture.js";

/** `answer`: what the human card returns, or "no card" for a host without one. */
async function boot({ answer = true, replacedList = false }: { answer?: boolean | "no card"; replacedList?: boolean } = {}) {
  const confirmWrite = vi.fn(async () => answer === true);
  const f = fixture([], { ...(answer === "no card" ? {} : { confirmWrite }), ...(replacedList ? { confirmationSettings: [] } : {}) });
  let next = 0;
  await ensureSettingsUiTabDefinitions({
    settingsRepo: f.settingsRepo, clock: f.deps.clock, ids: { newId: () => `setting-${++next}` },
    principals: f.deps.principalRepo,
  }, { systemPrincipalId: "00000000-0000-4000-8000-000000000001" });
  return { ...f, confirmWrite };
}

const cases: [AgentBehaviorKey, boolean, boolean][] = [
  ["askBeforeBrowserPosting", true, true],
  ["allowBuiltInTools", true, true],
  ["allowDesktopControl", false, true],
  ["allowDeleteWithoutApproval", false, true],
  ["allowDeleteWithoutAsking", false, true],
  ["allowTerminalTool", false, true],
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

const deleteSwitches = ["allowDeleteWithoutApproval", "allowDeleteWithoutAsking"] as const;

describe.each(deleteSwitches)("%s is a person's switch", (key) => {
  const noCard = { namespace: AGENT_BEHAVIOR_NAMESPACE, key };

  test.each([
    ["the host replaces the confirmation list", { answer: false, replacedList: true }, 1],
    ["the user declines the card", { answer: false }, 1],
    ["the host has no confirmation card", { answer: "no card" as const, replacedList: true }, 0],
  ])("the assistant can not turn it on when %s", async (_why, host, asked) => {
    const f = await boot(host);
    await f.call("settings_set_value", { ...noCard, scope: "user", value: true }).catch(() => undefined);
    expect(f.confirmWrite).toHaveBeenCalledTimes(asked);
    expect((await readAgentBehaviorSettings({ repo: f.settingsRepo,
      scopeContext: { workspaceId: f.deps.workspaceId, principalId: "caller" },
    }))[key]).toBe(false);
  });

  test.each([[true, true], [false, false]])("is listed as protected with a card available: %s", async (canConfirm, writable) => {
    const f = await boot({ replacedList: true, answer: canConfirm || "no card" });
    expect(await f.call("settings_list_definitions", {})).toMatchObject({
      data: expect.arrayContaining([expect.objectContaining({ ...noCard, confirmationRequired: true, agentWritable: writable })]),
    });
  });
});
