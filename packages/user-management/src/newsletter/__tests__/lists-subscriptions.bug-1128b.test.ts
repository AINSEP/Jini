import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { archiveList, saveList, type ListsDeps } from "../lists.js";
import type { NewsletterListRepoPort } from "../ports.js";
import { SqlNewsletterListRepo, SqlNewsletterSubscriptionRepo } from "../repo-subscribers.js";
import type { NewsletterListRow, SubscriptionRow } from "../types.js";
import type { TestSqliteKernel } from "../../server/sql/__tests__/support/sqlite-kernel.js";
import { NEWSLETTER_TABLES, newsletterDb } from "./newsletter-sqlite.js";

/**
 * @file Lost updates in the newsletter list and subscription SQL adapters. Every writer
 * (`saveList`, `archiveList`, `unsubscribeSubscription`, `consumeConfirmationToken`) reads the row
 * with no lock and saves `{ ...existing, <its change> }`; the upsert rewrites every mutable column
 * with no compare predicate, so the later writer restores the earlier writer's stale columns.
 */
let db: TestSqliteKernel;
beforeEach(async () => { db = await newsletterDb(); });
afterEach(async () => { await db.close(); });

const list = (over: Partial<NewsletterListRow> = {}): NewsletterListRow => ({
  id: "l1", workspaceId: "w1", name: "News", slug: "news", isDefault: false, status: "active", createdAt: "t0", updatedAt: "t0", ...over,
});
const sub = (over: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
  id: "s1", workspaceId: "w1", listId: "l1", subscriberId: "p1", status: "pending", source: "admin",
  consentRevisionIdAtSubscribe: null, subscribedAt: null, unsubscribedAt: null, createdAt: "t0", updatedAt: "t0", ...over,
});

/** The real repo, with `findById` held after its read until `release` — only the scheduling is controlled. */
function heldAfterRead(real: NewsletterListRepoPort, _optional: Record<string, never> = {}) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let read = () => {};
  const readDone = new Promise<void>((resolve) => { read = resolve; });
  const repo: NewsletterListRepoPort = {
    findById: async (args) => { const row = await real.findById(args); read(); await gate; return row; },
    findDefault: (args) => real.findDefault(args),
    list: (args) => real.list(args),
    save: (row) => real.save(row),
  };
  return { repo, release, readDone };
}

describe("newsletter list / subscription saves from a stale read", () => {
  it("BUG Q-JB03-3: a rename that read the list before an archive silently un-archives it", async () => {
    const real = new SqlNewsletterListRepo({ kernel: db.kernel, tables: NEWSLETTER_TABLES });
    await real.save(list());
    const held = heldAfterRead(real);
    const base = { clock: { nowIso: () => "t1" }, ids: { newId: () => "x" } };
    const renameDeps: ListsDeps = { ...base, listRepo: held.repo };
    const archiveDeps: ListsDeps = { ...base, listRepo: real };

    const rename = saveList({ deps: renameDeps, input: { workspaceId: "w1", id: "l1", name: "Weekly", slug: "weekly" } });
    await held.readDone;
    await archiveList({ deps: archiveDeps, input: { workspaceId: "w1", id: "l1" } });
    held.release();
    await rename.catch(() => undefined);

    expect(await real.findById({ workspaceId: "w1", id: "l1" })).toMatchObject({ status: "archived" });
  });

  it("BUG Q-JB03-4: a confirmation built from a pre-unsubscribe read re-subscribes the subscriber", async () => {
    const repo = new SqlNewsletterSubscriptionRepo({ kernel: db.kernel, tables: NEWSLETTER_TABLES });
    await repo.save(sub());
    // consumeConfirmationToken reads the pending row, then awaits the consent capability ...
    const confirmRead = await repo.findById({ workspaceId: "w1", id: "s1" });
    // ... meanwhile unsubscribeSubscription reads and writes the opt-out.
    const unsubRead = await repo.findById({ workspaceId: "w1", id: "s1" });
    if (!confirmRead || !unsubRead) throw new Error("seed row missing");
    await repo.save({ ...unsubRead, status: "unsubscribed", unsubscribedAt: "t1", updatedAt: "t1" });
    await repo.save({ ...confirmRead, status: "subscribed", subscribedAt: "t2", updatedAt: "t2" }).catch(() => undefined);

    expect(await repo.findById({ workspaceId: "w1", id: "s1" })).toMatchObject({ status: "unsubscribed" });
  });
});
