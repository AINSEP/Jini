import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { openSqlite } from "../../__tests__/helpers.js";
import { openPgliteKernel } from "../../kernel/pglite/index.js";
import { openMemorySqliteKernel } from "../../kernel/sqlite/index.js";
import type { KyselyKernel } from "../../kernel/port.js";
import { runMigrations, sourceChecksum } from "../../migrate/index.js";
import { createSecretsVaultMigrations, secretsVaultMigrations, SqlSecretsVaultRepo, type SecretsVaultDatabase } from "../index.js";

const ledger = { ledgerTable: "vault_migrations" };
const migrationId = "0000_secrets_vault_schema";
const timestamp = "2026-12-18T00:00:00.000Z";
const record = {
  workspaceId: "ws", id: "new", kind: "personal-execution", ownerKey: "local", principalId: "person",
  binding: null, provider: "new_provider", label: "New", revision: 1,
  sealed: { keyId: "key", ciphertext: "ciphertext", nonce: "nonce", alg: "aes-256-gcm" },
  last4: null, tokenLength: null, meta: {}, createdAt: timestamp, updatedAt: timestamp,
} as const;

async function seedLegacy(kernel: KyselyKernel<SecretsVaultDatabase>) {
  await kernel.execute(sql`CREATE TABLE secrets_vault (
    workspace_id TEXT NOT NULL, id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind = 'personal-execution'),
    owner_key TEXT NOT NULL CHECK(owner_key = 'local'), principal_id TEXT NOT NULL,
    binding TEXT, provider TEXT NOT NULL CHECK(provider IN ('openai','legacy--vendor')),
    label TEXT NOT NULL, is_default INTEGER NOT NULL CHECK(is_default IN (0,1)),
    revision INTEGER NOT NULL CHECK(revision > 0), sealed_key_id TEXT NOT NULL,
    sealed_ciphertext TEXT NOT NULL, sealed_nonce TEXT NOT NULL, sealed_alg TEXT NOT NULL,
    last4 TEXT, token_length INTEGER CHECK(token_length IS NULL OR token_length >= 0),
    meta TEXT NOT NULL CHECK(json_valid(meta)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,kind,principal_id)
  )`);
  await kernel.execute(sql`CREATE INDEX legacy_vault_lookup ON secrets_vault (principal_id, provider)`);
  await kernel.execute(sql`INSERT INTO secrets_vault VALUES
    ('ws', 'old', 'personal-execution', 'local', 'p1', 'scope', 'openai', 'Primary', 1, 17,
      'key1', 'cipher1', 'nonce1', 'aes-256-gcm', 'abcd', 18, '{"baseUrl":"https://example.test"}', 'created', 'updated'),
    ('ws', 'legacy', 'personal-execution', 'local', 'p2', NULL, 'legacy--vendor', 'Backup', 0, 3,
      'key2', 'cipher2', 'nonce2', 'aes-256-gcm', NULL, NULL, '{}', 'created2', 'updated2')`);
}

it("pins the forward migration source", () => {
  const text = readFileSync(new URL("../../migrate/secrets-vault/0000_secrets_vault_schema.ts", import.meta.url), "utf8");
  expect(sourceChecksum({ text })).toBe(secretsVaultMigrations[0].checksum);
});

it("removes only the fixed provider check and preserves every legacy row", async () => {
  const kernel = openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite });
  const repo = new SqlSecretsVaultRepo({ kernel });
  const rows = sql`SELECT * FROM secrets_vault ORDER BY id`;
  const gemini = { ...record, provider: "google-gemini" };
  try {
    await seedLegacy(kernel);
    const before = await kernel.query(rows);
    expect(before).toHaveLength(2);
    await expect(repo.put({ record: gemini, expectedRevision: null })).rejects.toThrow(/CHECK constraint failed/);

    expect((await runMigrations(kernel, secretsVaultMigrations, ledger)).applied).toEqual([migrationId]);
    expect(await kernel.query(rows)).toEqual(before);
    expect(await kernel.query(sql`SELECT name FROM sqlite_schema WHERE name = 'legacy_vault_lookup'`))
      .toEqual([{ name: "legacy_vault_lookup" }]);
    await expect(kernel.execute(sql`UPDATE secrets_vault SET revision = 0 WHERE id = 'old'`))
      .rejects.toThrow(/CHECK constraint failed/);
    const legacy = (await repo.find({ workspaceId: "ws", id: "legacy" }))!;
    expect(legacy.provider).toBe("legacy--vendor");
    expect(await repo.put({ record: { ...legacy, revision: 4 }, expectedRevision: 3 }))
      .toEqual({ ...legacy, revision: 4 });
    expect(await repo.put({ record: gemini, expectedRevision: null })).toEqual({ ...gemini, isDefault: true });
    const after = await kernel.query(rows);
    expect((await runMigrations(kernel, secretsVaultMigrations, ledger)).alreadyApplied).toEqual([migrationId]);
    expect(await kernel.query(rows)).toEqual(after);
  } finally {
    await kernel.close();
  }
});

it("rolls back without cascading deletes if a host table references the legacy vault", async () => {
  const kernel = openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite });
  try {
    await seedLegacy(kernel);
    await kernel.execute(sql`CREATE TABLE grants (workspace_id TEXT, id TEXT,
      FOREIGN KEY (workspace_id, id) REFERENCES secrets_vault (workspace_id, id) ON DELETE CASCADE)`);
    await kernel.execute(sql`INSERT INTO grants VALUES ('ws', 'old')`);
    const before = await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY id`);
    await expect(runMigrations(kernel, secretsVaultMigrations, ledger)).rejects.toThrow(/inbound foreign keys/);
    expect(await kernel.query(sql`SELECT * FROM grants`)).toEqual([{ workspace_id: "ws", id: "old" }]);
    expect(await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY id`)).toEqual(before);
    expect(await kernel.query(sql`SELECT name FROM sqlite_schema WHERE name IN ('vault_migrations', 'secrets_vault_next')`))
      .toEqual([]);
  } finally {
    await kernel.close();
  }
});

