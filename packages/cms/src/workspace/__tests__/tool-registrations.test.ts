import assert from "node:assert/strict";
import { test } from "vitest";

import { createMemoryCatalog } from "@jini-ai/core/tool-catalog-memory";
import { compileCommandValidator } from "../../__tests__/command-conformance.js";
import { describeCommandInput, ToolInputError, ToolPermissionDeniedError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";

import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { getWorkspaceAgentToolCatalog } from "../agent-tools.js";
import { WorkspaceConflictError, WorkspaceNotFoundError, WorkspaceValidationError, type WorkspaceRecord } from "../create.js";
import * as workspaceBarrel from "../index.js";
import { InMemoryWorkspaceRepo } from "../repo.memory.js";
import { buildWorkspaceRegistrations, workspaceDerivedRisk, type WorkspaceToolDeps } from "../tool-registrations.js";

/**
 * @file Agent-tool surface of the Workspace domain: the catalog (`agent-tools.ts`), the wiring
 * (`tool-registrations.ts`) and the barrel (`index.ts`). The highest-stakes property here is the
 * exclusion of `workspace_create`/`workspace_delete` — an agent must never see or call them.
 */

const WORKSPACE_ID = "ws-boot-wired";
const PRINCIPAL_ID = "principal-under-test";
const SEED: WorkspaceRecord = { id: WORKSPACE_ID, name: "Main Site", slug: "main-site", createdAt: "2026-01-01T00:00:00.000Z", version: 1 };
const OTHER: WorkspaceRecord = { id: "ws-other", name: "Other", slug: "taken", createdAt: "2026-01-02T00:00:00.000Z", version: 1 };

type AuthorizeCall = Parameters<AuthorizeFn>[0];

function executionContext(input: unknown): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal } as ToolExecutionContext;
}

/** Hand-written deps: a real in-memory repo plus an authorize fake that records each request. */
function fakeDeps({ allowed = true, rows = [SEED, OTHER] }: { allowed?: boolean; rows?: WorkspaceRecord[] } = {}): {
  deps: WorkspaceToolDeps;
  repo: InMemoryWorkspaceRepo;
  calls: AuthorizeCall[];
} {
  const calls: AuthorizeCall[] = [];
  const repo = new InMemoryWorkspaceRepo({}, { initialRows: rows });
  const authorize: AuthorizeFn = async (request) => {
    calls.push(request);
    return allowed ? { allowed: true, reason: "matched" } : { allowed: false, reason: "no grant" };
  };
  return { deps: { authorize, workspaceId: WORKSPACE_ID, workspaceRepo: repo }, repo, calls };
}

function registrationFor({ deps, toolId }: { deps: WorkspaceToolDeps; toolId: string }): ToolRegistration {
  const registration = buildWorkspaceRegistrations(deps).find((candidate) => candidate.descriptor.id === toolId);
  assert.ok(registration, `${toolId} must be wired`);
  return registration;
}

test("the catalog declares get/update with schemas and create/delete as schema-less, excluded entries", () => {
  const catalog = getWorkspaceAgentToolCatalog();
  assert.deepEqual(catalog.map((entry) => [entry.name, entry.sideEffects, entry.authorization]), [
    ["workspace_get", "none", { permission: "workspace.manage" }],
    ["workspace_update", "mutates-durable-state", { permission: "workspace.manage" }],
    ["workspace_create", "mutates-durable-state", { permission: "workspace.manage" }],
    ["workspace_delete", "mutates-durable-state", { permission: "workspace.manage" }],
    ["workspace_list", "none", { permission: "workspace.manage" }],
  ]);
  const byName = new Map(catalog.map((entry) => [entry.name, entry]));
  assert.deepEqual(byName.get("workspace_get")?.inputSchema, { type: "object", additionalProperties: false, properties: { workspaceId: { type: "string", minLength: 1, description: "The current workspace id; v1 cannot address another workspace." } } });
  assert.deepEqual(byName.get("workspace_list")?.inputSchema, { type: "object", additionalProperties: false, properties: {} });
  assert.deepEqual(Object.keys(byName.get("workspace_update")?.inputSchema?.["properties"] as object), ["expectedVersion", "name", "slug"]);
  assert.equal(byName.get("workspace_create")?.inputSchema, undefined);
  assert.equal(byName.get("workspace_delete")?.inputSchema, undefined);
  assert.notEqual(getWorkspaceAgentToolCatalog(), catalog, "each call returns a fresh array a caller may not mutate shared state through");
});

