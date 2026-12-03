import { describe, expect, it, vi } from "vitest";
import {
  AliasDepthExceededError, DefinitionInvalidError, DefinitionNotFoundError, DefinitionTombstonedError, ForbiddenError, PrincipalNotFoundError,
  RenameRetypeConflictError, ScopeNotAllowedError, SecretNotSupportedError, ValueValidationFailedError,
  type SettingsWriteServiceDeps,
} from "@jini-ai/core/settings";

import { settingsSetRoute } from "../set.js";
import { settingsClearRoute } from "../clear.js";
import { settingsResetRoute } from "../reset.js";
import { settingsRegisterDefinitionsRoute } from "../register-definitions.js";
import { FENCE, PRINCIPAL, baseDeps, invoke, recordingAuthorize, refusalOf } from "./helpers.js";

const BASE = "/api/admin/v1/workspaces/:workspaceId/settings";

function writeDeps({ fail }: { fail?: unknown } = {}) {
  const calls: Array<{ method: string; input: unknown }> = [];
  const record = (method: string, result: unknown) => async (input: unknown) => {
    calls.push({ method, input });
    if (fail) throw fail;
    return result as never;
  };
  return { calls, deps: { ...baseDeps(), settingsService: () => ({
    set: record("set", { value: "v", revisionSeq: 7 }), clear: record("clear", { revisionSeq: 8 }), reset: record("reset", { clearedCount: 2, revisionSeqs: [9, 10] }),
  }) } };
}

