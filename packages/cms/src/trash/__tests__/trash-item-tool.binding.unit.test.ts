import { expect, it, vi } from "vitest";
import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import type { TrashEntry } from "../registry-types.js";
import type { TrashPort } from "../ports.js";
import { bindTrashItemTool } from "../trash-item-tool.js";
import { moveToTrash } from "../site/move-to-trash.js";

const kinds = { post: "post", comment: "comment", media: "media", redirect: "redirect", widget: "widget", theme: "theme", user: "user" };
const presentation = { description: "Move to Trash", entityTypeDescription: "Kind", entityIdDescription: "ID", floorPermission: "read", aliases: new Map([["page", "post"]]) };
const entry: TrashEntry = { entityType: "form", label: "Form", permission: "forms.delete", table: "forms", idColumn: "id",
  workspaceColumn: "workspace_id", versionColumn: "version", marker: { kind: "timestamp", column: "deleted_at" }, display: { title: "title" } };

function bindingFixture(_required: Record<string, never>) {
  // The binder only forwards this kernel to the snapshot port. Any unexpected SQL is a failure.
  const unexpected = () => { throw new Error("Unexpected database access outside the snapshot port"); };
  const db: StorageKernel<unknown> = { dialect: "sqlite", transport: "test", ready: Promise.resolve(),
    capabilities: { interactiveTransactions: true, atomicBatch: true, transactionalDdl: true, backup: false },
    run: async () => unexpected(), transaction: async () => unexpected(), lockKey: async () => unexpected(),
    inTransaction: () => false, require: unexpected, backupTo: async () => unexpected(), close: async () => {},
  };
  const readLiveSnapshot = vi.fn<Parameters<typeof bindTrashItemTool>[0]["readLiveSnapshot"]>(async () => ({ title: "Form", version: 7 }));
  const delegates = new Map(Object.values(kinds).filter(kind => kind !== "user").map(entityType => [entityType,
    { entityType, toolId: `delete_${entityType}`, permission: `${entityType}.delete` }]));
  const binding = bindTrashItemTool({ kinds, delegates, presentation, metadata: {}, actorPluginId: "assistant", readLiveSnapshot, moveToTrash });
  const marker = vi.fn<TrashPort["trash"]>(async () => ({ ok: true, version: 8 }));
  const trash: TrashPort = { trash: marker, restore: vi.fn(), purgeSelected: vi.fn(), list: vi.fn() };
  const postRepo = { findById: vi.fn(async (_input: { workspaceId: string; id: string }): Promise<{ kind: string } | null> => ({ kind: "page" })) };
  const commentRepo = { findById: vi.fn(async (_input: { workspaceId: string; id: string }): Promise<{ version: number } | null> => ({ version: 4 })) };
  const routeDeps = { workspaceId: "site", authorize: async () => ({ allowed: true, reason: "grant" }),
    registry: new Map([["form", entry]]), isTrashableEntityType: () => true,
    postRepo, commentRepo, commentsReady: Promise.resolve(), db, trash, clock: { nowIso: () => "captured" },
  };
  return { binding, routeDeps, marker, readLiveSnapshot, postRepo, commentRepo };
}

const context = ({ entityType }: { entityType: string }): ToolExecutionContext => ({ executionId: "e", principal: { id: "owner" }, run: { id: "r" },
  input: { entityType, entityId: "item" }, signal: new AbortController().signal });

it.each([
  ["page", { id: "item", kind: "page" }], ["email-template", { id: "item", kind: "post" }],
])("resolves a %s through the post delegate with its supported editor kind", async (kind, expected) => {
  const f = bindingFixture({});
  f.postRepo.findById.mockResolvedValue({ kind });
  const run = vi.fn(async () => ({ deleted: true }));
  const registrations: ToolRegistration[] = [{ descriptor: { id: "delete_post" }, policy: { authorize: () => "allow" }, handler: run }];
  const tool = f.binding.deriveTrashItemRegistrations({ registrations, routeDeps: f.routeDeps })[0]!;
  const ctx = context({ entityType: "post" });
  expect(await tool.handler(ctx)).toEqual({ entityType: "post", entityId: "item", via: "delete_post", outcome: { deleted: true } });
  expect(f.postRepo.findById).toHaveBeenCalledExactlyOnceWith({ workspaceId: "site", id: "item" });
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...ctx, input: expected }, {});
  expect(f.marker).not.toHaveBeenCalled();
});