test("derived command descriptions preserve a closed empty schema and the fields of parameterized reads", async () => {
  const { deps } = fakeDeps();
  const registrations = buildWorkspaceRegistrations(deps);
  const catalog = createMemoryCatalog(registrations.map(({ descriptor }) => describeCommandInput({ descriptor })));
  const list = catalog.describe({ id: "workspace_list" });
  const get = catalog.describe({ id: "workspace_get" });
  assert.ok(list && get);
  assert.deepEqual(list.inputSchema, { type: "object", additionalProperties: false, properties: {} });
  const noArgs = compileCommandValidator(list);
  assert.deepEqual(noArgs.validate({}), []);
  assert.ok(noArgs.validate({ workspaceId: WORKSPACE_ID }).length > 0);
  const args = { workspaceId: WORKSPACE_ID };
  assert.deepEqual(get.inputSchema, getWorkspaceAgentToolCatalog().find(tool => tool.name === get.id)?.inputSchema);
  assert.deepEqual(compileCommandValidator(get).validate(args), []);
  assert.deepEqual(await registrationFor({ deps, toolId: list.id }).handler(executionContext({})), { workspaces: [SEED] });
  assert.deepEqual(await registrationFor({ deps, toolId: get.id }).handler(executionContext(args)), { workspace: SEED });
});

test("only the reads and the rename are wired; create and delete never become registrations", () => {
  const { deps } = fakeDeps();
  const registrations = buildWorkspaceRegistrations(deps);
  assert.deepEqual(registrations.map((r) => [r.descriptor.id, r.descriptor.readOnly]), [
    ["workspace_get", true],
    ["workspace_update", false],
    ["workspace_list", true],
  ]);
  assert.deepEqual([...workspaceDerivedRisk.entries()], [
    ["workspace_get", "none"],
    ["workspace_update", "mutates-durable-state"],
    ["workspace_list", "none"],
  ]);
});

test("workspace_get returns the boot-wired workspace after a workspace.manage check scoped to the workspace entity", async () => {
  const { deps, calls } = fakeDeps();
  const get = registrationFor({ deps, toolId: "workspace_get" });

  assert.deepEqual(await get.handler(executionContext(undefined)), { workspace: SEED });
  assert.deepEqual(await get.handler(executionContext({})), { workspace: SEED });
  assert.deepEqual(calls[0], { principalId: PRINCIPAL_ID, permission: "workspace.manage", workspaceId: WORKSPACE_ID, entityType: "workspace" });
  assert.equal(calls.length, 2);
});

test("workspace_get refuses any input before consulting authorization", async () => {
  const { deps, calls } = fakeDeps();
  const get = registrationFor({ deps, toolId: "workspace_get" });
  await assert.rejects(() => get.handler(executionContext({ id: "ws-other" })), ToolInputError);
  assert.equal(calls.length, 0);
});

test("workspace_get surfaces a denial as ToolPermissionDeniedError without reading the row", async () => {
  const { deps, repo } = fakeDeps({ allowed: false });
  let reads = 0;
  const findById = repo.findById.bind(repo);
  repo.findById = async (required) => { reads += 1; return findById(required); };
  const get = registrationFor({ deps, toolId: "workspace_get" });
  await assert.rejects(() => get.handler(executionContext({})), (error: unknown) => {
    assert.ok(error instanceof ToolPermissionDeniedError);
    assert.match(error.message, /not authorized for 'workspace\.manage' \(no grant\)/);
    return true;
  });
  assert.equal(reads, 0);
});

test("workspace_get fails loudly when the boot-wired workspace row is missing", async () => {
  const { deps } = fakeDeps({ rows: [OTHER] });
  const get = registrationFor({ deps, toolId: "workspace_get" });
  await assert.rejects(() => get.handler(executionContext({})), (error: unknown) => {
    assert.ok(error instanceof WorkspaceNotFoundError, "the missing boot-wired row is the domain's own safe refusal");
    assert.equal(error.message, `workspace '${WORKSPACE_ID}' was not found`);
    return true;
  });
});

test("workspace_get rethrows any other repository failure unchanged, Error or not", async () => {
  for (const thrown of [new Error("disk unavailable"), { reason: "not an Error" }]) {
    const { deps, repo } = fakeDeps();
    repo.findById = async () => { throw thrown; };
    await assert.rejects(() => registrationFor({ deps, toolId: "workspace_get" }).handler(executionContext({})), (error: unknown) => error === thrown);
  }
});

test("workspace_get accepts the boot-wired id and refuses any other id after the same permission check and read", async () => {
  const { deps, calls } = fakeDeps();
  const get = registrationFor({ deps, toolId: "workspace_get" });
  assert.deepEqual(await get.handler(executionContext({ workspaceId: WORKSPACE_ID })), { workspace: SEED });
  await assert.rejects(() => get.handler(executionContext({ workspaceId: OTHER.id })), (error: unknown) => {
    assert.ok(error instanceof ToolInputError);
    assert.equal(error.message, `workspace '${OTHER.id}' is not addressable — only '${WORKSPACE_ID}' is available in this server`);
    return true;
  });
  await assert.rejects(() => get.handler(executionContext({ workspaceId: 7 })), ToolInputError);
  assert.equal(calls.length, 2, "a non-string id is refused before authorization");
});

