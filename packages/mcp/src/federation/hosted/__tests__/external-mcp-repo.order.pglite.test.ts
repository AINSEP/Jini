import { PGlite } from "@electric-sql/pglite";
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, type CompiledQuery, type RawBuilder } from "kysely";
import { expect, onTestFinished, test } from "vitest";
import { VaultError, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { SqlExternalMcpServerRepo } from "../external-mcp-repo.js";
import { toRow } from "../external-mcp-repo.writes.js";
import { server } from "./external-mcp-repo.order.fixture.js";

function readKernel({ source, queries }: { source: PGlite; queries: CompiledQuery[] }, _optional = {}) {
  const db = new Kysely<unknown>({ dialect: {
    createDriver: () => new DummyDriver(), createAdapter: () => new PostgresAdapter(),
    createIntrospector: handle => new PostgresIntrospector(handle), createQueryCompiler: () => new PostgresQueryCompiler(),
  } });
  return {
    dialect: "postgres" as const, transport: "pglite", ready: source.waitReady,
    capabilities: { interactiveTransactions: true, atomicBatch: true, transactionalDdl: true, backup: false },
    run: async <T>(work: (handle: Kysely<unknown>) => T | Promise<T>) => work(db),
    transaction: async <T>(_work: () => Promise<T>): Promise<T> => { throw new Error("read must not open a transaction"); },
    lockKey: async () => {}, inTransaction: () => false, require: () => {}, backupTo: async () => {},
    close: async () => { await db.destroy(); await source.close(); },
    query: async <Row>(statement: RawBuilder<Row>): Promise<Row[]> => {
      const compiled = statement.compile(db);
      queries.push(compiled);
      return (await source.query<Row>(compiled.sql, [...compiled.parameters])).rows;
    },
  };
}

async function createTables({ source }: { source: PGlite }, _optional = {}) {
  const row = toRow({ record: server({ serverId: "template" }), pointers: { env_secret_id: null, oauth_secret_id: null } });
  await source.exec(`CREATE TABLE servers (${Object.keys(row).map(column => `${column} ${column === "enabled" ? "BOOLEAN" : column === "version" ? "INTEGER" : "TEXT"}`).join(", ")});
    CREATE TABLE vault (workspace_id TEXT, id TEXT, kind TEXT, owner_key TEXT, principal_id TEXT, binding TEXT,
      provider TEXT, label TEXT, is_default BOOLEAN, revision INTEGER, sealed_key_id TEXT, sealed_ciphertext TEXT,
      sealed_nonce TEXT, sealed_alg TEXT, last4 TEXT, token_length INTEGER, meta TEXT, created_at TEXT, updated_at TEXT)`);
  const insert = `INSERT INTO servers VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(", ")})`;
  for (const serverId of ["server", "oauth-only", "env-only", "bare", "a", "Z", "é", "𐀀", "\uE000"]) {
    const value = toRow({ record: server({ serverId }), pointers: { env_secret_id: null, oauth_secret_id: null } });
    await source.query(insert, Object.values(value));
  }
  const foreign = toRow({ record: server({ serverId: "foreign", workspaceId: "other" }), pointers: { env_secret_id: null, oauth_secret_id: null } });
  await source.query(insert, Object.values(foreign));
}

test("real in-memory Postgres rosters have the same binary order as SQLite and memory", async () => {
  const source = new PGlite();
  const queries: CompiledQuery[] = [];
  const kernel = readKernel({ source, queries });
  onTestFinished(() => kernel.close());
  await createTables({ source });
  const vaultRepo: VaultRepoPort = {
    find: async () => null, list: async () => [], delete: async () => false,
    put: async () => { throw new Error("read must not write vault rows"); },
    patchMeta: async () => { throw new Error("read must not patch vault rows"); },
  };
  const repo = new SqlExternalMcpServerRepo({ kernel, vaultRepo, tables: { servers: "servers", vault: "vault" },
    vaultErrors: { create: ({ code }) => new VaultError({ code }) } });
  const expected = ["Z", "a", "bare", "env-only", "oauth-only", "server", "é", "\uE000", "𐀀"];
  expect((await repo.listByWorkspaceId("ws")).map(record => record.serverId)).toEqual(expected);
  expect(queries).toHaveLength(1);
  await source.exec("UPDATE servers SET label='updated' WHERE server_id='bare'; INSERT INTO servers SELECT * FROM servers WHERE server_id='oauth-only'; DELETE FROM servers WHERE ctid=(SELECT ctid FROM servers WHERE server_id='oauth-only' LIMIT 1)");
  const records = await repo.listByWorkspaceId("ws");
  expect(records.map(record => record.serverId)).toEqual(expected);
  expect(records.find(record => record.serverId === "bare")?.label).toBe("updated");
  expect(await repo.listByWorkspaceId("empty")).toEqual([]);
  expect(queries).toHaveLength(3);
}, 60_000);
