import type { PaymentsMigrationKernel, PaymentsMigrationOptions, PaymentsMigrationRunner } from "../../../payments/ledger/sql/migrations/index.js";
import { commerceCatalog } from "./0000_catalog.js";
import { COMMERCE_CATALOG_MIGRATION_CHECKSUMS } from "./checksums.js";

export { COMMERCE_CATALOG_ID, COMMERCE_CATALOG_STATEMENTS } from "./0000_catalog.js";

export const COMMERCE_CATALOG_MIGRATIONS = [commerceCatalog({ checksum: COMMERCE_CATALOG_MIGRATION_CHECKSUMS["0000_catalog"] })] as const;

/**
 * Applies every pending catalog step (a rerun applies nothing). `ledgerTable` has no default: a
 * live database already records this history in the host's own table, and another name would run
 * the steps again over the existing tables.
 */
export function migrateCommerceCatalog<Kernel extends PaymentsMigrationKernel, Report>(
  required: { kernel: Kernel; runMigrations: PaymentsMigrationRunner<Kernel, Report>; ledgerTable: string },
  optional: PaymentsMigrationOptions = {},
): Promise<Report> {
  return required.runMigrations(required.kernel, COMMERCE_CATALOG_MIGRATIONS, { ...optional, ledgerTable: required.ledgerTable });
}