it("names the dependent view, rolls back, and allows a retry after dropping it", async () => {
  const kernel = openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite });
  const createView = sql`CREATE VIEW host_keys AS SELECT id, provider FROM secrets_vault`;
  const rows = sql`SELECT * FROM host_keys ORDER BY id`;
  try {
    await seedLegacy(kernel);
    await kernel.execute(createView);
    const before = await kernel.query(rows);
    expect(before).toHaveLength(2);
    await expect(runMigrations(kernel, secretsVaultMigrations, ledger)).rejects.toThrow(
      /Cannot rebuild secrets_vault because view "host_keys" references it\. Drop the view before retrying the migration and recreate it afterward\./,
    );
    expect(await kernel.query(rows)).toEqual(before);
    expect(await kernel.query(sql`SELECT name FROM sqlite_schema WHERE name IN ('vault_migrations', 'secrets_vault_next')`))
      .toEqual([]);
    await kernel.execute(sql`DROP VIEW host_keys`);
    expect((await runMigrations(kernel, secretsVaultMigrations, ledger)).applied).toEqual([migrationId]);
    await kernel.execute(createView);
    expect(await kernel.query(rows)).toEqual(before);
  } finally {
    await kernel.close();
  }
});

it("preserves SQLite's error for a view broken by an unrelated missing table", async () => {
  const kernel = openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite });
  try {
    await seedLegacy(kernel);
    await kernel.execute(sql`CREATE VIEW broken_view AS SELECT id FROM missing_table`);
    await expect(runMigrations(kernel, secretsVaultMigrations, ledger)).rejects.toThrow(
      /error in view broken_view: no such table: main\.missing_table/,
    );
  } finally {
    await kernel.close();
  }
});

it.each([
  ["SQLite", () => openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite })],
  ["Postgres", () => openPgliteKernel<SecretsVaultDatabase>({ PGlite })],
] as const)("installs a fresh %s vault and validates IDs on writes", async (_name, openKernel) => {
  const kernel = openKernel();
  const repo = new SqlSecretsVaultRepo({ kernel });
  try {
    expect((await runMigrations(kernel, secretsVaultMigrations, ledger)).applied).toEqual([migrationId]);
    const saved = await repo.put({ record, expectedRevision: null });
    expect(saved).toEqual({ ...record, isDefault: true });
    for (const provider of ["", "1vendor", "Google", "-x", "a b", "a-", "a--b", "a".repeat(65)]) {
      await expect(repo.put({ record: { ...record, id: "invalid", provider }, expectedRevision: null }))
        .rejects.toMatchObject({ code: "invalid-record" });
      await expect(repo.put({ record: { ...saved, provider, revision: 2 }, expectedRevision: 1 }))
        .rejects.toMatchObject({ code: "invalid-record" });
    }
    expect(await repo.find({ workspaceId: "ws", id: "invalid" })).toBeNull();
    expect(await repo.find(saved)).toEqual(saved);
    const gemini = { ...record, id: "gemini", provider: "google-gemini", label: "Gemini", isDefault: false };
    expect(await repo.put({ record: gemini, expectedRevision: null })).toEqual(gemini);
    const moved = { ...saved, provider: "google-gemini", revision: 2 };
    expect(await repo.put({ record: moved, expectedRevision: 1 })).toEqual(moved);
    expect(await repo.find(moved)).toEqual(moved);
    const nullProvider = { ...record, id: "without-provider", provider: null };
    expect(await repo.put({ record: nullProvider, expectedRevision: null }))
      .toEqual({ ...nullProvider, isDefault: true });
  } finally {
    await kernel.close();
  }
});

it.each([
  ["SQLite", () => openMemorySqliteKernel<SecretsVaultDatabase>({ open: openSqlite })],
  ["Postgres", () => openPgliteKernel<SecretsVaultDatabase>({ PGlite })],
] as const)("installs host-selected foreign keys on %s and preserves the base migration ledger", async (_dialect, openKernel) => {
  const kernel = openKernel();
  const repo = new SqlSecretsVaultRepo({ kernel });
  try {
    await kernel.execute(sql`CREATE TABLE host_scope (key TEXT PRIMARY KEY)`);
    await kernel.execute(sql`CREATE TABLE host_user (key TEXT PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO host_scope VALUES ('ws')`);
    await kernel.execute(sql`INSERT INTO host_user VALUES ('person')`);
    const steps = createSecretsVaultMigrations({ foreignKeys: [
      { column: "workspace_id", targetTable: "host_scope", targetColumn: "key", onDelete: "cascade" },
      { column: "principal_id", targetTable: "host_user", targetColumn: "key", onDelete: "cascade" },
    ] });
    expect((await runMigrations(kernel, steps, ledger)).applied).toEqual([migrationId]);
    await expect(repo.put({ record: { ...record, principalId: "missing" }, expectedRevision: null })).rejects.toThrow(/foreign key/i);
    await expect(repo.put({ record: { ...record, workspaceId: "missing" }, expectedRevision: null })).rejects.toThrow(/foreign key/i);
    await repo.put({ record, expectedRevision: null });
    await kernel.execute(sql`DELETE FROM host_user WHERE key = 'person'`);
    expect(await kernel.query(sql`SELECT id FROM secrets_vault`)).toEqual([]);
    expect((await runMigrations(kernel, secretsVaultMigrations, ledger)).alreadyApplied).toEqual([migrationId]);
  } finally {
    await kernel.close();
  }
});
