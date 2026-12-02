import { expect, test, vi } from "vitest";
import type { ToolExecutionContext, ToolExecutionOptions, ToolRegistration } from "@jini-ai/core";
import { bindTrashItemTool, type TrashItemHostDeps, type TrashItemHostDelegate } from "../index.js";
import type { TrashEntry } from "../registry-types.js";
import { bindTrashVisibility } from "../visibility.js";

type HostDeps = TrashItemHostDeps & { inputField: string };

function fixture() {
  const resolve = vi.fn(async ({ deps, entityId }: { deps: HostDeps; entityId: string }): Promise<Record<string, unknown> | null> => ({ [deps.inputField]: entityId }));
  const authorize = vi.fn(async () => ({ allowed: true, reason: "grant" }));
  const delegates: ReadonlyMap<string, TrashItemHostDelegate<HostDeps>> = new Map([
    ["document", { entityType: "document", toolId: "documents_remove", permission: "documents.write", toDelegateInput: resolve }],
    ["response", { entityType: "response", toolId: "responses_remove", permission: "responses.delete", toDelegateInput: resolve }],
  ]);
  const readLiveSnapshot = vi.fn(async (_input: unknown, _deps: unknown) => ({ title: "Host document", version: 9 }));
  const moveToTrash = vi.fn(async (_input: unknown, _deps: unknown) => ({ ok: true as const, version: 10 }));
  const binding = bindTrashItemTool<HostDeps>({
    userKind: "account", delegates, actorPluginId: "host-agent", metadata: {},
    presentation: { description: "Trash", entityTypeDescription: "Kind", entityIdDescription: "Id", floorPermission: "host.read", aliases: new Map([["article", "document"]]) },
    readLiveSnapshot, moveToTrash,
  });
  // No post/comment repositories or row shapes: only the host's resolver knows its input policy.
  const routeDeps: HostDeps = { authorize, workspaceId: "site", inputField: "documentKey",
    registry: new Map(), isTrashableEntityType: () => true, db: {} as never, trash: {} as never, clock: { nowIso: () => "now" } };
  const run = vi.fn(async (_ctx: ToolExecutionContext, _options?: ToolExecutionOptions) => ({ trashed: true }));
  const registrations: ToolRegistration[] = [{ descriptor: { id: "documents_remove" }, policy: { authorize: () => "allow" }, handler: run },
    { descriptor: { id: "responses_remove" }, policy: { authorize: () => "allow" }, handler: run }];
  return { binding, routeDeps, registrations, run, resolve, authorize, readLiveSnapshot, moveToTrash };
}

function context(entityType: string): ToolExecutionContext {
  return { executionId: "exec", run: { id: "run" }, principal: { id: "human" },
    signal: new AbortController().signal, input: { entityType, entityId: "item" } };
}

test("unknown kinds are refused without invoking a host resolver", async () => {
  const f = fixture();
  const [registration] = f.binding.deriveTrashItemRegistrations(f);
  await expect(registration!.handler(context("unknown"))).rejects.toThrow("Expected one of:");
  expect(f.resolve).not.toHaveBeenCalled();
});

test("aliases select the injected delegate and forward its arbitrary input, context and options", async () => {
  const f = fixture();
  const [registration] = f.binding.deriveTrashItemRegistrations(f);
  const ctx = context("article");
  const options = { emitSurface: vi.fn() };
  expect(await registration!.handler(ctx, options)).toEqual({ entityType: "document", entityId: "item", via: "documents_remove", outcome: { trashed: true } });
  expect(f.resolve).toHaveBeenCalledExactlyOnceWith({ deps: f.routeDeps, entityId: "item" });
  expect(f.resolve.mock.calls[0]![0].deps).toBe(f.routeDeps);
  expect(f.run).toHaveBeenCalledExactlyOnceWith({ ...ctx, input: { documentKey: "item" } }, options);
  expect(f.run.mock.calls[0]![1]).toBe(options);
  expect(f.authorize.mock.invocationCallOrder[0]).toBeLessThan(f.resolve.mock.invocationCallOrder[0]!);
});

