import { expect, test, vi } from "vitest";
import { AGENT_BEHAVIOR_NAMESPACE, readAgentBehaviorSettings, type AgentBehaviorKey } from "../agent-behavior.js";
import { ensureSettingsUiTabDefinitions } from "../ui-tab-definitions.js";
import { fixture } from "./write-tool-fixture.js";

async function boot() {
  const confirmWrite = vi.fn(async () => true);
  const f = fixture([], { confirmWrite });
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
