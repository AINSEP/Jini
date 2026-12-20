import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "../../kernel/port.js";
import { up } from "./0000_secrets_vault_schema.js";

import { tableExists } from "../../kernel/dialect.js";
import { bindNewVaultForeignKeys, type SecretsVaultForeignKey } from "./host-foreign-keys.js";
/** Run with db/migrate and a dedicated host-selected ledger before opening the vault repo. */
export const secretsVaultMigrations = [{
  id: "0000_secrets_vault_schema",
  checksum: "57a9ed281d301c958d2929147a8212753edbe4a7fac05aa76e0c914168557ee6",
  up,
}] as const satisfies readonly MigrationStep<KyselyKernel<unknown>>[];

/** Supply host-owned foreign keys when installing a fresh vault. Existing vaults keep their
 * constraints and ledger. Use a host migration to add constraints to a deployed schema.
 */
export function createSecretsVaultMigrations({ foreignKeys }: { readonly foreignKeys: readonly SecretsVaultForeignKey[] }) {
  const keys = foreignKeys.map(key => ({ ...key }));
  return [{
    ...secretsVaultMigrations[0],
    async up(kernel: KyselyKernel<unknown>) {
      const existing = await tableExists({ kernel, table: "secrets_vault" });
      await up(kernel);
      // Existing vaults may have host constraints or inbound references. Only customize fresh DDL.
      if (!existing) await bindNewVaultForeignKeys(kernel, keys);
    },
  }] as const satisfies readonly MigrationStep<KyselyKernel<unknown>>[];
}
