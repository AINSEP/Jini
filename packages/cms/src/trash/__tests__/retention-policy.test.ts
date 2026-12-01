import { expect, test } from "vitest";
import { computePurgeAfter, createTrashService } from "../write-service.js";
import { startTrashSweeper } from "../sweeper.js";
import { harness, removal, AT, WS } from "./fixture.js";

// REGRESSION (owner decision G7-4): the engine has NO retention default. An untyped caller that
// omits the window is refused loudly instead of silently stamping some engine-chosen number.
// (Typed callers cannot even compile it: see retention-required.typecheck.ts.)
test("omitted retention is refused, never defaulted", async () => {
  const untypedPurgeAfter = computePurgeAfter as (at: { at: string }, policy?: unknown) => string;
  expect(() => untypedPurgeAfter({ at: AT })).toThrow(RangeError);
  expect(() => untypedPurgeAfter({ at: AT }, {})).toThrow(RangeError);
  const h = harness();
  const untypedCreate = createTrashService as (deps: unknown, options?: unknown) => unknown;
  expect(() => untypedCreate(h.deps)).toThrow(RangeError);
  expect(() => untypedCreate(h.deps, { onError: () => {} })).toThrow(RangeError);
});
// PARITY: the stamp is exactly what the host injected.
test("the injected window is what gets stamped", async () => {
  const h = harness({ retentionDays: 30 });
  await h.trash.trash(removal);
  expect((await h.repo.findByEntity({ workspaceId: WS, entityType: "record", entityId: "record-1" }))?.purgeAfter).toBe("2026-10-20T12:00:00.000Z");
});
// Recomposition changes future promises only; an idempotent delete must keep the original one.
test("changing retention from 60 to 30 days preserves existing rows and stamps new removals", async () => {
  const h = harness({ retentionDays: 60 });
  const identity = { workspaceId: WS, entityType: "record", entityId: "record-1" };
  expect(await h.trash.trash(removal)).toEqual({ ok: true, version: 2 });
  const original = await h.repo.findByEntity(identity);
  expect(original?.purgeAfter).toBe("2026-11-19T12:00:00.000Z");

  const current = createTrashService(h.deps, { retentionDays: 30 });
  expect(await h.repo.findByEntity(identity)).toEqual(original);
  expect(await current.trash({
    ...removal, at: "2026-09-21T12:00:00.000Z", expectedVersion: 2,
  })).toEqual({ ok: true, version: 2, noop: true });
  expect(await h.repo.findByEntity(identity)).toEqual(original);

  await h.records.save({ record: { id: "record-2", workspaceId: WS, version: 1, updatedAt: AT } });
  expect(await current.trash({
    ...removal, entityId: "record-2", at: "2026-09-21T12:00:00.000Z",
  })).toEqual({ ok: true, version: 2 });
  const fresh = await h.repo.findByEntity({ ...identity, entityId: "record-2" });
  expect(fresh?.purgeAfter).toBe("2026-10-21T12:00:00.000Z");
  expect((await current.list({ workspaceId: WS, now: "2026-10-21T12:00:00.000Z", limit: 10 })).items).toEqual([original]);
  // Keep the new row leased beyond both deadlines so later claims isolate the historical row.
  expect(await h.repo.claimDue({
    now: "2026-10-21T12:00:00.000Z", leaseOwner: "sweeper", leaseUntil: "2026-12-01T00:00:00.000Z", limit: 10,
  })).toEqual([{ id: fresh!.id, workspaceId: WS, entityType: "record", entityId: "record-2", entityVersion: 2 }]);
  expect(await h.repo.findByEntity(identity)).toEqual(original);
  expect(await h.repo.claimDue({
    now: "2026-11-19T11:59:59.999Z", leaseOwner: "sweeper", leaseUntil: "2026-12-01T00:00:00.000Z", limit: 10,
  })).toEqual([]);
  expect(await h.repo.claimDue({
    now: "2026-11-19T12:00:00.000Z", leaseOwner: "sweeper", leaseUntil: "2026-12-01T00:00:00.000Z", limit: 10,
  })).toEqual([{ id: original!.id, ...identity, entityVersion: 2 }]);
});

test("restore then re-trash creates a new row using the current retention policy", async () => {
  const h = harness({ retentionDays: 60 });
  const identity = { workspaceId: WS, entityType: "record", entityId: "record-1" };
  expect(await h.trash.trash(removal)).toEqual({ ok: true, version: 2 });
  const original = await h.repo.findByEntity(identity);
  expect(original?.purgeAfter).toBe("2026-11-19T12:00:00.000Z");
  const current = createTrashService(h.deps, { retentionDays: 30 });
  expect(await current.restore({ ...identity, at: "2026-10-01T12:00:00.000Z" })).toBe("restored");
  expect(await h.repo.findByEntity(identity)).toBeNull();

  expect(await current.trash({
    ...removal, at: "2026-10-02T12:00:00.000Z", expectedVersion: 3,
  })).toEqual({ ok: true, version: 4 });
  const retrash = await h.repo.findByEntity(identity);
  expect(retrash).toEqual({
    ...original, id: retrash!.id, trashedAt: "2026-10-02T12:00:00.000Z",
    purgeAfter: "2026-11-01T12:00:00.000Z", entityVersion: 4,
  });
  expect(retrash!.id).not.toBe(original!.id);
  expect(await h.repo.findByIds({ workspaceId: WS, ids: [original!.id] })).toEqual([]);
  expect(h.repo.all({})).toEqual([retrash]);
});
// PARITY: explicit policy can choose zero retention or a shorter retention.
test("retention stays a host option", () => {
  expect(computePurgeAfter({ at: AT }, { retentionDays: 0 })).toBe(AT);
  expect(computePurgeAfter({ at: AT }, { retentionDays: 2 })).toBe("2026-09-22T12:00:00.000Z");
});
// PARITY: the moved implementation retains eager retention validation from the platform extraction.
test.each([-1, NaN, Infinity])("invalid retention %s refuses service construction", retentionDays => {
  const h = harness();
  expect(() => createTrashService(h.deps, { retentionDays })).toThrow(RangeError);
  expect(h.repo.all({})).toEqual([]);
  expect(() => computePurgeAfter({ at: AT }, { retentionDays })).toThrow(RangeError);
});
// PARITY: invalid removal time is rejected rather than persisted.
test("invalid removal timestamp is refused", () => {
  expect(() => computePurgeAfter({ at: "invalid" }, { retentionDays: 30 })).toThrow(RangeError);
});
// PARITY: nonpositive, noninteger and nonfinite sweep limits remain rejected at construction.
for (const option of ["intervalMs", "batchSize", "leaseMs"] as const) {
  test.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(`invalid ${option} %s does not schedule`, value => {
    const scheduled: unknown[] = [];
    expect(() => startTrashSweeper({
      clock: { nowMs: () => Date.parse(AT) }, leaseOwner: "worker",
      sweep: async () => ({ claimed: 0, purged: 0, results: [] }),
      scheduler: { schedule: input => { scheduled.push(input); return input; }, cancel() {} },
    }, { [option]: value })).toThrow(RangeError);
    expect(scheduled).toEqual([]);
  });
}
// PARITY: leases require a nonempty owner so they can be reclaimed safely.
test("empty lease owner is refused", () => {
  expect(() => startTrashSweeper({ clock: { nowMs: () => Date.parse(AT) }, leaseOwner: "",
    sweep: async () => ({ claimed: 0, purged: 0, results: [] }), scheduler: { schedule() {}, cancel() {} },
  })).toThrow(RangeError);
});
