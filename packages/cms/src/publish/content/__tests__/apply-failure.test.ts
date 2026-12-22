import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { describe, expect, it } from "vitest";
import { ForbiddenError } from "../../../core/index.js";
import { PublishContentApplyRowError } from "../../transfer/index.js";
import { downgradeOrRethrow, downgradedRow, withRefusedItem, type PluginHookFailure } from "../apply-failure.js";
import type { PublishContentOutcomeRow } from "../plan-rows.js";
import type { PublishContentHandler } from "../type-registry.js";

const row = { entityType: "post", entityId: "p1", outcome: "applied", writes: true } as unknown as PublishContentOutcomeRow;
const handler = (isApplyConflict?: (e: unknown) => boolean) => ({ isApplyConflict }) as unknown as PublishContentHandler;

class HostHookError extends Error implements PluginHookFailure {
  readonly pluginId = "p";
}
const recordingReporter = () => createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
const isPluginHookFailure = (e: unknown): e is PluginHookFailure => e instanceof HostHookError;
const attachRefusedItem = (f: PluginHookFailure, ref: string) => Object.assign(new Error(f.message, { cause: f }), { refusedItemRef: ref });

describe("withRefusedItem", () => {
  it("rebuilds a plugin hook refusal through the host with the active item", () => {
    const original = new HostHookError("refused");
    const out = withRefusedItem({ error: original, itemKey: "post:p1", isPluginHookFailure, attachRefusedItem }) as Error & { refusedItemRef: string };
    expect(out).not.toBe(original);
    expect(out.refusedItemRef).toBe("post:p1");
    expect(out.cause).toBe(original);
  });
  it("returns any other error, or a failure outside a row, unchanged", () => {
    const other = new Error("boom");
    expect(withRefusedItem({ error: other, itemKey: "post:p1", isPluginHookFailure, attachRefusedItem })).toBe(other);
    const hook = new HostHookError("refused");
    expect(withRefusedItem({ error: hook, itemKey: null, isPluginHookFailure, attachRefusedItem })).toBe(hook);
  });
});

describe("downgradeOrRethrow", () => {
  it("includes the blocked row's own reason and error reference", () => {
    const error = new PublishContentApplyRowError({ rowOutcome: "blocked", message: "slug taken" });
    const { reporter, reports } = recordingReporter();
    expect(downgradeOrRethrow({ error, row, handler: handler() }, { reporter })).toEqual({
      row: { ...row, outcome: "blocked", writes: false, reason: "slug taken (error ERR-1111-1111-1111-0001)" }, changeSetId: null, retiredChangeSetId: null,
    });
    expect(reports).toHaveLength(1);
  });

  it("redacts secrets from the blocked reason", () => {
    const error = new PublishContentApplyRowError({ rowOutcome: "blocked", message: "Cannot use https://example.com/?api_key=SECRETVALUE" });
    const { reporter, reports } = recordingReporter();
    expect(downgradeOrRethrow({ error, row, handler: handler() }, { reporter }).row.reason)
      .toBe("Cannot use https://example.com/?api_key=[REDACTED:api_key_query] (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
  });
  it.each([
    { message: "", hideMessage: false },
    { message: "principal alice denied: private reason", hideMessage: true },
  ])("keeps the fixed reason and reference when blocked copy is unavailable (hidden=$hideMessage)", ({ message, hideMessage }) => {
    const error = new PublishContentApplyRowError({ rowOutcome: "blocked", message }, { hideMessage });
    const { reporter, reports } = recordingReporter();
    expect(downgradeOrRethrow({ error, row, handler: handler() }, { reporter }).row.reason)
      .toBe("This item could not be applied. Check its requirements on the destination. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
  });
  it("downgrades a permission refusal to blocked", () => {
    const { reporter, reports } = recordingReporter();
    const out = downgradeOrRethrow({ error: new ForbiddenError({ message: "no grant", permission: "post.write", reason: "denied" }), row, handler: handler() }, { reporter });
    expect(out.row.outcome).toBe("blocked");
    expect(out.row.reason).toBe("The publishing account does not have permission to write this item. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
  });
  it("prefixes a handler-named conflict", () => {
    const { reporter, reports } = recordingReporter();
    const out = downgradeOrRethrow({ error: new Error("version moved"), row, handler: handler(() => true) }, { reporter });
    expect(out.row.outcome).toBe("conflict");
    expect(out.row.reason).toBe("The destination item changed during publishing. Refresh the plan before applying again. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
  });
  it("rethrows a genuine failure", () => {
    const error = new Error("disk full");
    expect(() => downgradeOrRethrow({ error, row, handler: handler(() => false) })).toThrow(error);
  });
  it("downgradedRow clears the change set ids and the write flag", () => {
    expect(downgradedRow({ row, outcome: "conflict", reason: "r" }).row.writes).toBe(false);
  });
});
