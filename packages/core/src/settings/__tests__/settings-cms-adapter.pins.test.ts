import { set, type SetValueRequired } from "../write-values.js";
import { expect, test, vi } from "vitest";
import { InMemorySettingsPrincipalLookup } from "./principal.fixture.js";
import { createCmsSettingsChangeFeed } from "../cms-adapter.js";
import type { SettingRevisionRecord } from "../types.js";
import { InMemorySettingsRepo, applyDefinitions, createCmsSettingsService,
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
  return { repo, authorize, deps, set: (input: SetValueRequired["input"]) => set({ deps, input }), service: createCmsSettingsService({ deps, permissions }) };
}
const ctx = { callerPrincipalId: "me", authWorkspaceId: "workspace-a" };

function revision({ overrides = {} }: { overrides?: Partial<Omit<SettingRevisionRecord, 'seq'>> }): Omit<SettingRevisionRecord, 'seq'> {
  return {
    entityKind: 'value', settingId: 'color-setting', scope: 'global', workspaceId: null, principalId: null,
    op: 'set', beforeJson: null, afterJson: 'blue', defVersion: 1, actor: 'me', originPluginId: null,
    changeSetId: null, createdAt: NOW, ...overrides,
  };
}

test('CMS definition listing combines platform and caller workspace rows without disclosing another tenant', async () => {
  const platform = definition();
  const own = definition({ settingId: 'own', ownerKind: 'site', workspaceId: 'workspace-a', namespace: 'site.preferences' });
  const foreign = definition({ settingId: 'foreign', ownerKind: 'site', workspaceId: 'workspace-b', namespace: 'site.private' });
  const f = setup([platform, own, foreign]);
  expect(await f.service.listDefinitions({ workspaceId: 'workspace-a' })).toEqual([platform, own]);
});

test('CMS feed pages deduplicate visible namespaces and advance past missing definitions and other users', async () => {
  const f = setup();
  await f.repo.appendRevision(revision({}));
  await f.repo.appendRevision(revision({ overrides: { scope: 'workspace', workspaceId: 'workspace-a' } }));
  await f.repo.appendRevision(revision({ overrides: { settingId: 'deleted' } }));
  await f.repo.appendRevision(revision({ overrides: { scope: 'user', workspaceId: 'workspace-a', principalId: 'them' } }));
  await f.repo.appendRevision(revision({ overrides: { scope: 'workspace', workspaceId: 'workspace-b' } }));
  const feed = createCmsSettingsChangeFeed({ repo: f.repo });
  const viewer = { workspaceId: 'workspace-a', principalId: 'me' };
  expect(await feed.head({})).toBe(5);
  expect(await feed.collect({ sinceSeq: 0, limit: 2, viewer }))
    .toEqual({ namespaces: ['core.preferences'], cursor: 2, examinedCount: 2 });
  expect(await feed.collect({ sinceSeq: 2, limit: 2, viewer }))
    .toEqual({ namespaces: [], cursor: 4, examinedCount: 2 });
  expect(await feed.collect({ sinceSeq: 4, limit: 10, viewer }))
    .toEqual({ namespaces: [], cursor: 0, examinedCount: 0 });
});

test('CMS feed resolves renamed namespaces afresh on every batch', async () => {
  const f = setup();
  const feed = createCmsSettingsChangeFeed({ repo: f.repo });
  const viewer = { workspaceId: 'workspace-a', principalId: 'me' };
  expect(await feed.head({})).toBe(0);
  await f.repo.appendRevision(revision({}));
  expect(await feed.collect({ sinceSeq: 0, limit: 10, viewer }))
    .toEqual({ namespaces: ['core.preferences'], cursor: 1, examinedCount: 1 });
  await f.service.definitions({ ...ctx, items: [
    { op: 'rename', namespace: 'core.preferences', key: 'color', ownerKind: 'core', newNamespace: 'core.theme', newKey: 'tint' },
  ] });
  expect(await feed.head({})).toBe(2);
  expect(await feed.collect({ sinceSeq: 0, limit: 10, viewer }))
    .toEqual({ namespaces: ['core.theme'], cursor: 2, examinedCount: 2 });
});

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