describe("settings write specs", () => {
  it("pin method, path and no body cap", () => {
    expect([settingsSetRoute, settingsClearRoute, settingsResetRoute, settingsRegisterDefinitionsRoute].map((r) => [r.method, r.path, r.successStatus, r.maxBodyBytes]))
      .toEqual([["put", `${BASE}/value`, undefined, undefined], ["delete", `${BASE}/value`, undefined, undefined], ["post", `${BASE}/reset`, undefined, undefined], ["post", `${BASE}/definitions`, undefined, undefined]]);
  });

  it("PUT value: 400 before authorization; falsy present values pass; authorizes the derived permission", async () => {
    const { deps, calls } = writeDeps();
    const auth = recordingAuthorize();
    expect(await refusalOf(() => invoke(settingsSetRoute, { deps, body: { namespace: "n", key: "k", scope: "workspace" }, authorize: auth.authorize })))
      .toEqual({ status: 400, body: { error: "namespace, key, scope (global|workspace|user), and valueJson are required", code: "VALIDATION_ERROR" } });
    expect(await refusalOf(() => invoke(settingsSetRoute, { deps, body: null, authorize: auth.authorize }))).toMatchObject({ status: 400 });
    expect(auth.calls).toEqual([]);
    expect(await invoke(settingsSetRoute, { deps, body: { namespace: "n", key: "k", scope: "workspace", valueJson: false }, authorize: auth.authorize }))
      .toEqual({ key: "n.k", scope: "workspace", value: "v", revisionSeq: 7 });
    expect(auth.calls).toEqual([{ permission: "settings.workspace.write", entityType: "setting-value" }]);
    expect(calls).toEqual([{ method: "set", input: { namespace: "n", key: "k", scope: "workspace", value: false, workspaceId: "ws-1", principalId: undefined, callerPrincipalId: PRINCIPAL.id, authWorkspaceId: "ws-1" } }]);
  });

  it("PUT value: a foreign body workspace is 400 before authorization; denial stops the write", async () => {
    const { deps, calls } = writeDeps();
    const denied = recordingAuthorize(["settings.workspace.write"]);
    expect(await refusalOf(() => invoke(settingsSetRoute, { deps, body: { namespace: "n", key: "k", scope: "workspace", valueJson: 1, workspaceId: "other" }, authorize: denied.authorize }))).toMatchObject({ status: 400, body: { code: "VALIDATION_ERROR" } });
    await expect(invoke(settingsSetRoute, { deps, body: { namespace: "n", key: "k", scope: "workspace", valueJson: 1 }, authorize: denied.authorize })).rejects.toThrow("denied");
    expect(calls).toEqual([]);
  });

  const EXPECTED_SETTINGS_COPY: Readonly<Record<string, string>> = {
  PRINCIPAL_NOT_FOUND: "Choose a current workspace member for this setting. (error ERR-0000-0000-0000-0000)",
  DEFINITION_NOT_FOUND: "This setting could not be found. Refresh the settings page. (error ERR-0000-0000-0000-0000)",
  DEFINITION_TOMBSTONED: "This setting has been retired. (error ERR-0000-0000-0000-0000)",
  SCOPE_NOT_ALLOWED: "Choose a scope this setting supports. (error ERR-0000-0000-0000-0000)",
  FORBIDDEN: "You do not have permission to change this setting. (error ERR-0000-0000-0000-0000)",
  SECRET_NOT_SUPPORTED: "Store credentials in the site key store instead of settings. (error ERR-0000-0000-0000-0000)",
  DEFINITION_INVALID: "Check the namespace, key and schema of the setting definition. (error ERR-0000-0000-0000-0000)",
  RENAME_RETYPE_CONFLICT: "Check for conflicting setting names or types. (error ERR-0000-0000-0000-0000)",
  ALIAS_DEPTH_EXCEEDED: "Shorten the chain of setting aliases. (error ERR-0000-0000-0000-0000)",
  VALUE_VALIDATION_FAILED: "Check that the value matches the setting type and allowed values. (error ERR-0000-0000-0000-0000)",
};

it("PUT value / DELETE value / POST reset / POST definitions: every mapped domain error keeps status and code with fixed incident copy; unmapped rethrown", async () => {
    const table: Array<[typeof settingsSetRoute | typeof settingsClearRoute | typeof settingsResetRoute, unknown, Array<[new (m: string, ...rest: string[]) => Error, number, string]>]> = [
      [settingsSetRoute, { namespace: "n", key: "k", scope: "global", valueJson: 1 }, [[PrincipalNotFoundError, 404, "PRINCIPAL_NOT_FOUND"], [DefinitionNotFoundError, 404, "DEFINITION_NOT_FOUND"], [DefinitionTombstonedError, 409, "DEFINITION_TOMBSTONED"], [ScopeNotAllowedError, 400, "SCOPE_NOT_ALLOWED"], [ValueValidationFailedError, 400, "VALUE_VALIDATION_FAILED"], [ForbiddenError, 403, "FORBIDDEN"]]],
      [settingsClearRoute, { namespace: "n", key: "k", scope: "global" }, [[PrincipalNotFoundError, 404, "PRINCIPAL_NOT_FOUND"], [DefinitionNotFoundError, 404, "DEFINITION_NOT_FOUND"], [DefinitionTombstonedError, 409, "DEFINITION_TOMBSTONED"], [ScopeNotAllowedError, 400, "SCOPE_NOT_ALLOWED"], [ForbiddenError, 403, "FORBIDDEN"]]],
      [settingsResetRoute, { namespace: "n", scope: "global" }, [[ForbiddenError, 403, "FORBIDDEN"]]],
    ];
    for (const [route, body, rungs] of table) {
      for (const [ErrorClass, status, code] of rungs) {
        const { deps } = writeDeps({ fail: new (ErrorClass as new (m: string) => Error)("domain says no") });
        expect(await refusalOf(() => invoke(route as typeof settingsSetRoute, { deps, body }))).toEqual({ status, body: { error: EXPECTED_SETTINGS_COPY[code], code } });
      }
      const { deps } = writeDeps({ fail: new Error("private backend") });
      await expect(invoke(route as typeof settingsSetRoute, { deps, body })).rejects.toThrow("private backend");
    }
    const { deps } = writeDeps({ fail: new ValueValidationFailedError("x") });
    await expect(invoke(settingsClearRoute, { deps, body: { namespace: "n", key: "k", scope: "global" } })).rejects.toThrow("x");
  });

  it("DELETE value and POST reset: validation copy, authorization and payloads", async () => {
    const { deps, calls } = writeDeps();
    expect(await refusalOf(() => invoke(settingsClearRoute, { deps, body: { namespace: "n", scope: "user" } })))
      .toEqual({ status: 400, body: { error: "namespace, key, and scope (global|workspace|user) are required", code: "VALIDATION_ERROR" } });
    expect(await refusalOf(() => invoke(settingsResetRoute, { deps, body: { namespace: "n", scope: "nope" } })))
      .toEqual({ status: 400, body: { error: "namespace and scope (global|workspace|user) are required", code: "VALIDATION_ERROR" } });
    const auth = recordingAuthorize();
    expect(await invoke(settingsClearRoute, { deps, body: { namespace: "n", key: "k", scope: "workspace" }, authorize: auth.authorize })).toEqual({ key: "n.k", scope: "workspace", value: null, revisionSeq: 8 });
    expect(await invoke(settingsResetRoute, { deps, body: { namespace: "n", scope: "workspace" }, authorize: auth.authorize })).toEqual({ namespace: "n", clearedCount: 2, revisionSeqs: [9, 10] });
    expect(auth.calls).toEqual([{ permission: "settings.workspace.write", entityType: "setting-value" }, { permission: "settings.reset.workspace", entityType: "setting-namespace" }]);
    expect(calls.map((c) => c.method)).toEqual(["clear", "reset"]);
  });

  it("every write runs the injected fence before validation and authorization", async () => {
    const { deps, calls } = writeDeps();
    for (const route of [settingsSetRoute, settingsClearRoute, settingsResetRoute]) {
      const auth = recordingAuthorize();
      expect(await refusalOf(() => invoke(route as typeof settingsSetRoute, { deps, body: { namespace: "test.owner-only" }, authorize: auth.authorize })))
        .toEqual({ status: 403, body: { error: FENCE.protected.error, code: "FORBIDDEN" } });
      expect(auth.calls).toEqual([]);
    }
    expect(calls).toEqual([]);
  });

  it("POST definitions: authorizes first, then 400s a non-array batch, an unknown op, and maps its own ladder", async () => {
    const writeServiceDeps = () => { throw new SecretNotSupportedError({ message: "no secrets" }); };
    const deps = { ...baseDeps(), writeServiceDeps: writeServiceDeps as never };
    const auth = recordingAuthorize();
    expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps, body: {}, authorize: auth.authorize })))
      .toEqual({ status: 400, body: { error: "'definitions' must be an array", code: "VALIDATION_ERROR" } });
    expect(auth.calls).toEqual([{ permission: "settings.definitions.manage", entityType: "setting-definition" }]);
    expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [] } })))
      .toEqual({ status: 400, body: { error: "Store credentials in the site key store instead of settings. (error ERR-0000-0000-0000-0000)", code: "SECRET_NOT_SUPPORTED" } });
    for (const [ErrorClass, status, code] of [[DefinitionInvalidError, 400, "DEFINITION_INVALID"], [RenameRetypeConflictError, 409, "RENAME_RETYPE_CONFLICT"], [AliasDepthExceededError, 409, "ALIAS_DEPTH_EXCEEDED"], [DefinitionTombstonedError, 409, "DEFINITION_TOMBSTONED"], [ForbiddenError, 403, "FORBIDDEN"]] as const) {
      const failing = { ...baseDeps(), writeServiceDeps: (() => { throw new ErrorClass("m"); }) as never };
      expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps: failing, body: { definitions: [] } }))).toEqual({ status, body: { error: EXPECTED_SETTINGS_COPY[code], code } });
    }
    const ok = { ...baseDeps(), writeServiceDeps: (() => ({})) as never };
    expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps: ok, body: { definitions: [{ namespace: "n", key: "k", op: "bogus" }] } })))
      .toEqual({ status: 400, body: { error: "unknown op 'bogus'", code: "VALIDATION_ERROR" } });
    expect(await invoke(settingsRegisterDefinitionsRoute, { deps: ok, body: { definitions: [] } })).toEqual({ applied: [] });
  });

  it("POST definitions: the code-owned fence answers before authorization", async () => {
    const deps = { ...baseDeps(), writeServiceDeps: (() => ({})) as never };
    const auth = recordingAuthorize();
    expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [{ namespace: "test.code-owned", key: "k" }] }, authorize: auth.authorize })))
      .toEqual({ status: 400, body: { error: FENCE.codeOwned.error, code: "TEST_CODE_OWNED" } });
    expect(auth.calls).toEqual([]);
  });
});

