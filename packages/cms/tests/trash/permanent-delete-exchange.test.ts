import { expect, it, vi } from "vitest";
import { createPermanentDeleteAgentToolCatalog, createPermanentDeleteSpecs } from "../../src/trash/permanent/agent-tools.js";
import { buildPermanentDeleteRegistrations, type PermanentDeleteToolDeps } from "../../src/trash/permanent/tool-registrations.js";
// Exercise the daemon's public exchange entries in the workspace test only. A CMS dependency
// on the daemon would introduce a build cycle through the bundled provider plugins.
import { createSurfaceExchangeStore } from "../../../daemon/src/surface-exchanges.js";
import { approvalToolHandler, notConfirmedResult, requireHumanConfirm } from "../../../daemon/src/surface-exchanges/human-confirm.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it.each([
  { mode: "single", ids: ["a"] },
  { mode: "batch", ids: ["a", "b"] },
])("abandons a confirmed $mode purge if the run ends during final authorization", async ({ mode, ids }) => {
  const controller = new AbortController();
  const store = createSurfaceExchangeStore({
    scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 },
    idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui",
  });
  const specs = createPermanentDeleteSpecs({ customCredentialIdSource: "read_key" });
  const execute = vi.fn(async () => ({ removed: true }));
  const reauthorizing = deferred();
  const resume = deferred();
  const authorize = vi.fn<PermanentDeleteToolDeps["authorize"]>(async () => {
    // Every item is prepared before the card. Pause the first permission read after acceptance.
    if (authorize.mock.calls.length === ids.length + 1) {
      reauthorizing.resolve();
      await resume.promise;
    }
    return { allowed: true, reason: "grant" };
  });
  const tools = buildPermanentDeleteRegistrations({
    workspaceId: "w", specs, catalog: createPermanentDeleteAgentToolCatalog({ specs }),
    authorize, refuseUnexpectedKeys: () => {}, notConfirmedResult,
    prepare: async (_tool, id) => ({ details: [{ label: "Item", value: id! }], execute }),
    approvalToolHandler: (steps, options) => approvalToolHandler({
      ...steps,
      combineDescriptions: ({ descriptions }) => ({ ...descriptions[0]!, details: descriptions.flatMap(d => d.details) }),
      confirm: (request, execution) => requireHumanConfirm({
        ...request, requireDeleteGrant: async () => {},
        render: ({ spec }) => ({
          type: "resource", resource: { uri: "ui://confirm", mimeType: "text/html", text: spec.title },
        }),
      }, execution),
    }, options),
  }, { surfaceExchanges: store });
  const toolId = "trash_purge_item";
  const tool = tools.find(entry => entry.descriptor.id === toolId)!;
  const items = ids.map(trashItemId => ({ trashItemId }));
  const emitSurface = vi.fn(async () => {
    expect(store.deliver({ exchangeId: "exchange", principalId: "owner", params: { decision: "confirm" } }, { toolId }))
      .toEqual({ ok: true });
  });
  const result = tool.handler({
    executionId: "e", principal: { id: "owner" }, run: { id: "r" },
    input: mode === "single" ? items[0] : { items }, signal: controller.signal,
  }, { emitSurface });

  // Surface an early failure immediately instead of waiting forever for a check it never reaches.
  await Promise.race([reauthorizing.promise, result]);
  expect(emitSurface).toHaveBeenCalledTimes(1);
  expect(store.size()).toBe(0);
  controller.abort();
  resume.resolve();
  await expect(result).resolves.toMatchObject({ removed: false, reason: "abandoned", cancelled: false });
  expect(authorize.mock.calls.map(([request]) => request.entityId)).toEqual([...ids, "a"]);
  expect(execute).not.toHaveBeenCalled();
});
