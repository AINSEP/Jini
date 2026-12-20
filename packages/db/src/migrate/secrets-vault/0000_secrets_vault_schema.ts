import { sql } from "kysely";
import type { KyselyKernel } from "../../kernel/port.js";
import { executeDdl, tableExists } from "../../kernel/dialect.js";
import { sqliteSchemaObjects, sqliteTableInfo } from "../../kernel/sqlite/sqlite-only.js";

async function createVault(kernel: KyselyKernel<unknown>): Promise<void> {
  const sqlite = kernel.dialect === "sqlite";
  const group = "workspace_id, kind, owner_key, (principal_id IS NULL), coalesce(principal_id, ''), (provider IS NULL), coalesce(provider, '')";
  await executeDdl({ kernel, ddl: `
    CREATE TABLE secrets_vault (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, owner_key TEXT NOT NULL,
      principal_id TEXT, binding TEXT, provider TEXT, label TEXT NOT NULL,
      is_default ${sqlite ? "INTEGER NOT NULL CHECK (is_default IN (0, 1))" : "BOOLEAN NOT NULL"},
      revision INTEGER NOT NULL CHECK (revision > 0),
      sealed_key_id TEXT, sealed_ciphertext TEXT, sealed_nonce TEXT, sealed_alg TEXT,
      last4 TEXT, token_length INTEGER CHECK (token_length IS NULL OR token_length >= 0),
      meta ${sqlite ? "TEXT NOT NULL CHECK (json_valid(meta))" : "JSONB NOT NULL"},
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, id),
      CHECK ((sealed_key_id IS NULL AND sealed_ciphertext IS NULL AND sealed_nonce IS NULL AND sealed_alg IS NULL)
        OR (sealed_key_id IS NOT NULL AND sealed_ciphertext IS NOT NULL AND sealed_nonce IS NOT NULL AND sealed_alg IS NOT NULL))
    );
    CREATE UNIQUE INDEX secrets_vault_default ON secrets_vault (${group})
      WHERE is_default = ${sqlite ? "1" : "true"};
    CREATE UNIQUE INDEX secrets_vault_label ON secrets_vault (${group}, label);
    CREATE INDEX secrets_vault_lookup ON secrets_vault
      (workspace_id, kind, owner_key, principal_id, provider, is_default);
    CREATE INDEX secrets_vault_promotion ON secrets_vault
      (workspace_id, kind, owner_key, principal_id, provider, updated_at DESC, id COLLATE ${sqlite ? "BINARY" : '"C"'} DESC);
  ` });
}

// The old standalone SQLite schema used an inline CHECK with a comma-separated list of SQL strings.
const legacyProviderCheck = /([,(]\s*"?provider"?\s+TEXT(?:\s+NOT\s+NULL)?)\s+(?:CONSTRAINT\s+\w+\s+)?CHECK\s*\(\s*"?provider"?\s+IN\s*\(\s*'[a-z0-9_-]+'(?:\s*,\s*'[a-z0-9_-]+')*\s*\)\s*\)/i;

async function renameRebuiltVault(kernel: KyselyKernel<unknown>): Promise<void> {
  try {
    await kernel.execute(sql`ALTER TABLE secrets_vault_next RENAME TO secrets_vault`);
  } catch (cause) {
    // SQLite validates views between dropping the old table and completing the rename.
    if (!(cause instanceof Error)) throw cause;
    const view = /error in view (.+?): no such table: (?:main\.)?secrets_vault\b/is.exec(cause.message)?.[1];
    if (!view) throw cause;
    throw new Error(
      `Cannot rebuild secrets_vault because view "${view}" references it. Drop the view before retrying the migration and recreate it afterward.`,
      { cause },
    );
  }
}

async function rebuildVault(kernel: KyselyKernel<unknown>, original: string): Promise<void> {
  // DROP TABLE can cascade into child tables even when constraints are deferred.
  const references = await kernel.query(sql`SELECT 1 FROM sqlite_schema AS entry, pragma_foreign_key_list(entry.name) AS fk
    WHERE entry.type = 'table' AND fk."table" = 'secrets_vault' COLLATE NOCASE LIMIT 1`);
  if (references.length) throw new Error("Cannot rebuild secrets_vault with inbound foreign keys");

  const rebuilt = original.replace(legacyProviderCheck, "$1")
    .replace(/^CREATE TABLE (?:"secrets_vault"|secrets_vault)(?=\s*\()/i, "CREATE TABLE secrets_vault_next");
  if (!rebuilt.startsWith("CREATE TABLE secrets_vault_next")) throw new Error("Unrecognized secrets_vault table definition");
  const columns = (await sqliteTableInfo({ kernel, table: "secrets_vault" }))!.map(({ name }) => sql.ref(name));
  const fields = sql.join(columns);
  await kernel.execute(sql.raw(rebuilt));
  await kernel.execute(sql`INSERT INTO secrets_vault_next (${fields}) SELECT ${fields} FROM secrets_vault`);
  await kernel.execute(sql`DROP TABLE secrets_vault`);
  await renameRebuiltVault(kernel);
}

async function removeLegacyProviderCheck(kernel: KyselyKernel<unknown>): Promise<void> {
  const objects = await sqliteSchemaObjects({ kernel });
  const original = objects.find(({ type, name }) => type === "table" && name === "secrets_vault")?.sql;
  if (!original || !legacyProviderCheck.test(original)) return;

  await rebuildVault(kernel, original);
  for (const object of objects) {
    if (object.tbl_name === "secrets_vault" && (object.type === "index" || object.type === "trigger") && object.sql !== null) {
      await kernel.execute(sql.raw(object.sql));
    }
  }
}

/** The migrate runner supplies the transaction and commits the schema and ledger together. */
export async function up(kernel: KyselyKernel<unknown>): Promise<void> {
  if (!await tableExists({ kernel, table: "secrets_vault" })) {
    await createVault(kernel);
  } else if (kernel.dialect === "sqlite") {
    await removeLegacyProviderCheck(kernel);
  }
}