it.each([
  { body: null, error: "namespace, key, and scope (global|workspace|user) are required" },
  { body: { namespace: "n", key: "k", scope: "wrong" }, error: "namespace, key, and scope (global|workspace|user) are required" },
  { body: { namespace: "n", key: "k", scope: "workspace", workspaceId: "other" }, error: "workspaceId 'other' does not match this route's workspace; a settings write cannot target another workspace" },
])("CLEAR refuses invalid write input before authorization or write ($error)", async ({ body, error }) => {
  const { deps, calls } = writeDeps();
  const auth = recordingAuthorize();
  expect(await refusalOf(() => invoke(settingsClearRoute, { deps, body, authorize: auth.authorize }))).toStrictEqual({
    status: 400, body: { error, code: "VALIDATION_ERROR" },
  });
  expect(auth.calls).toEqual([]);
  expect(calls).toEqual([]);
});

function ledgerDeps() {
  const base = baseDeps();
  let sequence = 0;
  const write: SettingsWriteServiceDeps = {
    repo: base.settingsRepo,
    clock: { nowMs: () => Date.UTC(2026, 10, 26) },
    ids: { newId: () => `definition-${++sequence}` },
    authorize: async () => ({ allowed: true, reason: "fixture grant" }),
    principals: { findActiveById: async () => null },
  };
  return { ...base, writeServiceDeps: () => write };
}

