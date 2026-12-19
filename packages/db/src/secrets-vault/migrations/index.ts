import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "../../kernel/port.js";
import { up } from "./0000_secrets_vault_schema.js";

/** Run with db/migrate and a dedicated host-selected ledger before opening the vault repo. */
export const secretsVaultMigrations = [{
  id: "0000_secrets_vault_schema",
  checksum: "57a9ed281d301c958d2929147a8212753edbe4a7fac05aa76e0c914168557ee6",
  up,
}] as const satisfies readonly MigrationStep<KyselyKernel<unknown>>[];
