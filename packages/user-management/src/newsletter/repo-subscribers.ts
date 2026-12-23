import { decodeListCursor, pageFromOverfetch, type ListPage } from "@jini-ai/core/list-page";
import type { Kysely } from "kysely";
import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import type { NewsletterConfirmationTokenRepoPort, NewsletterListRepoPort, NewsletterSubscriptionRepoPort } from "./ports.js";
import {
  type ConfirmationTokenTableViews,
  type ListTableViews,
  type NewsletterSqlRequired,
  type NewsletterSqlTables,
  type SubscriptionTableViews,
  toConfirmationTokenRecord,
  toConfirmationTokenRow,
  toListRecord,
  toListRow,
  toSubscriptionRecord,
  toSubscriptionRow,
  updatableListColumns,
  updatableSubscriptionColumns,
} from "./repo.rows.js";
import type { ConfirmationTokenRecord, NewsletterListRow, SubscriptionRow } from "./types.js";
import { newsletterSaveConflict, newsletterSaveGuard, type NewsletterSaveOptions } from "./save-guard.js";

/**
 * @file The list, subscription and confirmation-token repositories over the host's
 * `p_newsletter__*` dataModule tables: one Kysely query body for every dialect, the table names
 * passed in by the host ({@link NewsletterSqlTables}).
 */

export const DEFAULT_LIST_LIMIT = 100;

export class SqlNewsletterListRepo implements NewsletterListRepoPort {
  protected readonly kernel: StorageKernel<Kysely<unknown>, unknown>;
  protected readonly tables: Pick<NewsletterSqlTables, "lists">;
  constructor(required: NewsletterSqlRequired<"lists">, _optional: Record<string, never> = {}) {
    this.kernel = required.kernel;
    this.tables = required.tables;
  }

  async findById(required: { workspaceId: string; id: string }): Promise<NewsletterListRow | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<ListTableViews>()
        .selectFrom(this.tables.lists)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("id", "=", required.id)
        .executeTakeFirst()
    );
    return row ? toListRecord(row) : null;
  }

  async findDefault(required: { workspaceId: string }): Promise<NewsletterListRow | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<ListTableViews>()
        .selectFrom(this.tables.lists)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("is_default", "=", 1)
        .orderBy("id", "asc")
        .limit(1)
        .executeTakeFirst()
    );
    return row ? toListRecord(row) : null;
  }

  async list(required: { workspaceId: string }): Promise<NewsletterListRow[]> {
    const rows = await this.kernel.run((db) =>
      db
        .withTables<ListTableViews>()
        .selectFrom(this.tables.lists)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .orderBy("id", "asc")
        .execute()
    );
    return rows.map(toListRecord);
  }

  async save(row: NewsletterListRow, optional: NewsletterSaveOptions<NewsletterListRow> = {}): Promise<void> {
    const values = toListRow(row);
    const guard = newsletterSaveGuard({ row, options: optional });
    const saved = await this.kernel.run((db) => {
      const connection = db.withTables<ListTableViews>();
      // An expected existing row uses UPDATE so a concurrent removal cannot recreate it.
      if (optional.expected) return connection.updateTable(this.tables.lists)
        .set(updatableListColumns(values))
        .where("workspace_id", "=", row.workspaceId).where("id", "=", row.id)
        .where("status", "=", optional.expected.status).where("updated_at", "=", optional.expected.updatedAt)
        .returning("id").executeTakeFirst();
      // Postgres exposes both the stored row and excluded here; guard the stored status.
      return connection.insertInto(this.tables.lists).values(values)
        .onConflict((oc) => oc.column("id").doUpdateSet(updatableListColumns(values))
          .where(`${this.tables.lists}.status`, "in", guard.statuses))
        .returning("id").executeTakeFirst();
    });
    if (!saved) throw newsletterSaveConflict({ row, entity: "list" });
  }
}

export class SqlNewsletterSubscriptionRepo implements NewsletterSubscriptionRepoPort {
  protected readonly kernel: StorageKernel<Kysely<unknown>, unknown>;
  protected readonly tables: Pick<NewsletterSqlTables, "subscriptions">;
  constructor(required: NewsletterSqlRequired<"subscriptions">, _optional: Record<string, never> = {}) {
    this.kernel = required.kernel;
    this.tables = required.tables;
  }

