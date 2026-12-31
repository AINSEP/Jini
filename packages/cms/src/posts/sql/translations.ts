import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import type { Kysely } from "kysely";
import type { ContentTranslation } from "../../seo/content-locales.js";

type Kernel = StorageKernel<Kysely<unknown>, unknown>;
type Scope = { workspaceId: string; groupId: string };
type Tables = { content_translations: {
  workspace_id: string; group_id: string; item_id: string; locale: string; status: ContentTranslation["status"];
} };

/** Optional, additive migration. No posts are copied or given a default language. */
export function migrateTranslations(kernel: Kernel) {
  return kernel.run(db => db.schema.createTable("content_translations").ifNotExists()
    .addColumn("workspace_id", "text", col => col.notNull())
    .addColumn("group_id", "text", col => col.notNull())
    .addColumn("item_id", "text", col => col.notNull())
    .addColumn("locale", "text", col => col.notNull())
    .addColumn("status", "text", col => col.notNull())
    .addPrimaryKeyConstraint("translation_locale", ["workspace_id", "group_id", "locale"])
    .addUniqueConstraint("translation_item", ["workspace_id", "item_id"])
    .execute());
}

export function translationStore(kernel: Kernel) {
  return {
    async link(input: Scope & ContentTranslation) {
      const locale = Intl.getCanonicalLocales(input.locale)[0]!;
      if (!["draft", "published", "outdated"].includes(input.status)) throw new Error("Invalid translation status");
      await kernel.run(db => db.withTables<Tables>().insertInto("content_translations")
        .values({ workspace_id: input.workspaceId, group_id: input.groupId, item_id: input.itemId, locale, status: input.status })
        .onConflict(conflict => conflict.columns(["workspace_id", "item_id"]).doUpdateSet({
          group_id: input.groupId, locale, status: input.status,
        })).execute());
    },
    list({ workspaceId, groupId }: Scope): Promise<ContentTranslation[]> {
      return kernel.run(db => db.withTables<Tables>().selectFrom("content_translations")
        .select(["item_id as itemId", "locale", "status"]).where("workspace_id", "=", workspaceId)
        .where("group_id", "=", groupId).orderBy("locale").execute());
    },
    async unlink({ workspaceId, itemId }: { workspaceId: string; itemId: string }) {
      await kernel.run(db => db.withTables<Tables>().deleteFrom("content_translations")
        .where("workspace_id", "=", workspaceId).where("item_id", "=", itemId).execute());
    },
  };
}
