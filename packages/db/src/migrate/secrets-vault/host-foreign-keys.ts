import { sql } from "kysely";
import { sqliteSchemaObjects } from "../../kernel/sqlite/sqlite-only.js";
import type { KyselyKernel } from "../../kernel/port.js";

/** Trusted host schema names. Both bindings use the host's chosen delete policy. */
export interface SecretsVaultForeignKey {
  readonly column: "workspace_id" | "principal_id";
  readonly targetTable: string;
  readonly targetColumn: string;
  readonly onDelete: "cascade" | "restrict" | "no action";
}

function quotedIdentifier(identifier: string): string {
  if (identifier.length === 0 || identifier.includes("\0")) throw new TypeError("Invalid foreign key identifier");
  return `"${identifier.replaceAll('"', '""')}"`;
}

function constraint({ column, targetTable, targetColumn, onDelete }: SecretsVaultForeignKey): string {
  // Parameters cannot appear in schema definitions. Quote identifiers and restrict all SQL keywords.
  if (!["workspace_id", "principal_id"].includes(column) || !["cascade", "restrict", "no action"].includes(onDelete)) {
    throw new TypeError("Invalid vault foreign key");
  }
  return `FOREIGN KEY (${quotedIdentifier(column)}) REFERENCES ${quotedIdentifier(targetTable)} (${quotedIdentifier(targetColumn)}) ON DELETE ${onDelete}`;
}

/** Only used while creating a fresh, empty vault in the migration's transaction. */
export async function bindNewVaultForeignKeys(kernel: KyselyKernel<unknown>, keys: readonly SecretsVaultForeignKey[]): Promise<void> {
  const constraints = keys.map(constraint);
  if (constraints.length === 0) return;
  if (kernel.dialect !== "sqlite") {
    for (const entry of constraints) await kernel.execute(sql.raw(`ALTER TABLE secrets_vault ADD ${entry}`));
    return;
  }
  // SQLite cannot add table constraints. The new table is still empty and has no dependents.
  const objects = (await sqliteSchemaObjects({ kernel })).filter(({ tbl_name }) => tbl_name === "secrets_vault");
  const ddl = objects.find(({ type }) => type === "table")?.sql;
  if (!ddl?.endsWith(")")) throw new Error("Cannot read the newly created vault schema");
  await kernel.execute(sql`DROP TABLE secrets_vault`);
  await kernel.execute(sql.raw(`${ddl.slice(0, -1)}, ${constraints.join(", ")})`));
  for (const object of objects) {
    // SQLite synthesizes indexes for table constraints while recreating the table.
    if (object.type === "index" && object.sql !== null) await kernel.execute(sql.raw(object.sql));
  }
}
