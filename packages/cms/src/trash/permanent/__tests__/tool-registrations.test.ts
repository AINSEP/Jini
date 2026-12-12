import { expect, it, vi } from "vitest";
import { createBatchApprovalHandler, type ToolExecutionContext } from "@jini-ai/core";
import { createPermanentDeleteAgentToolCatalog, createPermanentDeleteSpecs } from "../agent-tools.js";
import { buildPermanentDeleteRegistrations, bindPermanentDeleteTools, contributePermanentDeleteTools, type PermanentDeleteToolDeps } from "../tool-registrations.js";

const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "owner" }, run: { id: "r" }, input: {}, signal: new AbortController().signal };

function bindDeleteDeps({ deps }: { deps: PermanentDeleteToolDeps }, _optional = {}) {
  const { specs, catalog, refuseUnexpectedKeys, notConfirmedResult, approvalToolHandler } = deps;
  return bindPermanentDeleteTools({ host: { specs, catalog, refuseUnexpectedKeys, notConfirmedResult, approvalToolHandler } });
}

it.each(["dismissed", "stale", "denied"] as const)("%s selection performs no permanent delete", async mode => {
  const deleted = vi.fn();
  let allowed = true;
  let selection = "reviewed";
  const specs = createPermanentDeleteSpecs({ customCredentialIdSource: "read_key" });
  const deps: PermanentDeleteToolDeps = { workspaceId: "w", specs, catalog: createPermanentDeleteAgentToolCatalog({ specs }),
    authorize: async () => ({ allowed, reason: "grant" }), refuseUnexpectedKeys: () => {}, notConfirmedResult: () => ({ cancelled: true }),
    prepare: async () => { const snapshot = selection; return { details: [], execute: async () => { if (snapshot !== selection) throw new Error("selection changed"); deleted(); return { removed: true }; } }; },
    approvalToolHandler: ({ prepare, run }, { flag } = {}) => async (ctx, options = {}) => {
      const prepared = await prepare({ ctx }, options);
      if (mode === "dismissed") return { [flag!]: false, cancelled: true };
      if (mode === "stale") selection = "changed";
      if (mode === "denied") allowed = false;
      return run({ ctx, prepared, confirmer: { id: "owner", kind: "user" } }, options);
    },
  };
  const binding = bindDeleteDeps({ deps });
  const tool = binding.buildPermanentDeleteRegistrations(deps, { surfaceExchanges: {} as never }).find(item => item.descriptor.id === "trash_empty")!;
  if (mode === "dismissed") expect(await tool.handler(ctx)).toEqual({ removed: false, cancelled: true });
  else await expect(tool.handler(ctx)).rejects.toThrow(mode === "stale" ? "selection changed" : "not authorized");
  expect(deleted).not.toHaveBeenCalled();
});

it.each(["builder", "direct", "bound"] as const)("%s registration holds a fixed row and does not execute after a confirmation-time abort", async mode => {
  const controller = new AbortController();
  const surfaces = { surfaceExchanges: {} as never };
  const specs = createPermanentDeleteSpecs({ customCredentialIdSource: "read_key" });
  const details = [{ label: "Selection", value: "Asset 7" }];
  const execute = vi.fn(async () => ({ removed: true }));
  const authorize = vi.fn<PermanentDeleteToolDeps["authorize"]>(async () => ({ allowed: true, reason: "grant" }));
  const prepare = vi.fn<PermanentDeleteToolDeps["prepare"]>(async () => ({ details, execute }));
  const cards: unknown[] = [];
  const deps: PermanentDeleteToolDeps = {
    workspaceId: "w", specs, catalog: createPermanentDeleteAgentToolCatalog({ specs }), prepare, authorize,
    refuseUnexpectedKeys: (input, allowed) => {
      expect(Object.keys(input)).toEqual([...allowed]);
    },
    notConfirmedResult: ({ reason }) => ({ cancelled: true, reason }),
    approvalToolHandler: (contract, options) => async (ctx, executionOptions = {}) => {
      expect(contract.surfaces).toBe(surfaces);
      const prepared = await contract.prepare({ ctx }, executionOptions);
      cards.push(await contract.describe({ ctx, prepared }));
      expect(options).toEqual({ flag: "removed", batch: true });
      controller.abort();
      return contract.run({ ctx, prepared, confirmer: { id: "owner", kind: "user" } }, executionOptions);
    },
  };
  const binding = bindDeleteDeps({ deps });
  const buildDeps = vi.fn((_route: { site: string }) => ({ ...deps,
    approvalToolHandler: mode === "bound" ? () => { throw new Error("runtime confirmation override must not run"); } : deps.approvalToolHandler,
  }));
  const route = { site: "composed" };
  const contributor = mode === "bound" ? binding.contributePermanentDeleteTools({ buildDeps }) : contributePermanentDeleteTools({ buildDeps });
  const tools = mode === "builder" ? buildPermanentDeleteRegistrations(deps, surfaces) : contributor.build(route, surfaces);
  const tool = tools.find(item => item.descriptor.id === "media_purge_asset")!;
  await expect(tool.handler({ ...ctx, input: { mediaId: " asset-7 " }, signal: controller.signal }))
    .resolves.toEqual({ removed: false, cancelled: true, reason: "abandoned" });
  expect(cards).toEqual([expect.objectContaining({
    toolId: "media_purge_asset", errorCode: "PERMANENT_DELETE", danger: true, details,
    warning: "Permanent deletion has no undo or restore.", confirmLabel: "Permanently delete",
  })]);
  expect(prepare).toHaveBeenCalledExactlyOnceWith("media_purge_asset", "asset-7", "owner");
  expect(authorize.mock.calls.map(([request]) => request)).toEqual(Array.from({ length: 2 }, () => ({
    workspaceId: "w", principalId: "owner", permission: "media.delete.force", entityType: "media", entityId: "asset-7",
  })));
  expect(execute).not.toHaveBeenCalled();
});