const siteDefinition = {
  namespace: "site.display", key: "accent", ownerKind: "site",
  schemaJson: { type: "string" }, defaultJson: "umber", scopes: "2",
};

it("POST definitions: defaults the op to register and persists site and platform definitions in their own partitions", async () => {
  const deps = ledgerDeps();
  const platform = { ...siteDefinition, namespace: "core.display", ownerKind: "core", defaultJson: "indigo", secret: false };
  expect(await invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [siteDefinition, platform] } })).toEqual({
    applied: [
      { key: "site.display.accent", op: "register", status: "applied" },
      { key: "core.display.accent", op: "register", status: "applied" },
    ],
  });
  const repo = deps.settingsRepo;
  expect(await repo.findActiveDefinition({ namespace: "site.display", key: "accent", workspaceId: "ws-1" }))
    .toMatchObject({ ownerKind: "site", schema: { type: "string" }, defaultValue: "umber", scopes: 2, secret: false });
  expect(await repo.findActiveDefinition({ namespace: "core.display", key: "accent", workspaceId: null }))
    .toMatchObject({ ownerKind: "core", defaultValue: "indigo", scopes: 2 });
  expect(await repo.findActiveDefinition({ namespace: "site.display", key: "accent", workspaceId: null })).toBeNull();
});

it("POST definitions: renames then retypes the new key before applying a queued registration", async () => {
  const deps = ledgerDeps();
  const post = (definitions: unknown[]) => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions } });
  await post([siteDefinition]);
  const previousRevision = await deps.settingsRepo.maxRevisionSeq();
  expect(await post([
    { ...siteDefinition, key: "heading-color" },
    { namespace: "site.display", key: "accent", ownerKind: "site", op: "rename", newNamespace: "site.brand", newKey: "tone" },
    { namespace: "site.brand", key: "tone", ownerKind: "site", op: "retype", schemaJson: { type: "number" }, defaultJson: 7, coercionJson: { tag: "from-legacy-color" } },
  ])).toEqual({ applied: [
    { key: "site.display.heading-color", op: "register", status: "applied" },
    { key: "site.display.accent", op: "rename", status: "applied" },
    { key: "site.brand.tone", op: "retype", status: "applied" },
  ] });
  const repo = deps.settingsRepo;
  expect((await repo.listRevisionsSince({ sinceSeq: previousRevision, workspaceId: "ws-1", limit: 10 })).map(({ op }) => op))
    .toEqual(["alias", "retype", "register"]);
  expect(await repo.findActiveDefinition({ namespace: "site.brand", key: "tone", workspaceId: "ws-1" }))
    .toMatchObject({ schema: { type: "number" }, defaultValue: 7, coercionTag: "from-legacy-color" });
  expect(await repo.findActiveDefinition({ namespace: "site.display", key: "accent", workspaceId: "ws-1" }))
    .toMatchObject({ status: "alias", aliasOfNamespace: "site.brand", aliasOfKey: "tone" });
  expect(await repo.findActiveDefinition({ namespace: "site.display", key: "heading-color", workspaceId: "ws-1" }))
    .toMatchObject({ status: "active", defaultValue: "umber" });
});

it("POST definitions: an unknown op stops queued registers but preserves the earlier rename", async () => {
  const deps = ledgerDeps();
  const post = (definitions: unknown[]) => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions } });
  await post([siteDefinition]);
  expect(await refusalOf(() => post([
    { ...siteDefinition, key: "not-yet-committed" },
    { namespace: "site.display", key: "accent", ownerKind: "site", op: "rename", newNamespace: "site.brand", newKey: "hue" },
    { namespace: "site.display", key: "unused", ownerKind: "site", op: "replace" },
  ]))).toEqual({ status: 400, body: { error: "unknown op 'replace'", code: "VALIDATION_ERROR" } });
  expect(await deps.settingsRepo.findActiveDefinition({ namespace: "site.brand", key: "hue", workspaceId: "ws-1" }))
    .toMatchObject({ status: "active", defaultValue: "umber" });
  expect(await deps.settingsRepo.findActiveDefinition({ namespace: "site.display", key: "not-yet-committed", workspaceId: "ws-1" })).toBeNull();
});

