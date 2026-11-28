import { expect, test, vi } from "vitest";
import { createPaymentsOperator } from "../service.js";
import { SCRIPTED, timedOut, USD, world } from "./harness.js";

test("BUG Q-JB04-8: an expired recovery worker cannot overwrite a newer successful payment attempt", async () => {
  const w = await world({ ledgerKind: "sqlite" });
  const minute = 60_000;
  const window = 9 * minute;
  Object.assign(w.scripted.provider, { intentReplayWindowMs: window });
  w.scripted.queue("createIntent", timedOut());
  const initial = await w.service.createIntent({
    scope: SCRIPTED, amount: USD(500), idempotencyKey: "order", reference: "order",
  });
  if (initial.ok || !initial.payment) throw new Error("fixture must leave a recoverable payment");
  const { id } = initial.payment;
  w.tick(2 * minute);

  let markStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const replay = vi.spyOn(w.scripted.provider, "createIntent").mockImplementationOnce(async () => {
    markStarted();
    await pending;
    return timedOut();
  });
  const reconcile = { olderThanMs: minute, limit: 1 };
  const expiredWorker = w.operator.reconcileUnknown(reconcile);
  try {
    await Promise.race([started, expiredWorker.then(() => { throw new Error("fixture replay did not start"); })]);
    w.tick(window / 3);
    const newer = await createPaymentsOperator(w.deps).reconcileUnknown(reconcile);
    expect(newer.payments.settled).toBe(1);
    expect((await w.read(id)).attempts[0]?.outcome).toBe("ok");
  } finally {
    release();
    await expiredWorker;
    replay.mockRestore();
  }

  const saved = await w.read(id);
  expect(saved.payment?.status).toBe("succeeded");
  expect({ outcome: saved.attempts[0]?.outcome, claims: saved.attempts[0]?.recoveryAttempts })
    .toEqual({ outcome: "ok", claims: 2 });
});
