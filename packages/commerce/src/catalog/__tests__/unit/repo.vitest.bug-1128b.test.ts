import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import type { CommerceDatabase } from "../../sql/database.js";
import { commercePriceRepoFor } from "../../sql/repo.js";
import type { CommercePriceRecord } from "../../types.js";

test("BUG Q-JB02-14: replaying an old active price leaves it archived after replacement", async () => {
  const kernel = openMemorySqliteKernel<CommerceDatabase>({ open: (path, options) => new Database(path, options) });
  try {
    await kernel.run((db) => sql`CREATE TABLE commerce_prices (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, product_id TEXT NOT NULL,
      unit_amount_cents INTEGER NOT NULL, compare_at_amount_cents INTEGER, currency TEXT NOT NULL,
      billing_interval TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, version INTEGER NOT NULL)`.execute(db));
    const prices = commercePriceRepoFor({ kernel });
    const key = { workspaceId: "site", productId: "notebook" };
    const old: CommercePriceRecord = {
      ...key, id: "old-price", unitAmount: { minorUnits: 900, currency: "USD" },
      status: "active", createdAt: "2026-11-27T00:00:00.000Z", version: 1,
    };
    const replacement: CommercePriceRecord = {
      ...old, id: "replacement", unitAmount: { minorUnits: 1200, currency: "USD" }, createdAt: "2026-11-28T00:00:00.000Z",
    };
    await prices.save(old);
    await prices.save(replacement);
    expect(await prices.findById({ workspaceId: key.workspaceId, id: old.id })).toMatchObject({ status: "archived" });

    await Promise.allSettled([prices.save(old)]);

    const saved = await prices.listByProduct(key);
    expect(saved.filter((price) => price.status === "active").map((price) => price.id)).toStrictEqual(["replacement"]);
    expect(saved.find((price) => price.id === "old-price")).toMatchObject({ status: "archived", unitAmount: { minorUnits: 900, currency: "USD" } });
    expect(saved.find((price) => price.id === "replacement")).toMatchObject({ status: "active", unitAmount: { minorUnits: 1200, currency: "USD" } });
  } finally {
    await kernel.close();
  }
});