it("PUT value sends a named user target through the other-user permission and write port", async () => {
  const { deps, calls } = writeDeps();
  const auth = recordingAuthorize();
  expect(await invoke(settingsSetRoute, {
    deps, authorize: auth.authorize, body: { namespace: "n", key: "k", scope: "user", principalId: "editor-2", valueJson: 12 },
  })).toEqual({ key: "n.k", scope: "user", value: "v", revisionSeq: 7 });
  expect(auth.calls).toEqual([{ permission: "settings.user.write", entityType: "setting-value" }]);
  expect(calls).toEqual([{ method: "set", input: {
    namespace: "n", key: "k", scope: "user", value: 12, workspaceId: "ws-1", principalId: "editor-2",
    callerPrincipalId: PRINCIPAL.id, authWorkspaceId: "ws-1",
  } }]);
});

it("DELETE value sends a named user target through the other-user permission and clear port", async () => {
  const { deps, calls } = writeDeps();
  const auth = recordingAuthorize();
  expect(await invoke(settingsClearRoute, { deps, authorize: auth.authorize, body: { namespace: "n", key: "k", scope: "user", principalId: "editor-2" } }))
    .toEqual({ key: "n.k", scope: "user", value: null, revisionSeq: 8 });
  expect(auth.calls).toEqual([{ permission: "settings.user.write", entityType: "setting-value" }]);
  expect(calls).toEqual([{ method: "clear", input: {
    namespace: "n", key: "k", scope: "user", workspaceId: "ws-1", principalId: "editor-2", callerPrincipalId: PRINCIPAL.id, authWorkspaceId: "ws-1",
  } }]);
});

it("POST reset rejects a foreign workspace before authorization or reset", async () => {
  const { deps, calls } = writeDeps();
  const auth = recordingAuthorize();
  expect(await refusalOf(() => invoke(settingsResetRoute, {
    deps, authorize: auth.authorize, body: { namespace: "site.display", scope: "workspace", workspaceId: "other" },
  }))).toEqual({ status: 400, body: {
    error: "workspaceId 'other' does not match this route's workspace; a settings write cannot target another workspace",
    code: "VALIDATION_ERROR",
  } });
  expect(auth.calls).toEqual([]);
  expect(calls).toEqual([]);
});

it.each([null, { scope: "workspace" }])("POST reset refuses a missing namespace in %j", async (body) => {
  const { deps, calls } = writeDeps();
  const auth = recordingAuthorize();
  expect(await refusalOf(() => invoke(settingsResetRoute, { deps, authorize: auth.authorize, body })))
    .toEqual({ status: 400, body: { error: "namespace and scope (global|workspace|user) are required", code: "VALIDATION_ERROR" } });
  expect(auth.calls).toEqual([]);
  expect(calls).toEqual([]);
});

// The removed standalone adapter used to own these batch-boundary assertions.
it("POST definitions batches registrations into one ledger authorization", async () => {
  const deps = ledgerDeps();
  const write = deps.writeServiceDeps();
  const authorize = vi.spyOn(write, "authorize");
  await invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [siteDefinition, { ...siteDefinition, key: "background" }] } });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledWith({ principalId: PRINCIPAL.id, permission: "settings.definitions.manage", workspaceId: "ws-1", entityType: "setting-definition" });
  expect((await deps.settingsRepo.listActiveDefinitions({ workspaceId: "ws-1" })).map((row) => row.key)).toEqual(["accent", "background"]);
});

it.each(["constructor", "__proto__", "toString"])("POST definitions refuses prototype operation %s before any ledger write", async (op) => {
  const deps = ledgerDeps();
  const authorize = vi.spyOn(deps.writeServiceDeps(), "authorize");
  expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [{ op }] } })))
    .toEqual({ status: 400, body: { error: `unknown op '${op}'`, code: "VALIDATION_ERROR" } });
  expect(authorize).not.toHaveBeenCalled();
  expect(await deps.settingsRepo.maxRevisionSeq()).toBe(0);
});

it("POST definitions forwards missing namespace and key to ledger validation", async () => {
  const deps = ledgerDeps();
  expect(await refusalOf(() => invoke(settingsRegisterDefinitionsRoute, { deps, body: { definitions: [{ ownerKind: "core", schemaJson: { type: "string" }, defaultJson: "x", scopes: 2 }] } })))
    .toMatchObject({ status: 400, body: { code: "DEFINITION_INVALID", error: expect.stringMatching(/namespace/i) } });
  expect(await deps.settingsRepo.maxRevisionSeq()).toBe(0);
});