test("workspace reset clears a saved platform setting once and skips other scopes and unset values", async () => {
  const f = setup([
    definition(),
    definition({ settingId: "alias", key: "old-color", status: "alias", aliasOfNamespace: "core.preferences", aliasOfKey: "color" }),
    definition({ settingId: "unset", key: "unset" }),
    definition({ settingId: "global", key: "global-only", scopes: 1 }),
  ]);
  await f.set({ namespace: "core.preferences", key: "color", scope: "workspace", workspaceId: "workspace-a", ...ctx, value: "blue" });
  const result = await f.service.reset({ namespace: "core.preferences", scope: "workspace", workspaceId: "workspace-a", ...ctx });
  expect(result).toEqual({ clearedCount: 1, revisionSeqs: [2] });
  expect((await f.repo.getWorkspaceValue({ workspaceId: "workspace-a", settingId: "color-setting" }))?.state).toBe("cleared");
  await expect(f.service.reset({ namespace: "core.preferences", scope: "workspace", ...ctx }))
    .resolves.toEqual({ clearedCount: 0, revisionSeqs: [] });
});

test("a workspace reset uses the auth workspace and prefers its definition for a shared key", async () => {
  const f = setup([
    definition({ namespace: "site.preferences" }),
    definition({ settingId: "site-color", namespace: "site.preferences", ownerKind: "site", workspaceId: "workspace-a", scopes: 2 }),
  ]);
  await f.set({ namespace: "site.preferences", key: "color", scope: "workspace", workspaceId: "workspace-a", ...ctx, value: "blue" });
  const listed = vi.spyOn(f.repo, "listActiveDefinitions");
  // The key list comes from the auth workspace, and CMS itself resolves each key without a target workspace in the request.
  await expect(f.service.reset({ namespace: "site.preferences", scope: "workspace", ...ctx }))
    .resolves.toEqual({ clearedCount: 1, revisionSeqs: [2] });
  expect(listed).toHaveBeenCalledWith({ workspaceId: "workspace-a" });
  expect(listed).toHaveBeenCalledWith({ workspaceId: null });
  expect((await f.repo.getWorkspaceValue({ workspaceId: "workspace-a", settingId: "site-color" }))?.state).toBe("cleared");
});

test("a workspace reset with neither a body nor an auth workspace lists platform keys", async () => {
  const f = setup();
  const listed = vi.spyOn(f.repo, "listActiveDefinitions");
  expect(await f.service.reset({ namespace: "core.preferences", scope: "workspace", callerPrincipalId: "me" }))
    .toEqual({ clearedCount: 0, revisionSeqs: [] });
  expect(listed).toHaveBeenCalledWith({ workspaceId: null });
});

test("a site registration is placed in the caller's auth workspace with every field coerced", async () => {
  const f = setup([]);
  const result = await f.service.definitions({ ...ctx, items: [
    { op: "register", namespace: "site.preferences", key: "limit", ownerKind: "site", schemaJson: { type: "number" }, defaultJson: 3, scopes: "2", secret: 0 },
  ] });
  expect(result).toEqual({ applied: [{ key: "site.preferences.limit", op: "register", status: "applied" }] });
  const [row] = await f.repo.listActiveDefinitions({ workspaceId: "workspace-a" });
  expect(row).toMatchObject({ namespace: "site.preferences", key: "limit", ownerKind: "site", workspaceId: "workspace-a", defaultValue: 3, scopes: 2, secret: false });
});

test("register batches every item into one write after the loop", async () => {
  const f = setup([]);
  await f.service.definitions({ ...ctx, items: [
    { namespace: "core.a", key: "one", ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "x", scopes: 2 },
    { namespace: "core.a", key: "two", ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "y", scopes: 2 },
  ] });
  expect(f.authorize).toHaveBeenCalledTimes(1);
  expect((await f.repo.listActiveDefinitions({ workspaceId: null })).map((d) => d.key)).toEqual(["one", "two"]);
});

test("an item missing namespace and key registers the empty strings and fails CMS validation", async () => {
  const f = setup([]);
  await expect(f.service.definitions({ ...ctx, items: [{ ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "x", scopes: 2 }] }))
    .rejects.toThrow(/namespace/i);
});

