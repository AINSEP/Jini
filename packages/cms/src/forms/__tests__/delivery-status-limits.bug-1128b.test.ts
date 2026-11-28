import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { SqlOutboxAdapter, outboxEventValues } from "@jini-ai/db/events";
import { sql } from "kysely";
import { test } from "vitest";
import { FORM_DELIVERY_EVENT } from "../delivery/types.js";
import { SqlFormDeliveryRepo } from "../sql/form-delivery-repo.js";

test("BUG Q-JB04-4: scrubbing answers preserves delivery completed after the purge read", { timeout: 20_000 }, async () => {
  const kernel = openPgliteKernel<unknown>({ PGlite });
  const tables = { plans: "plans", jobs: "jobs", outboxEvents: "outbox" };
  const stamp = "2026-11-28T00:00:00.000Z";
  const identity = { workspaceId: "ws", formId: "form", submissionId: "submission" };
  const outbox = new SqlOutboxAdapter({ kernel, tables, claimLeaseMs: 60_000 });
  const repo = new SqlFormDeliveryRepo({ kernel, tables, outboxRow: outboxEventValues });
  try {
    await kernel.execute(sql`CREATE TABLE plans (workspace_id text, submission_id text, form_id text, PRIMARY KEY (workspace_id, submission_id))`);
    await kernel.execute(sql`CREATE TABLE jobs (job_id text PRIMARY KEY, workspace_id text, submission_id text, binding_id text, adapter_id text)`);
    await kernel.execute(sql`CREATE TABLE outbox (id text PRIMARY KEY, workspace_id text, event_json text, status text, attempts integer, next_attempt_at text, last_error text, created_at text)`);
    await repo.once({ ...identity, build: async () => ({ ...identity, jobs: [{
      id: "job", name: FORM_DELIVERY_EVENT, workspaceId: "ws", aggregateId: "submission", occurredAt: stamp,
      payload: {
        binding: { bindingId: "binding", adapterId: "adapter", connectionRef: "connection", enabled: true, config: {} },
        idempotencyKey: "delivery",
        snapshot: { form: { slug: "contact", fields: [] }, submission: { id: "submission", answers: { note: "answer" }, submittedAt: stamp } },
      },
    }] }) });
    assert.deepEqual((await outbox.claimPending({ batchSize: 1, nowIso: stamp })).map(row => row.status), ["processing"]);

    // Apply a real worker outcome after the query captured its snapshot, modeling
    // the intervening commit that Postgres READ COMMITTED permits.
    let outcomeBeforePurge = false;
    const settle = () => outbox.markDelivered({ id: "job" });
    const interleaved: KyselyKernel<unknown> = {
      ...kernel,
      run: async (fn) => {
        let unlockedRead = false;
        const result = await kernel.run(db => fn(db.withPlugin({
          transformQuery({ node, queryId }) {
            if (node.kind === "SelectQueryNode") {
              const { sql } = db.getExecutor().compileQuery(node, queryId);
              unlockedRead = !/\bfor (?:no key )?update\b/i.test(sql);
            }
            return node;
          },
          async transformResult({ result }) { return result; },
        })));
        if (!outcomeBeforePurge && unlockedRead && Array.isArray(result) && result[0]?.status === "processing") {
          outcomeBeforePurge = true;
          await settle();
        }
        return result;
      },
    };
    const purgeRepo = new SqlFormDeliveryRepo({ kernel: interleaved, tables, outboxRow: outboxEventValues });
    await kernel.transaction(() => purgeRepo.scrubPurged({ workspaceId: "ws", purged: { submissionId: "submission" } }));
    if (!outcomeBeforePurge) await settle(); // A locked or atomic purge preempts the outcome instead.

    const [row] = await kernel.query<{ status: string; last_error: string | null; event_json: string }>(
      sql`SELECT status, last_error, event_json FROM outbox WHERE id = 'job'`);
    assert.deepEqual({ status: row?.status, error: row?.last_error, answers: JSON.parse(row!.event_json).payload.snapshot.submission.answers },
      outcomeBeforePurge ? { status: "delivered", error: null, answers: {} } : { status: "failed", error: "delivery-failed", answers: {} });
  } finally {
    await kernel.close();
  }
});
