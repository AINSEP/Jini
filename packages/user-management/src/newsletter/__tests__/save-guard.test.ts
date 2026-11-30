import { expect, test } from "vitest";
import { NewsletterConflictError } from "../errors.js";
import type { NewsletterListRepoPort, NewsletterSubscriptionRepoPort } from "../ports.js";
import { InMemoryNewsletterListRepo, InMemoryNewsletterSubscriptionRepo } from "../repo.memory.js";
import { SqlNewsletterListRepo, SqlNewsletterSubscriptionRepo } from "../repo-subscribers.js";
import type { NewsletterListRow, SubscriptionRow } from "../types.js";
import { NEWSLETTER_TABLES, newsletterDb } from "./newsletter-sqlite.js";

const adapters = [{ adapter: "memory" }, { adapter: "sqlite" }] as const;
type Adapter = typeof adapters[number]["adapter"];
const list: NewsletterListRow = { id: "l1", workspaceId: "w1", name: "News", slug: "news",
  isDefault: false, status: "active", createdAt: "t0", updatedAt: "t0" };
const subscription: SubscriptionRow = { id: "s1", workspaceId: "w1", listId: "l1", subscriberId: "p1",
  status: "pending", source: "admin", consentRevisionIdAtSubscribe: null, subscribedAt: null,
  unsubscribedAt: null, createdAt: "t0", updatedAt: "t0" };

async function createRepos({ adapter }: { adapter: Adapter }): Promise<{
  lists: NewsletterListRepoPort; subscriptions: NewsletterSubscriptionRepoPort; close(): Promise<void>;
}> {
  if (adapter === "memory") return { lists: new InMemoryNewsletterListRepo(),
    subscriptions: new InMemoryNewsletterSubscriptionRepo(), close: async () => {} };
  const db = await newsletterDb();
  const required = { kernel: db.kernel, tables: NEWSLETTER_TABLES };
  return { lists: new SqlNewsletterListRepo(required), subscriptions: new SqlNewsletterSubscriptionRepo(required),
    close: () => db.close() };
}

test.each(adapters)("$adapter: archive wins over stale rename even within one clock tick", async ({ adapter }) => {
  const repos = await createRepos({ adapter });
  try {
    await repos.lists.save(list);
    const before = await repos.lists.findById(list);
    if (!before) throw new Error("The seeded list was not found.");
    const archived: NewsletterListRow = { ...before, status: "archived" };
    await repos.lists.save(archived, { expected: before });
    const renamed = { ...before, name: "Weekly", updatedAt: "t1" };
    await expect(repos.lists.save(renamed, { expected: before })).rejects.toThrow(NewsletterConflictError);
    await expect(repos.lists.save(renamed)).rejects.toThrow(NewsletterConflictError);
    expect(await repos.lists.findById(list)).toStrictEqual(archived);
  } finally { await repos.close(); }
});

test.each(adapters)("$adapter: opt-out defeats stale confirmation; a fresh confirmation can re-subscribe", async ({ adapter }) => {
  const repos = await createRepos({ adapter });
  try {
    const repo = repos.subscriptions;
    await repo.save(subscription);
    const before = await repo.findById(subscription);
    if (!before) throw new Error("The seeded subscription was not found.");
    const optedOut: SubscriptionRow = { ...before, status: "unsubscribed", unsubscribedAt: "t1", updatedAt: "t1" };
    await repo.save(optedOut, { expected: before });
    const stale: SubscriptionRow = { ...before, status: "subscribed", subscribedAt: "t2", updatedAt: "t2" };
    await expect(repo.save(stale, { expected: before })).rejects.toThrow(NewsletterConflictError);
    await expect(repo.save(stale)).rejects.toThrow(NewsletterConflictError);
    expect(await repo.findById(subscription)).toStrictEqual(optedOut);
    const fresh = await repo.findById(subscription);
    if (!fresh) throw new Error("The subscription was not found.");
    const confirmed: SubscriptionRow = { ...fresh, status: "subscribed", subscribedAt: "t3",
      consentRevisionIdAtSubscribe: "new-consent", updatedAt: "t3" };
    await repo.save(confirmed, { expected: fresh });
    expect(await repo.findById(subscription)).toStrictEqual(confirmed);
  } finally { await repos.close(); }
});

test.each(adapters)("$adapter: a newer timestamp rejects a stale save within the same status", async ({ adapter }) => {
  const repos = await createRepos({ adapter });
  try {
    await repos.lists.save(list);
    const updated = { ...list, name: "Current", updatedAt: "t1" };
    await repos.lists.save(updated, { expected: list });
    await expect(repos.lists.save({ ...list, name: "Old", updatedAt: "t2" }, { expected: list }))
      .rejects.toThrow(NewsletterConflictError);
    expect(await repos.lists.findById(list)).toStrictEqual(updated);
    await repos.subscriptions.save(subscription);
    const changed = { ...subscription, updatedAt: "t1" };
    await repos.subscriptions.save(changed, { expected: subscription });
    await expect(repos.subscriptions.save({ ...subscription, updatedAt: "t2" }, { expected: subscription }))
      .rejects.toThrow(NewsletterConflictError);
    expect(await repos.subscriptions.findById(subscription)).toStrictEqual(changed);
  } finally { await repos.close(); }
});

test.each(adapters)("$adapter: an expected save cannot recreate a removed subscription", async ({ adapter }) => {
  const repos = await createRepos({ adapter });
  try {
    const repo = repos.subscriptions;
    await repo.save(subscription);
    const before = await repo.findById(subscription);
    if (!before) throw new Error("The seeded subscription was not found.");
    await repo.remove(subscription);
    await expect(repo.save({ ...before, status: "subscribed" }, { expected: before }))
      .rejects.toThrow(NewsletterConflictError);
    expect(await repo.findById(subscription)).toBeNull();
  } finally { await repos.close(); }
});
