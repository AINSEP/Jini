import { set, type SetValueRequired } from "../write-values.js";
import { expect, test, vi } from "vitest";
import { InMemorySettingsPrincipalLookup } from "./principal.fixture.js";
import { InMemorySettingsRepo, createCmsSettingsService,
  type AuthorizeFn, type SettingDefinitionRecord, type SettingsPermissions } from "../index.js";

const permissions: SettingsPermissions = {
  read: "prefs.read", readRaw: "prefs.raw", readDefinitions: "prefs.list", readOtherUser: "prefs.other.read",
  manageDefinitions: "prefs.manage", writeGlobal: "prefs.global", writeWorkspace: "prefs.workspace",
  writeUserSelf: "prefs.self", writeUserOther: "prefs.other", reset: { global: "reset.all", workspace: "reset.workspace", user: "reset.self" },
};

// Pins every branch of the CMS adapter that the shared contract suite (settings-cms.test.ts) does not reach.
const NOW = "2026-09-01T00:00:00.000Z";
function definition(overrides: Partial<SettingDefinitionRecord> = {}): SettingDefinitionRecord {
  return { settingId: "color-setting", version: 1, workspaceId: null, namespace: "core.preferences", key: "color",
    ownerKind: "core", ownerId: null, schema: { type: "string" }, defaultValue: "paper", scopes: 7, secret: false,
    status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null, createdAt: NOW, updatedAt: NOW, ...overrides };
}
function setup(definitions: SettingDefinitionRecord[] = [definition()]) {
  const repo = new InMemorySettingsRepo({ definitions });
  const authorize = vi.fn<AuthorizeFn>(async () => ({ allowed: true, reason: "allowed" }));
  let id = 0;
  const deps = { repo, authorize, clock: { nowMs: () => Date.parse(NOW) }, ids: { newId: () => `new-${++id}` }, principals: new InMemorySettingsPrincipalLookup([]) };
  return { repo, authorize, set: (input: SetValueRequired["input"]) => set({ deps, input }), service: createCmsSettingsService({ deps, permissions }) };
}
const ctx = { callerPrincipalId: "me", authWorkspaceId: "workspace-a" };

test.each([
  ["settings.global.write", "global", "prefs.global"],
  ["settings.workspace.write", "workspace", "prefs.workspace"],
] as const)("CMS permission %s is translated to the host grant for a %s write", async (_cms, scope, hostPermission) => {
  const f = setup();
  await f.service.clear({ namespace: "core.preferences", key: "color", scope, workspaceId: "workspace-a", ...ctx });
  expect(f.authorize.mock.calls.map(([input]) => input.permission)).toEqual([hostPermission]);
});

test("CMS permission settings.user.write is translated to the host's other-user grant before the target is resolved", async () => {
  const f = setup();
  await expect(f.service.clear({ namespace: "core.preferences", key: "color", scope: "user", workspaceId: "workspace-a", ...ctx,
    principalId: "them" })).rejects.toThrow("principal 'them' was not found in workspace 'workspace-a'");
  expect(f.authorize.mock.calls.map(([input]) => input.permission)).toEqual(["prefs.other"]);
});

test("raw returns null for an unknown definition without reading any value layer", async () => {
  const f = setup();
  const reads = vi.spyOn(f.repo, "getGlobalValue");
  expect(await f.service.raw({ namespace: "core.preferences", key: "missing", workspaceId: "workspace-a", principalId: "me" })).toBeNull();
  expect(reads).not.toHaveBeenCalled();
});

test("raw reports every set layer side by side with the default", async () => {
  const f = setup();
  for (const [scope, value] of [["global", "g"], ["workspace", "w"], ["user", "u"]] as const) {
    await f.set({ namespace: "core.preferences", key: "color", scope, workspaceId: "workspace-a", ...ctx, value });
  }
  expect(await f.service.raw({ namespace: "core.preferences", key: "color", workspaceId: "workspace-a", principalId: "me" }))
    .toEqual({ key: "core.preferences.color", global: "g", workspace: "w", user: "u", default: "paper" });
});

test("effective lists only the requested namespace's keys", async () => {
  const f = setup([definition(), definition({ settingId: "other", namespace: "core.other", key: "size" })]);
  expect(await f.service.effective({ namespace: "core.other", workspaceId: "workspace-a", principalId: undefined }))
    .toEqual([{ key: "size", value: "paper", sourceLayer: "default", defVersion: 1 }]);
});

test("a workspace reset of a core namespace clears nothing because core keys live in the platform partition (reported, not fixed)", async () => {
  const f = setup();
  await f.set({ namespace: "core.preferences", key: "color", scope: "workspace", workspaceId: "workspace-a", ...ctx, value: "blue" });
  const result = await f.service.reset({ namespace: "core.preferences", scope: "workspace", workspaceId: "workspace-a", ...ctx });
  expect(result).toEqual({ clearedCount: 0, revisionSeqs: [] });
  expect((await f.repo.getWorkspaceValue({ workspaceId: "workspace-a", settingId: "color-setting" }))?.valueJson).toBe("blue");
});

test("a workspace reset without a body workspace lists keys from the auth workspace", async () => {
  const f = setup([definition({ settingId: "site-color", namespace: "site.preferences", ownerKind: "site", workspaceId: "workspace-a" })]);
  await f.set({ namespace: "site.preferences", key: "color", scope: "workspace", workspaceId: "workspace-a", ...ctx, value: "blue" });
  const listed = vi.spyOn(f.repo, "listActiveDefinitions");
  // The key list comes from the auth workspace, but CMS itself resolves each key without a target workspace.
  await expect(f.service.reset({ namespace: "site.preferences", scope: "workspace", ...ctx }))
    .rejects.toThrow("setting 'site.preferences.color' was not found");
  expect(listed).toHaveBeenCalledWith({ workspaceId: "workspace-a" });
});

test("a workspace reset with neither a body nor an auth workspace lists platform keys", async () => {
  const f = setup();
  const listed = vi.spyOn(f.repo, "listActiveDefinitions");
  expect(await f.service.reset({ namespace: "core.preferences", scope: "workspace", callerPrincipalId: "me" }))
    .toEqual({ clearedCount: 1, revisionSeqs: [1] });
  expect(listed).toHaveBeenCalledWith({ workspaceId: null });
});