  async findById(required: { workspaceId: string; id: string }): Promise<SubscriptionRow | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<SubscriptionTableViews>()
        .selectFrom(this.tables.subscriptions)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("id", "=", required.id)
        .executeTakeFirst()
    );
    return row ? toSubscriptionRecord(row) : null;
  }

  async findBySubscriberAndList(required: {
    workspaceId: string;
    listId: string;
    subscriberId: string;
  }): Promise<SubscriptionRow | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<SubscriptionTableViews>()
        .selectFrom(this.tables.subscriptions)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("list_id", "=", required.listId)
        .where("subscriber_id", "=", required.subscriberId)
        .orderBy("id", "asc")
        .limit(1)
        .executeTakeFirst()
    );
    return row ? toSubscriptionRecord(row) : null;
  }

  /** Lists one workspace/list's subscriptions by ID using a position-based cursor.
   * @throws {ToolInputError} If the cursor is malformed; storage failures propagate.
   * @complexity O(limit) returned rows in one indexed query.
   */
  async list(required: {
    workspaceId: string;
    listId: string;
  }, optional: { limit?: number; cursor?: string | null } = {}): Promise<ListPage<SubscriptionRow>> {
    const limit = Math.min(optional.limit ?? DEFAULT_LIST_LIMIT, DEFAULT_LIST_LIMIT);
    const after = optional.cursor != null ? decodeListCursor({ cursor: optional.cursor, shape: ['string'] }, { list: `newsletter-subscriptions:${required.listId}` }) : null;
    const rows = await this.kernel.run((db) => {
      let query = db
        .withTables<SubscriptionTableViews>()
        .selectFrom(this.tables.subscriptions)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("list_id", "=", required.listId);
      if (after) query = query.where("id", ">", String(after[0]));
      return query
        .orderBy("id", "asc")
        .limit(limit + 1)
        .execute();
    });
    return pageFromOverfetch({ rows: rows.map(toSubscriptionRecord), limit, positionOf: row => [row.id] }, { list: `newsletter-subscriptions:${required.listId}` });
  }

  async listSubscribed(required: { workspaceId: string; listId: string }): Promise<SubscriptionRow[]> {
    const rows = await this.kernel.run((db) =>
      db
        .withTables<SubscriptionTableViews>()
        .selectFrom(this.tables.subscriptions)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("list_id", "=", required.listId)
        .where("status", "=", "subscribed")
        .orderBy("id", "asc")
        .execute()
    );
    return rows.map(toSubscriptionRecord);
  }

  async save(row: SubscriptionRow, optional: NewsletterSaveOptions<SubscriptionRow> = {}): Promise<void> {
    const values = toSubscriptionRow(row);
    const guard = newsletterSaveGuard({ row, options: optional });
    const saved = await this.kernel.run((db) => {
      const connection = db.withTables<SubscriptionTableViews>();
      if (optional.expected) return connection.updateTable(this.tables.subscriptions)
        .set(updatableSubscriptionColumns(values))
        .where("workspace_id", "=", row.workspaceId).where("id", "=", row.id)
        .where("status", "=", optional.expected.status).where("updated_at", "=", optional.expected.updatedAt)
        .returning("id").executeTakeFirst();
      // Postgres exposes both the stored row and excluded here; guard the stored status.
      return connection.insertInto(this.tables.subscriptions).values(values)
        .onConflict((oc) => oc.column("id").doUpdateSet(updatableSubscriptionColumns(values))
          .where(`${this.tables.subscriptions}.status`, "in", guard.statuses))
        .returning("id").executeTakeFirst();
    });
    if (!saved) throw newsletterSaveConflict({ row, entity: "subscription" });
  }

  async remove(required: { workspaceId: string; id: string }): Promise<void> {
    await this.kernel.run((db) =>
      db
        .withTables<SubscriptionTableViews>()
        .deleteFrom(this.tables.subscriptions)
        .where("workspace_id", "=", required.workspaceId)
        .where("id", "=", required.id)
        .execute()
    );
  }
}

export class SqlNewsletterConfirmationTokenRepo implements NewsletterConfirmationTokenRepoPort {
  protected readonly kernel: StorageKernel<Kysely<unknown>, unknown>;
  protected readonly tables: Pick<NewsletterSqlTables, "confirmationTokens">;
  constructor(required: NewsletterSqlRequired<"confirmationTokens">, _optional: Record<string, never> = {}) {
    this.kernel = required.kernel;
    this.tables = required.tables;
  }

  async findById(required: { workspaceId: string; id: string }): Promise<ConfirmationTokenRecord | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<ConfirmationTokenTableViews>()
        .selectFrom(this.tables.confirmationTokens)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("id", "=", required.id)
        .executeTakeFirst()
    );
    return row ? toConfirmationTokenRecord(row) : null;
  }

  async findUnconsumedBySubscription(required: {
    workspaceId: string;
    subscriptionId: string;
  }): Promise<ConfirmationTokenRecord[]> {
    const rows = await this.kernel.run((db) =>
      db
        .withTables<ConfirmationTokenTableViews>()
        .selectFrom(this.tables.confirmationTokens)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("subscription_id", "=", required.subscriptionId)
        .where("consumed_at", "is", null)
        .orderBy("id", "asc")
        .execute()
    );
    return rows.map(toConfirmationTokenRecord);
  }

  async findByTokenHash(required: { workspaceId: string; tokenHash: string }): Promise<ConfirmationTokenRecord | null> {
    const row = await this.kernel.run((db) =>
      db
        .withTables<ConfirmationTokenTableViews>()
        .selectFrom(this.tables.confirmationTokens)
        .selectAll()
        .where("workspace_id", "=", required.workspaceId)
        .where("token_hash", "=", required.tokenHash)
        .orderBy("id", "asc")
        .limit(1)
        .executeTakeFirst()
    );
    return row ? toConfirmationTokenRecord(row) : null;
  }

  /** Upsert by id; a re-save only ever moves `consumed_at` (the rest of a token is immutable). */
  async save(row: ConfirmationTokenRecord): Promise<void> {
    const values = toConfirmationTokenRow(row);
    await this.kernel.run((db) =>
      db
        .withTables<ConfirmationTokenTableViews>()
        .insertInto(this.tables.confirmationTokens)
        .values(values)
        .onConflict((oc) => oc.column("id").doUpdateSet({ consumed_at: values.consumed_at }))
        .execute()
    );
  }
}
