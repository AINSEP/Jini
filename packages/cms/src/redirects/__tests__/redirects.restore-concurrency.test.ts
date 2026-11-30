import { expect, test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { buildTrashToolRegistrations } from "../../trash/tool-registrations.js";
import { createRedirect, updateRedirect } from "../redirects.js";
import { createRedirectResolver } from "../resolver.js";
import { RedirectValidationError } from "../types.js";
import { restoreHarness, input, AT, WORKSPACE_ID } from "./support/restore-concurrency.fixture.js";

type Harness = Awaited<ReturnType<typeof restoreHarness>>;
const target = { workspaceId: WORKSPACE_ID, entityType: "redirect", entityId: "restored", at: AT };

function restore({ harness: h, via }: { harness: Harness; via: "trash" | "tool" | "update" }): Promise<unknown> {
  if (via === "trash") return h.trash.restore(target);
  if (via === "update") return updateRedirect({ deps: h.deps, input: { workspaceId: WORKSPACE_ID, id: target.entityId, status: "active", actorId: "owner" } });
  const registrations = buildTrashToolRegistrations({ deps: {
    workspaceId: WORKSPACE_ID, trash: h.trash, clock: { nowIso: () => AT }, userRepo: { list: async () => [] },
    authorize: async () => ({ allowed: true, reason: "matched" }),
    trashPolicy: { permissionFor: () => "redirects.write", readPermission: "redirects.read", filterVisible: async ({ items }) => items,
      daysRemaining: () => 30, messageKinds: () => ["redirect"], catalogKinds: () => ["redirect"] },
  } });
  const context = { executionId: "restore", principal: { id: "owner" }, run: { id: "run" },
    input: { entityType: "redirect", entityId: target.entityId }, signal: new AbortController().signal } as ToolExecutionContext;
  return registrations.find((registration) => registration.descriptor.id === "trash_restore_item")!.handler(context);
}

async function activeIds({ harness: h }: { harness: Harness }): Promise<string[]> {
  return (await h.repo.list({ workspaceId: WORKSPACE_ID, status: "active", matchType: "wildcard" })).map(({ id }) => id);
}

for (const via of ["trash", "tool", "update"] as const) {
  test(`${via} restore and concurrent create cannot both claim the last wildcard slot`, async () => {
    const h = await restoreHarness({ hiddenIds: [target.entityId] });
    try {
      h.schedule.arm();
      const restored = restore({ harness: h, via });
      await h.schedule.counted;
      const created = createRedirect({ deps: h.deps, input });
      // Before the fix, create commits while restore holds an old count of 499.
      await Promise.race([h.schedule.queued, created.then(() => undefined, () => undefined)]);
      h.schedule.resume();
      const results = await Promise.allSettled([restored, created]);
      expect(results[0]!.status).toBe("fulfilled");
      expect(results[1]).toMatchObject({ status: "rejected", reason: expect.any(RedirectValidationError) });
      expect(await activeIds({ harness: h })).toHaveLength(500);
      expect(await h.repo.findById({ workspaceId: WORKSPACE_ID, id: "created-1" })).toBeNull();
      expect(await h.repo.listRevisionsForTests({ redirectId: "created-1" })).toEqual([]);
      expect(await h.trashRepo.findByEntity(target)).toBeNull();
      // The restored rule is the lowest-ranked wildcard; it must still be served at the limit.
      expect((await h.repo.listDynamic({ workspaceId: WORKSPACE_ID, includeOverrideOnly: false, limit: 501 }))[499]?.id).toBe("restored");
      const resolver = createRedirectResolver(h.deps);
      expect(await resolver.resolve({ workspaceId: WORKSPACE_ID, path: "/restored/page", phase: "post_content" })).toMatchObject({ matched: true, redirectId: "restored", location: "/landing" });
    } finally { h.schedule.resume(); await h.base.close(); }
  });
}

test("concurrent Trash tool restores leave the losing wildcard hidden and indexed", async () => {
  const h = await restoreHarness({ hiddenIds: [target.entityId, "loser"] });
  try {
    h.schedule.arm();
    const first = restore({ harness: h, via: "tool" });
    await h.schedule.counted;
    const second = h.trash.restore({ ...target, entityId: "loser" });
    await Promise.race([h.schedule.queued, second.then(() => undefined, () => undefined)]);
    h.schedule.resume();
    const results = await Promise.allSettled([first, second]);
    expect(results[0]).toEqual({ status: "fulfilled", value: { restored: true, entityType: "redirect", entityId: "restored" } });
    expect(results[1]).toMatchObject({ status: "rejected", reason: expect.any(RedirectValidationError) });
    expect(await activeIds({ harness: h })).toHaveLength(500);
    expect(await h.repo.findById({ workspaceId: WORKSPACE_ID, id: "loser" })).toMatchObject({ status: "disabled", version: 2, updatedAt: AT });
    expect(await h.trashRepo.findByEntity({ ...target, entityId: "loser" })).toMatchObject({ entityId: "loser", entityVersion: 2 });
    expect(await h.trashRepo.findByEntity(target)).toBeNull();
  } finally { h.schedule.resume(); await h.base.close(); }
});
