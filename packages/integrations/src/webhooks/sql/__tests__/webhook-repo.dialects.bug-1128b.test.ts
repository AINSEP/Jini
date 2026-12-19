import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { SqlWebhookDeliveryRepo } from "../webhook-repo.js";
import { openWebhookKernel, TABLES } from "./support/webhook-tables.fixture.js";

let kernel: KyselyKernel<unknown>;
// Budget embedded Postgres startup separately so the test deadline still measures the reclaim.
beforeAll(async () => { kernel = await openWebhookKernel({ dialect: "postgres" }); }, 30_000);

test("BUG Q-JB04-12: a lease reclaim does not reopen a delivery settled after the due read", { timeout: 20_000 }, async () => {
  const repo = new SqlWebhookDeliveryRepo({ kernel, tables: TABLES });
  const key = { workspaceId: "ws", id: "delivery" };
  const initial = "2026-11-28T00:00:00.000Z";
  const leaseExpiry = "2026-11-28T00:01:00.000Z";
  const lease = { claimLeaseMs: 60_000 };
  try {
    await repo.enqueue({ record: { ...key, subscriptionId: "sub", eventId: "event", topic: "post.created",
      status: "pending", attempts: 0, nextAttemptAt: initial, lastResponseStatus: null, lastError: null,
      signedWithVersion: 1, createdAt: initial, deliveredAt: null, deadAt: null } });
    const [first] = await repo.claimPending({ nowIso: initial, batchSize: 1 }, lease);
    assert.equal(first?.attempts, 1);

    // Model the old worker's settlement becoming visible between the two statements
    // of the reclaim on a READ COMMITTED server. The embedded driver serializes turns.
    let outcomeBeforeReclaim = false;
    const settle = () => repo.markDelivered({ ...key, responseStatus: 204, deliveredAtIso: leaseExpiry }, { claimedAttempts: 1 });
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
        if (!outcomeBeforeReclaim && unlockedRead && Array.isArray(result) && result[0]?.id === key.id) {
          outcomeBeforeReclaim = true;
          await settle();
        }
        return result;
      },
    };
    const reclaimer = new SqlWebhookDeliveryRepo({ kernel: interleaved, tables: TABLES });
    const claims = await reclaimer.claimPending({ nowIso: leaseExpiry, batchSize: 1 }, lease);
    if (!outcomeBeforeReclaim) await settle(); // An atomic or locked claim lets the older outcome run only afterward.
    const saved = await repo.findById(key);
    assert.deepEqual({ claims: claims.map(row => row.id), status: saved?.status, attempts: saved?.attempts, deliveredAt: saved?.deliveredAt },
      outcomeBeforeReclaim
        ? { claims: [], status: "delivered", attempts: 1, deliveredAt: leaseExpiry }
        : { claims: [key.id], status: "delivering", attempts: 2, deliveredAt: null });
  } finally {
    await kernel.close();
  }
});
