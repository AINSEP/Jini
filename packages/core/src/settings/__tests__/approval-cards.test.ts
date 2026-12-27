import { expect, test, vi } from "vitest";
import { APPROVAL_CARDS_NAMESPACE, APPROVAL_CARD_SWITCHES, DEFAULT_APPROVAL_CARDS, readApprovalCardsSettings } from "../approval-cards.js";
import { ensureSettingsUiTabDefinitions } from "../ui-tab-definitions.js";
import { fixture } from "./write-tool-fixture.js";

test("the defaults also apply to hosts without a settings store", async () => {
  expect(await readApprovalCardsSettings({ scopeContext: {} })).toEqual(DEFAULT_APPROVAL_CARDS);
});

test.each(APPROVAL_CARD_SWITCHES)("$key always requires a card for assistant writes and resets", async ({ key, defaultValue }) => {
  const confirmWrite = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const f = fixture([], { confirmationSettings: [], confirmWrite });
  let next = 0;
  await ensureSettingsUiTabDefinitions({
    settingsRepo: f.settingsRepo, clock: f.deps.clock, ids: { newId: () => `setting-${++next}` }, principals: f.deps.principalRepo,
  }, { systemPrincipalId: "00000000-0000-4000-8000-000000000001" });
  const read = (principalId: string) => readApprovalCardsSettings({ repo: f.settingsRepo, scopeContext: { workspaceId: f.deps.workspaceId, principalId } });
  const request = { namespace: APPROVAL_CARDS_NAMESPACE, key, scope: "user", value: !defaultValue };
  expect((await read("caller"))[key]).toBe(defaultValue);
  await f.call("settings_set_value", request);
  expect(confirmWrite).toHaveBeenCalledTimes(1);
  expect((await read("caller"))[key]).toBe(defaultValue);
  await f.call("settings_set_value", request);
  expect(confirmWrite).toHaveBeenCalledTimes(2);
  expect((await read("caller"))[key]).toBe(!defaultValue);
  expect((await read("other"))[key]).toBe(defaultValue);
  await f.call("settings_clear_value", { namespace: APPROVAL_CARDS_NAMESPACE, key, scope: "user" });
  expect(confirmWrite).toHaveBeenCalledTimes(3);
  expect((await read("caller"))[key]).toBe(defaultValue);
});
