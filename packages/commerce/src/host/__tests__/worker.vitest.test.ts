import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test, vi } from "vitest";

import type { KyselyKernel } from "@jini-ai/db/kernel";
import { databasePort } from "./database-port.js";
import { commerceSettlementLockKey, createCommerceHostWorker, type CommerceHostWorkerOptional, type CommerceHostWorkerRequired } from "../worker.js";

const SCOPE = { workspaceId: "ws", siteId: "site" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function start(overrides: Partial<CommerceHostWorkerRequired> = {}, optional: CommerceHostWorkerOptional = {}) {
  const warnings: string[] = [];
  const lockDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "commerce-worker-"));
  const kernel = { transport: "better-sqlite3" } as unknown as KyselyKernel<unknown>;
  const worker = createCommerceHostWorker({
    kernel, database: databasePort(kernel),
    scope: SCOPE, owner: true, lockDirectory,
    active: async () => true, hasPending: async () => false, run: async () => {},
    warn: (message) => { warnings.push(message); },
    ...overrides,
  }, { schedule: () => () => {}, ...optional });
  return { worker, warnings, lockFile: path.join(overrides.lockDirectory ?? lockDirectory, "commerce-worker.lock") };
}

describe("commerce host worker", () => {
  test("the PostgreSQL lock key is the one running processes already hold", () => {
    expect(commerceSettlementLockKey(SCOPE)).toBe('["commerce:settlement-worker","ws","site"]');
  });

  test("the lock file is held from the first pass until close", async () => {
    const { worker, lockFile } = start();
    await worker.kick();
    expect(fs.existsSync(lockFile)).toBe(true);
    await worker.close();
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  test("a second process finding the lock held stands by instead of reporting a failure", async () => {
    const holder = start();
    await holder.worker.kick();
    const run = vi.fn(async () => {});
    const record = vi.fn();
    const lockDirectory = path.dirname(holder.lockFile);
    const standby = start({ lockDirectory, run }, { reporter: { record } });
    await standby.worker.kick();
    await tick();
    expect(standby.warnings).toEqual(["Another serving process owns payment settlement for this database."]);
    expect(run).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    await standby.worker.close();
    await holder.worker.close();
  });

  test("close waits for the running pass and is safe to call twice", async () => {
    let finish!: () => void;
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    const run = () => new Promise<void>((resolve) => { finish = resolve; entered(); });
    const { worker } = start({ run });
    const kick = worker.kick();
    await running;
    let closed = 0;
    const closing = [worker.close(), worker.close()].map((close) => close.then(() => { closed += 1; }));
    await tick();
    expect(closed).toBe(0);
    finish();
    await Promise.all([kick, ...closing]);
    expect(closed).toBe(2);
  });

  test.each([{}, { traceDiscoveredWork: true }])("a failed pass is traced and reported with the stage that was running (%j)", async options => {
    const end = vi.fn();
    const trackOperation = vi.fn(() => ({ run: <T>(work: () => T): T => work(), end }));
    const record = vi.fn(() => ({ errorId: "e1" }));
    const run: CommerceHostWorkerRequired["run"] = async ({ setStage }) => {
      setStage("inbox");
      throw new Error("provider unreachable");
    };
    const { worker, warnings } = start({ run }, { ...options, observability: { trackOperation }, reporter: { record } as never });
    await worker.kick();
    await worker.close();
    expect(trackOperation).toHaveBeenCalledExactlyOnceWith({ name: "commerce.settlement" });
    expect(end).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", failed: true, attributes: { settlementStage: "inbox" } });
    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        operation: "commerce.settlement",
        error: expect.objectContaining({ message: "The settlement pass could not finish. Durable payment work remains queued." }),
      }),
      { attributes: { settlementStage: "inbox" } },
    );
    expect(warnings).toEqual([]);
  });

  test("the pass runs inside its trace, which ends only after the work", async () => {
    const order: string[] = [];
    let inside = false;
    const trackOperation = vi.fn(() => {
      order.push("trace start");
      return {
        run: <T>(work: () => T): T => {
          inside = true;
          const result = work();
          inside = false;
          return result;
        },
        end: () => { order.push("trace end"); },
      };
    });
    const run: CommerceHostWorkerRequired["run"] = async () => {
      order.push(inside ? "work start inside trace" : "work start outside trace");
      await tick();
      order.push("work end");
    };
    const { worker } = start({ run }, { observability: { trackOperation } });
    await worker.kick();
    await worker.close();
    expect(order).toEqual(["trace start", "work start inside trace", "work end", "trace end"]);
  });

  test("an empty batch leaves no trace and discovered work runs inside its trace until it finishes", async () => {
    const order: string[] = [];
    let inside = false;
    const trackOperation = vi.fn(() => {
      order.push("trace start");
      return {
        run: <T>(work: () => T): T => {
          inside = true;
          const result = work();
          inside = false;
          return result;
        },
        end: () => { order.push("trace end"); },
      };
    });
    const options = { traceDiscoveredWork: true, observability: { trackOperation } };
    const idle = start({}, options);
    await idle.worker.kick();
    await idle.worker.close();
    expect(trackOperation).not.toHaveBeenCalled();

    const run: CommerceHostWorkerRequired["run"] = async ({ traceWork }) => {
      order.push("batch read");
      await traceWork(async () => {
        order.push(inside ? "work start inside trace" : "work start outside trace");
        await tick();
        order.push("work end");
      });
    };
    const { worker } = start({ run }, options);
    await worker.kick();
    await worker.close();
    expect(order).toEqual(["batch read", "trace start", "work start inside trace", "work end", "trace end"]);
  });

  test("a supplied ownership replaces the lock file", async () => {
    const ownership = vi.fn(async () => ({ acquired: false }));
    const { worker, warnings, lockFile } = start({}, { ownership });
    await worker.kick();
    await tick();
    await worker.close();
    expect(ownership).toHaveBeenCalled();
    expect(fs.existsSync(lockFile)).toBe(false);
    expect(warnings).toEqual(["Another serving process owns payment settlement for this database."]);
  });
});
