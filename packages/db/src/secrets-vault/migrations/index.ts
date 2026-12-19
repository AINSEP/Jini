import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "../../kernel/port.js";
import { up } from "./0000_secrets_vault_schema.js";

/** Run with db/migrate and a dedicated host-selected ledger before opening the vault repo. */
export const secretsVaultMigrations = [{
  id: "0000_secrets_vault_schema",
  checksum: "e529227a29898e45b38cb16bd78066e82170c2bdf68b9dba6955386e73976745",
  up,
}] as const satisfies readonly MigrationStep<KyselyKernel<unknown>>[];