test("denied delegates never invoke host input resolvers or delete handlers", async () => {
  const f = fixture();
  f.authorize.mockResolvedValue({ allowed: false, reason: "denied" });
  const [registration] = f.binding.deriveTrashItemRegistrations(f);
  await expect(registration!.handler(context("document"))).rejects.toThrow("not authorized for 'documents.write'");
  await expect(registration!.handler(context("response"))).rejects.toThrow("not authorized for 'responses.delete'");
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

test("the user path invokes its injected guard without generic authorization or reads", async () => {
  const f = fixture();
  const trashUser = vi.fn(async () => { throw new Error("account guard"); });
  const [registration] = f.binding.deriveTrashItemRegistrations(f, { trashUser });
  await expect(registration!.handler(context("account"))).rejects.toThrow("account guard");
  expect(trashUser).toHaveBeenCalledWith({ principalId: "item", callerPrincipalId: "human" });
  expect(f.authorize).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});

test("visibility bindings require the injected grants and refuse an unknown kind", async () => {
  const visibility = bindTrashVisibility({ permissions: new Map([["user", "*"]]) });
  const authorize = vi.fn(async () => ({ allowed: true, reason: "grant" }));
  const deps = { workspaceId: "site", registry: new Map(), authorize };
  expect(visibility.trashPermissionFor({ entityType: "user", registry: deps.registry })).toBe("*");
  expect(await visibility.mayActOnEntityType({ deps, principalId: "human", entityType: "unknown" })).toMatchObject({ permission: null, allowed: false });
  expect(authorize).not.toHaveBeenCalled();
});

test("a missing host-resolved input refuses the operation without invoking its delegate", async () => {
  const f = fixture();
  f.resolve.mockResolvedValueOnce({ arbitraryHostKey: "item", revision: 42 }).mockResolvedValueOnce(null);
  const [registration] = f.binding.deriveTrashItemRegistrations(f);
  const ctx = context("article");
  expect(await registration!.handler(ctx)).toEqual({ entityType: "document", entityId: "item", via: "documents_remove", outcome: { trashed: true } });
  await expect(registration!.handler(ctx)).rejects.toThrow("trash_item: document 'item' was not found. Nothing was changed.");
  expect(f.run).toHaveBeenCalledExactlyOnceWith({ ...ctx, input: { arbitraryHostKey: "item", revision: 42 } }, {});
  expect(f.resolve.mock.calls).toEqual([[{ deps: f.routeDeps, entityId: "item" }], [{ deps: f.routeDeps, entityId: "item" }]]);
});

test("a missing registry in a partial host composition leaves delegate derivation available", async () => {
  const f = fixture();
  const routeDeps = { ...f.routeDeps, registry: undefined } as unknown as HostDeps;
  const [registration] = f.binding.deriveTrashItemRegistrations({ registrations: f.registrations, routeDeps });
  expect(await registration!.handler(context("document"))).toMatchObject({ via: "documents_remove" });
  expect(f.resolve).toHaveBeenCalledWith({ deps: routeDeps, entityId: "item" });
});

test("an absent delegate tool keeps the registry fallback through the injected snapshot and mover", async () => {
  const f = fixture();
  const entry: TrashEntry = {
    entityType: "document", label: "Document", permission: "registry.delete", table: "documents", idColumn: "id",
    workspaceColumn: "workspace_id", marker: { kind: "timestamp", column: "deleted_at" },
    versionColumn: "version", display: { title: "documents.title" },
  };
  f.routeDeps.registry = new Map([["document", entry]]);
  const [registration] = f.binding.deriveTrashItemRegistrations({ registrations: [], routeDeps: f.routeDeps });
  expect(await registration!.handler(context("document"))).toEqual({ entityType: "document", entityId: "item", via: "moveToTrash",
    outcome: { trashed: true, cancelled: false, version: 10 } });
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.authorize).toHaveBeenCalledExactlyOnceWith({ principalId: "human", permission: "registry.delete", workspaceId: "site", entityType: "document", entityId: "item" });
  expect(f.readLiveSnapshot).toHaveBeenCalledExactlyOnceWith({ entry, workspaceId: "site", entityId: "item" }, { kernel: f.routeDeps.db, registry: f.routeDeps.registry });
  const [input, deps] = f.moveToTrash.mock.calls[0]!;
  expect(input).toEqual({ workspaceId: "site", entityType: "document", entityId: "item", actor: { principalId: "human", pluginId: "host-agent" }, expectedVersion: 9 });
  expect(deps).toMatchObject({ registry: f.routeDeps.registry, trash: f.routeDeps.trash, authorize: f.authorize, clock: f.routeDeps.clock });
  expect(f.moveToTrash).toHaveBeenCalledTimes(1);
});