test("workspace_list lists only the boot-addressable workspace through the same permission-gated read", async () => {
  const { deps, repo, calls } = fakeDeps();
  repo.list = async () => { throw new Error("must not disclose inaccessible workspace rows"); };
  const list = registrationFor({ deps, toolId: "workspace_list" });
  assert.deepEqual(await list.handler(executionContext({})), { workspaces: [SEED] });
  assert.deepEqual(await list.handler(executionContext(undefined)), { workspaces: [SEED] });
  assert.equal(calls.length, 2);
  await assert.rejects(() => list.handler(executionContext({ id: OTHER.id })), ToolInputError);
  const denied = fakeDeps({ allowed: false });
  await assert.rejects(() => registrationFor({ deps: denied.deps, toolId: "workspace_list" }).handler(executionContext({})), ToolPermissionDeniedError);
});

test("workspace_update renames only the boot-wired workspace and persists the normalized values", async () => {
  const { deps, repo, calls } = fakeDeps();
  const update = registrationFor({ deps, toolId: "workspace_update" });

  const result = await update.handler(executionContext({ name: "  Renamed  ", slug: "Renamed-Site", expectedVersion: 1 }));
  const expected = { ...SEED, name: "Renamed", slug: "renamed-site", version: 2 };
  assert.deepEqual(result, { workspace: expected });
  assert.deepEqual(await repo.findById({ id: WORKSPACE_ID }), expected);
  assert.deepEqual(await repo.findById({ id: OTHER.id }), OTHER, "the other row is untouched");
  assert.deepEqual(calls, [{ principalId: PRINCIPAL_ID, permission: "workspace.manage", workspaceId: WORKSPACE_ID, entityType: "workspace" }]);
});

test("workspace_update accepts a slug-only change and keeps the existing name", async () => {
  const { deps } = fakeDeps();
  const update = registrationFor({ deps, toolId: "workspace_update" });
  assert.deepEqual(await update.handler(executionContext({ slug: "fresh", expectedVersion: 1 })), { workspace: { ...SEED, slug: "fresh", version: 2 } });
});

test("workspace_update propagates typed domain errors for empty, invalid and conflicting updates", async () => {
  const { deps, repo } = fakeDeps();
  const update = registrationFor({ deps, toolId: "workspace_update" });
  await assert.rejects(() => update.handler(executionContext({ expectedVersion: 1 })), WorkspaceValidationError);
  await assert.rejects(() => update.handler(executionContext({ slug: "bad slug", expectedVersion: 1 })), WorkspaceValidationError);
  await assert.rejects(() => update.handler(executionContext({ slug: OTHER.slug, expectedVersion: 1 })), WorkspaceConflictError);
  assert.deepEqual(await repo.findById({ id: WORKSPACE_ID }), SEED);
});

test("workspace_update rejects non-object input and non-string fields before authorizing", async () => {
  const { deps, calls } = fakeDeps();
  const update = registrationFor({ deps, toolId: "workspace_update" });
  await assert.rejects(() => update.handler(executionContext("rename")), ToolInputError);
  assert.equal(calls.length, 0);
  await assert.rejects(() => update.handler(executionContext({ name: 42, expectedVersion: 1 })), { message: "'name' must be a string" });
});

test("workspace_update denied by authorization leaves the row unchanged", async () => {
  const { deps, repo } = fakeDeps({ allowed: false });
  const update = registrationFor({ deps, toolId: "workspace_update" });
  await assert.rejects(() => update.handler(executionContext({ name: "Hijacked" })), ToolPermissionDeniedError);
  assert.deepEqual(await repo.findById({ id: WORKSPACE_ID }), SEED);
});

test("the barrel publishes the domain's functions, errors and adapters as the same bindings", async () => {
  const create = await import("../create.js");
  const update = await import("../update.js");
  const remove = await import("../delete.js");
  assert.equal(workspaceBarrel.createWorkspace, create.createWorkspace);
  assert.equal("validateWorkspaceNameAndSlug" in workspaceBarrel, false);
  assert.equal(workspaceBarrel.WorkspaceConflictError, create.WorkspaceConflictError);
  assert.equal(workspaceBarrel.WorkspaceLastRemainingError, create.WorkspaceLastRemainingError);
  assert.equal(workspaceBarrel.WorkspaceNotFoundError, create.WorkspaceNotFoundError);
  assert.equal(workspaceBarrel.WorkspaceValidationError, create.WorkspaceValidationError);
  assert.equal(workspaceBarrel.updateWorkspace, update.updateWorkspace);
  assert.equal(workspaceBarrel.deleteWorkspace, remove.deleteWorkspace);
  assert.equal(workspaceBarrel.InMemoryWorkspaceRepo, InMemoryWorkspaceRepo);
  assert.equal(workspaceBarrel.getWorkspaceAgentToolCatalog, getWorkspaceAgentToolCatalog);
  assert.equal(workspaceBarrel.buildWorkspaceRegistrations, buildWorkspaceRegistrations);
  assert.equal(workspaceBarrel.workspaceDerivedRisk, workspaceDerivedRisk);
  assert.equal("SqliteWorkspaceRepo" in workspaceBarrel, false, "no host-schema adapter on the public contract");
});
