import { expect, test } from "vitest";
import { SqlNewsletterListRepo, SqlNewsletterSubscriptionRepo } from "../repo-subscribers.js";
import { createSqlHarness } from "./sql-harness.js";

// PostgreSQL exposes excluded.status alongside the target row in an upsert's WHERE clause.
test("list upserts guard the stored table status in Postgres", async () => {
  const db = createSqlHarness({}, { dialect: "postgres" });
  db.queue.push([{ id: "list" }]);
  const repo = new SqlNewsletterListRepo({ kernel: db.kernel, tables: { lists: "host_lists" } });
  await repo.save({ workspaceId: "ws", id: "list", name: "News", slug: "news", isDefault: false,
    status: "active", createdAt: "t0", updatedAt: "t1" });
  expect(db.statements).toHaveLength(1);
  expect(db.statements[0]!.sql).toContain('on conflict ("id") do update set');
  expect(db.statements[0]!.sql).toContain('where "host_lists"."status" in (');
  expect(db.statements[0]!.parameters.at(-1)).toBe("active");
});

test("subscription upserts guard the stored table status in Postgres", async () => {
  const db = createSqlHarness({}, { dialect: "postgres" });
  db.queue.push([{ id: "sub" }]);
  const repo = new SqlNewsletterSubscriptionRepo({ kernel: db.kernel, tables: { subscriptions: "host_subs" } });
  await repo.save({ workspaceId: "ws", id: "sub", listId: "list", subscriberId: "person", status: "subscribed",
    source: "admin", consentRevisionIdAtSubscribe: null, subscribedAt: "t0", unsubscribedAt: null, createdAt: "t0", updatedAt: "t1" });
  expect(db.statements).toHaveLength(1);
  expect(db.statements[0]!.sql).toContain('on conflict ("id") do update set');
  expect(db.statements[0]!.sql).toContain('where "host_subs"."status" in (');
  expect(db.statements[0]!.parameters).toContain("subscribed");
});