test("rename forwards newNamespace and newKey to CMS", async () => {
  const f = setup();
  const result = await f.service.definitions({ ...ctx, items: [
    { op: "rename", namespace: "core.preferences", key: "color", ownerKind: "core", newNamespace: "core.theme", newKey: "tint" },
  ] });
  expect(result).toEqual({ applied: [{ key: "core.preferences.color", op: "rename", status: "applied" }] });
  expect(await f.repo.findActiveDefinition({ namespace: "core.theme", key: "tint", workspaceId: null })).toMatchObject({ settingId: "color-setting" });
});

test("retype forwards schemaJson, defaultJson and coercionJson to CMS", async () => {
  const f = setup();
  await f.service.definitions({ ...ctx, items: [
    { op: "retype", namespace: "core.preferences", key: "color", ownerKind: "core", schemaJson: { type: "number" }, defaultJson: 4, coercionJson: { tag: "identity" } },
  ] });
  expect(await f.repo.findActiveDefinition({ namespace: "core.preferences", key: "color", workspaceId: null }))
    .toMatchObject({ schema: { type: "number" }, defaultValue: 4, coercionTag: "identity" });
});

test("a site op item targets the auth workspace while a core op item targets the platform", async () => {
  const f = setup([definition({ settingId: "site-color", namespace: "site.preferences", ownerKind: "site", workspaceId: "workspace-a" })]);
  await f.service.definitions({ ...ctx, items: [{ op: "tombstone", namespace: "site.preferences", key: "color", ownerKind: "site" }] });
  expect((await f.repo.findActiveDefinition({ namespace: "site.preferences", key: "color", workspaceId: "workspace-a" }))?.status).toBe("tombstone");
});

// These mixed-batch pins follow the processor shared by the CMS route and the translated service.
test("raw definition batches keep permission names and apply rename/retype before queued registration", async () => {
  const f = setup();
  const result = await applyDefinitions({ deps: f.deps, ...ctx, items: [
    { namespace: "core.preferences", key: "new", ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "paper", scopes: 2 },
    { op: "rename", namespace: "core.preferences", key: "color", ownerKind: "core", newNamespace: "core.theme", newKey: "tint" },
    { op: "retype", namespace: "core.theme", key: "tint", ownerKind: "core", schemaJson: { type: "number" }, defaultJson: 7, coercionJson: { tag: "legacy" } },
  ] });
  expect(result).toEqual({ applied: [
    { key: "core.preferences.new", op: "register", status: "applied" },
    { key: "core.preferences.color", op: "rename", status: "applied" },
    { key: "core.theme.tint", op: "retype", status: "applied" },
  ] });
  expect(f.authorize.mock.calls.map(([input]) => input.permission))
    .toEqual(["settings.definitions.manage", "settings.definitions.manage", "settings.definitions.manage"]);
  expect((await f.repo.listRevisionsSince({ sinceSeq: 0, workspaceId: "workspace-a", limit: 10 })).map(({ op }) => op))
    .toEqual(["alias", "retype", "register"]);
  expect(await f.repo.findActiveDefinition({ namespace: "core.theme", key: "tint", workspaceId: null }))
    .toMatchObject({ schema: { type: "number" }, defaultValue: 7, coercionTag: "legacy" });
  expect(await f.repo.findActiveDefinition({ namespace: "core.preferences", key: "color", workspaceId: null }))
    .toMatchObject({ status: "alias", aliasOfNamespace: "core.theme", aliasOfKey: "tint" });
  expect(await f.repo.findActiveDefinition({ namespace: "core.preferences", key: "new", workspaceId: null }))
    .toMatchObject({ status: "active", defaultValue: "paper" });
});

test("an unknown raw definition op preserves the earlier rename and does not commit queued registrations", async () => {
  const f = setup();
  expect(await applyDefinitions({ deps: f.deps, ...ctx, items: [
    { namespace: "core.preferences", key: "queued", ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "paper", scopes: 2 },
    { op: "rename", namespace: "core.preferences", key: "color", ownerKind: "core", newNamespace: "core.theme", newKey: "tint" },
    { op: "replace", namespace: "core.preferences", key: "unused", ownerKind: "core" },
  ] })).toEqual({ unknownOp: "replace" });
  expect(await f.repo.findActiveDefinition({ namespace: "core.theme", key: "tint", workspaceId: null }))
    .toMatchObject({ status: "active", defaultValue: "paper" });
  expect(await f.repo.findActiveDefinition({ namespace: "core.preferences", key: "queued", workspaceId: null })).toBeNull();
});