it("post and comment input factories preserve not-found, and comments await readiness", async () => {
  const f = bindingFixture({});
  f.postRepo.findById.mockResolvedValue(null);
  f.commentRepo.findById.mockResolvedValueOnce(null);
  const post = f.binding.TRASH_ITEM_DELEGATES.get("post")!;
  expect(await post.toDelegateInput({ deps: f.routeDeps, entityId: "absent" })).toBeNull();
  let ready!: () => void;
  const commentsReady = new Promise<void>(resolve => { ready = resolve; });
  const comment = f.binding.TRASH_ITEM_DELEGATES.get("comment")!;
  const pending = comment.toDelegateInput({ deps: { ...f.routeDeps, commentsReady }, entityId: "absent" });
  expect(f.commentRepo.findById).not.toHaveBeenCalled();
  ready();
  expect(await pending).toBeNull();
  expect(await comment.toDelegateInput({ deps: f.routeDeps, entityId: "item" })).toEqual({ commentId: "item", expectedVersion: 4 });
  expect(f.commentRepo.findById.mock.calls).toEqual([[{ workspaceId: "site", id: "absent" }], [{ workspaceId: "site", id: "item" }]]);
});

it.each([
  ["media", { mediaId: "item" }], ["redirect", { id: "item" }], ["widget", { widgetInstanceId: "item" }], ["theme", { themeId: "item" }],
])("the bound %s input factory addresses the entity using its domain field", async (kind, expected) => {
  const f = bindingFixture({});
  expect(await f.binding.TRASH_ITEM_DELEGATES.get(kind)!.toDelegateInput({ deps: f.routeDeps, entityId: "item" })).toEqual(expected);
  expect(f.postRepo.findById).not.toHaveBeenCalled();
  expect(f.commentRepo.findById).not.toHaveBeenCalled();
});

it("the bound catalog includes each delegate, the user port and the page alias", () => {
  const f = bindingFixture({});
  const catalog = f.binding.getTrashItemAgentToolCatalog();
  expect(catalog.map(tool => tool.name)).toEqual(["trash_item"]);
  expect(catalog[0]!.inputSchema).toMatchObject({ properties: { entityType: { enum: ["post", "comment", "media", "redirect", "widget", "theme", "user", "page"] } } });
});

it("generic removal binds the snapshot kernel, observed version, actor and atomic write", async () => {
  const f = bindingFixture({});
  const tool = f.binding.deriveTrashItemRegistrations({ registrations: [], routeDeps: f.routeDeps })[0]!;
  expect(await tool.handler(context({ entityType: "form" }))).toEqual({ entityType: "form", entityId: "item", via: "moveToTrash",
    outcome: { trashed: true, cancelled: false, version: 8 } });
  expect(f.readLiveSnapshot.mock.calls).toEqual(Array.from({ length: 2 }, () => [
    { entry, workspaceId: "site", entityId: "item" }, { kernel: f.routeDeps.db, registry: f.routeDeps.registry },
  ]));
  expect(f.marker).toHaveBeenCalledExactlyOnceWith({ workspaceId: "site", entityType: "form", entityId: "item",
    actor: { principalId: "owner", pluginId: "assistant" }, display: { title: "Form", subtitle: null }, expectedVersion: 7, at: "captured" });
});

it("generic binding preserves a missing snapshot and a snapshot without a version", async () => {
  const f = bindingFixture({});
  const tool = f.binding.deriveTrashItemRegistrations({ registrations: [], routeDeps: f.routeDeps })[0]!;
  f.readLiveSnapshot.mockResolvedValueOnce(null);
  await expect(tool.handler(context({ entityType: "form" }))).rejects.toThrow("trash_item: form 'item' was not found. Nothing was changed.");
  expect(f.marker).not.toHaveBeenCalled();
  f.readLiveSnapshot.mockResolvedValue({ title: "Unversioned" });
  expect(await tool.handler(context({ entityType: "form" }))).toMatchObject({ outcome: { trashed: true, version: 8 } });
  expect(f.marker).toHaveBeenCalledExactlyOnceWith({ workspaceId: "site", entityType: "form", entityId: "item",
    actor: { principalId: "owner", pluginId: "assistant" }, display: { title: "Unversioned", subtitle: null }, expectedVersion: null, at: "captured" });
});

it("a legacy host without a registry retains delegate tools without advertising generic kinds", async () => {
  const f = bindingFixture({});
  // The binder explicitly supports older JavaScript hosts that omit this required TypeScript field.
  Reflect.deleteProperty(f.routeDeps, "registry");
  const run = vi.fn(async () => ({ deleted: true }));
  const registrations: ToolRegistration[] = [{ descriptor: { id: "delete_media" }, policy: { authorize: () => "allow" }, handler: run }];
  const tool = f.binding.deriveTrashItemRegistrations({ registrations, routeDeps: f.routeDeps })[0]!;
  const ctx = context({ entityType: "media" });
  expect(await tool.handler(ctx)).toEqual({ entityType: "media", entityId: "item", via: "delete_media", outcome: { deleted: true } });
  expect(run).toHaveBeenCalledExactlyOnceWith({ ...ctx, input: { mediaId: "item" } }, {});
  expect(tool.descriptor.inputSchema).toMatchObject({ properties: { entityType: { enum: ["media"] } } });
  expect(f.readLiveSnapshot).not.toHaveBeenCalled();
  expect(f.marker).not.toHaveBeenCalled();
});
