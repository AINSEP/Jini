import type { Kysely } from "kysely";
import type { StorageKernel } from "@jini-ai/core/contracts/storage";
import type { FormsTables, FormSubmissionDatabase } from "./tables.js";
import type { SubmissionIpRetentionPort } from "../submission-ip-retention.js";

/** What the retention adapter needs from its host's database toolkit; the host binds it (dialect catalogs differ). */
export type ColumnCatalogPort = (required: { table: string }) => Promise<readonly { readonly name: string; readonly notNull: boolean }[]>;

/** Site-owned schema adapter; no retention policy or timer lives here. */
export function createSubmissionIpRetentionRepo<DB>(
  { kernel: suppliedKernel, tables, columns }: { kernel: StorageKernel<Kysely<DB>, DB>; tables: FormsTables; columns: ColumnCatalogPort },
  _optional: Record<string, never> = {},
): SubmissionIpRetentionPort {
  const kernel = suppliedKernel as unknown as StorageKernel<Kysely<FormSubmissionDatabase>, FormSubmissionDatabase>;
  let nullableConfirmed = false;
  return {
    async clearExpiredIps({ submittedBeforeOrAt }, { limit = 500 } = {}) {
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("submission IP batch limit must be positive");
      if (!nullableConfirmed) {
        // A database not yet at migration 0006 still has NOT NULL source_ip. Fail before
        // writing while that old schema is present; a failed probe is retried on the next pass.
        // The host's catalog port spells the dialect-specific lookup (SQLite table_info,
        // Postgres information_schema), so this adapter stays dialect-neutral.
        const catalog = await columns({ table: tables.submissions });
        nullableConfirmed = catalog.some(column => column.name === "source_ip" && !column.notNull);
        if (!nullableConfirmed) throw new Error("submission IP retention requires the nullable source_ip migration (0006)");
      }
      // Single statement, with the predicate repeated on the write: another process may have
      // cleared a selected row already. NULL→NULL is excluded from the count. No read/modify/
      // save of data_json, no Trash filter, and no lease/outbox event to race or retain the IP.
      const result = await kernel.run(db => db.updateTable(tables.submissions)
        .set({ source_ip: null })
        .where("source_ip", "is not", null)
        .where("submitted_at", "<=", submittedBeforeOrAt)
        .where("id", "in", db.selectFrom(tables.submissions)
          .select("id")
          .where("source_ip", "is not", null)
          .where("submitted_at", "<=", submittedBeforeOrAt)
          .orderBy("submitted_at").orderBy("id").limit(limit))
        .executeTakeFirst());
      return Number(result.numUpdatedRows);
    },
  };
}