it("refuses a whitespace-only target id before authorizing, preparing or opening a card", async () => {
  const specs = createPermanentDeleteSpecs({ customCredentialIdSource: "read_key" });
  const authorize = vi.fn<PermanentDeleteToolDeps["authorize"]>(async () => ({ allowed: true, reason: "grant" }));
  const prepare = vi.fn<PermanentDeleteToolDeps["prepare"]>(async () => ({ details: [], execute: async () => ({ removed: true }) }));
  const deps: PermanentDeleteToolDeps = {
    workspaceId: "w", specs, catalog: createPermanentDeleteAgentToolCatalog({ specs }), prepare, authorize,
    refuseUnexpectedKeys: () => {}, notConfirmedResult: () => ({ cancelled: true }),
    approvalToolHandler: (contract) => async (ctx, executionOptions = {}) => {
      const prepared = await contract.prepare({ ctx }, executionOptions);
      return contract.run({ ctx, prepared, confirmer: { id: "owner", kind: "user" } }, executionOptions);
    },
  };
  const tool = buildPermanentDeleteRegistrations(deps, { surfaceExchanges: {} as never }).find(item => item.descriptor.id === "comments_purge_comment")!;
  await expect(tool.handler({ ...ctx, input: { commentId: " \t " } }))
    .rejects.toThrow("comments_purge_comment: 'commentId' must be a non-empty id.");
  expect(authorize).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

function purgeHandler({ authorize, prepare, approvalToolHandler }: Pick<PermanentDeleteToolDeps, "authorize" | "prepare" | "approvalToolHandler">) {
  const specs = createPermanentDeleteSpecs({ customCredentialIdSource: "read_key" });
  const tools = buildPermanentDeleteRegistrations({
    workspaceId: "w", specs, catalog: createPermanentDeleteAgentToolCatalog({ specs }),
    authorize, prepare, approvalToolHandler, refuseUnexpectedKeys: () => {},
    notConfirmedResult: ({ reason }) => ({ cancelled: true, reason }),
  }, { surfaceExchanges: {} as never });
  return tools.find(tool => tool.descriptor.id === "trash_purge_item")!.handler;
}

const confirmPurge: PermanentDeleteToolDeps["approvalToolHandler"] = contract => createBatchApprovalHandler({
  steps: {
    prepare: contract.prepare,
    describe: async entry => ({ ask: true, description: await contract.describe(entry) }),
    askHuman: async () => ({ confirmed: true }),
    run: ({ ctx, prepared, confirmer }, options) => contract.run({ ctx, prepared, confirmer }, options),
    notConfirmed: ({ reason }) => ({ removed: false, cancelled: true, reason }),
  },
  combineDescriptions: ({ descriptions }) => descriptions[0]!,
});

it.each(["scalar", "batch"])("%s purge stops when the last target is aborted during reauthorization", async mode => {
  const controller = new AbortController();
  const target = { trashItemId: "last" };
  const batch = mode === "batch";
  const input = batch ? { items: [{ trashItemId: "first" }, target] } : target;
  let checks = 0;
  const authorize = vi.fn<PermanentDeleteToolDeps["authorize"]>(async ({ entityId }) => {
    if (entityId === "last" && ++checks === 2) controller.abort();
    return { allowed: true, reason: "grant" };
  });
  const execute = vi.fn(async (_id: string | null) => ({ removed: true }));
  const handler = purgeHandler({
    authorize, approvalToolHandler: confirmPurge,
    prepare: async (_, id) => ({ details: [], execute: () => execute(id) }),
  });
  const abandoned = { removed: false, cancelled: true, reason: "abandoned" };
  expect(await handler({ ...ctx, input, signal: controller.signal })).toEqual(batch
    ? { batch: true, total: 2, results: [{ removed: true }, abandoned] }
    : abandoned);
  expect(authorize).toHaveBeenCalledTimes(batch ? 4 : 2);
  expect(checks).toBe(2);
  expect(execute.mock.calls).toEqual(batch ? [["first"]] : []);
});
