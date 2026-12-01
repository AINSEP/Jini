import { set, type SetValueRequired } from "../write-values.js";
import { expect, test, vi } from "vitest";
import { InMemorySettingsPrincipalLookup } from "./principal.fixture.js";
import { InMemorySettingsRepo, ForbiddenError, createCmsSettingsService,
  type SettingDefinitionRecord, type SettingsPermissions } from "../index.js";

const permissions: SettingsPermissions = {
  read: "prefs.read", readRaw: "prefs.raw", readDefinitions: "prefs.list", readOtherUser: "prefs.other.read",
  manageDefinitions: "prefs.manage", writeGlobal: "prefs.global", writeWorkspace: "prefs.workspace",
  writeUserSelf: "prefs.self", writeUserOther: "prefs.other", reset: { global: "reset.all", workspace: "reset.workspace", user: "reset.self" },
};

const NOW = "2026-09-01T00:00:00.000Z";
function definition(overrides: Partial<SettingDefinitionRecord> = {}): SettingDefinitionRecord {
  return { settingId: "color-setting", version: 1, workspaceId: null, namespace: "core.preferences", key: "color",
    ownerKind: "core", ownerId: null, schema: { type: "string" }, defaultValue: "paper", scopes: 7, secret: false,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: NOW, updatedAt: NOW, ...overrides };
}
function setup(definitions: SettingDefinitionRecord[] = [definition()]) {
  const repo = new InMemorySettingsRepo({ definitions });
  const authorize = vi.fn(async () => ({ allowed: true, reason: "allowed" }));
  let id = 0;
  const deps = { repo, authorize, clock: { nowMs: () => Date.parse(NOW)}, ids: { newId: () => `new-${++id}` }, principals: new InMemorySettingsPrincipalLookup([]) };
  return { repo, authorize, set: (input: SetValueRequired["input"]) => set({ deps, input }), service: createCmsSettingsService({ deps, permissions }) };
}
// Generalized CMS/host write contracts: a value and its revision are committed together,
// while read and write layers retain the original behavior through the adapter.
test("the bound writer preserves values/revisions and the CMS adapter maps clear permissions and reads self", async () => {
  const f = setup();
  const result = await f.set({ namespace: "core.preferences", key: "color", scope: "user", workspaceId: "workspace-a",
    callerPrincipalId: "me", authWorkspaceId: "workspace-a", value: "blue" });
  expect(f.authorize).toHaveBeenCalledWith({ principalId: "me", workspaceId: "workspace-a", permission: "settings.user.self.write", entityType: "setting-value" });
  expect(await f.repo.getUserValue({ workspaceId: "workspace-a", principalId: "me", settingId: "color-setting" })).toMatchObject({ valueJson: "blue", seq: result.revisionSeq });
  expect(await f.repo.listRevisions({ settingId: "color-setting" })).toMatchObject([{ op: "set", seq: result.revisionSeq }]);
  expect(await f.service.effective({ namespace: "core.preferences", workspaceId: "workspace-a", principalId: "me" }))
    .toEqual([{ key: "color", value: "blue", sourceLayer: "user", defVersion: 1 }]);
  expect(await f.service.raw({ namespace: "core.preferences", key: "color", workspaceId: "workspace-a", principalId: undefined }))
    .toEqual({ key: "core.preferences.color", global: null, workspace: null, user: null, default: "paper" });
  const cleared = await f.service.clear({ namespace: "core.preferences", key: "color", scope: "user", workspaceId: "workspace-a", callerPrincipalId: "me", authWorkspaceId: "workspace-a" });
  expect(cleared.revisionSeq).toBeGreaterThan(result.revisionSeq);
  expect(f.authorize).toHaveBeenLastCalledWith({ principalId: "me", workspaceId: "workspace-a", permission: "prefs.self", entityType: "setting-value" });
  expect(await f.service.raw({ namespace: "core.preferences", key: "color", workspaceId: "workspace-a", principalId: "me" }))
    .toEqual({ key: "core.preferences.color", global: null, workspace: null, user: null, default: "paper" });
});
test("the bound writer remains the authorization gate when an HTTP precheck is bypassed", async () => {
  const f = setup(); f.authorize.mockResolvedValue({ allowed: false, reason: "no_grant" });
  await expect(f.set({ namespace: "core.preferences", key: "color", scope: "workspace", workspaceId: "workspace-a",
    callerPrincipalId: "me", authWorkspaceId: "workspace-a", value: "blue" })).rejects.toBeInstanceOf(ForbiddenError);
  expect(await f.repo.listRevisions({ settingId: "color-setting" })).toEqual([]);
});
test("global reset maps the coarse reset grant and returns paired revision ids", async () => {
  const f = setup();
  await f.set({ namespace: "core.preferences", key: "color", scope: "global", callerPrincipalId: "me", authWorkspaceId: "workspace-a", value: "blue" });
  f.authorize.mockClear();
  const result = await f.service.reset({ namespace: "core.preferences", scope: "global", callerPrincipalId: "me", authWorkspaceId: "workspace-a" });
  expect(result.clearedCount).toBe(1); expect(result.revisionSeqs.length).toBe(1);
  expect(f.authorize.mock.calls).toEqual([[{ principalId: "me", permission: "reset.all", workspaceId: "workspace-a", entityType: "setting-namespace" }]]);
  expect((await f.repo.listRevisions({ settingId: "color-setting" })).map((r) => r.op)).toEqual(["set", "clear"]);
});
