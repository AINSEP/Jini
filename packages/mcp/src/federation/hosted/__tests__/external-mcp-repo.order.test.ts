import { createRequire } from "node:module";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type RawBuilder,
} from "kysely";
import { expect, onTestFinished, test } from "vitest";
import { VaultError, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { SqlExternalMcpServerRepo } from "../external-mcp-repo.js";
import { toRow } from "../external-mcp-repo.writes.js";
import { server } from "./external-mcp-repo.order.fixture.js";

const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function readKernel({ source, queries }: { source: DatabaseSync; queries: CompiledQuery[] }, _optional = {}) {
  const connection: DatabaseConnection = {
    async executeQuery<Row>(query: CompiledQuery) {
      queries.push(query);
      const rows = source.prepare(query.sql).all(...query.parameters as SQLInputValue[]);
      return { rows: rows as unknown as Row[] };
    },
    async *streamQuery<Row>() { yield { rows: [] as Row[] }; },
  };
  const driver: Driver = {
    init: async () => {}, acquireConnection: async () => connection, releaseConnection: async () => {},
    beginTransaction: async () => { throw new Error("read must not open a transaction"); },
    commitTransaction: async () => {}, rollbackTransaction: async () => {}, destroy: async () => {},
  };
  const db = new Kysely<unknown>({ dialect: {
    createDriver: () => driver, createAdapter: () => new SqliteAdapter(),
    createIntrospector: handle => new SqliteIntrospector(handle), createQueryCompiler: () => new SqliteQueryCompiler(),
  } });
  return {
    dialect: "sqlite" as const, transport: "test", ready: Promise.resolve(),
    capabilities: { interactiveTransactions: true, atomicBatch: true, transactionalDdl: true, backup: false },
    run: async <T>(work: (handle: Kysely<unknown>) => T | Promise<T>) => work(db),
    transaction: async <T>(_work: () => Promise<T>): Promise<T> => { throw new Error("read must not open a transaction"); },
    lockKey: async () => {}, inTransaction: () => false, require: () => {}, backupTo: async () => {},
    close: async () => db.destroy(),
    query: async <Row>(statement: RawBuilder<Row>) => (await statement.execute(db)).rows,
  };
}

function createTables({ source }: { source: DatabaseSync }, _optional = {}) {
  const row = toRow({ record: server({ serverId: "template" }), pointers: { env_secret_id: null, oauth_secret_id: null } });
  source.exec(`CREATE TABLE servers (${Object.keys(row).map(column => `${column} ${["enabled", "version"].includes(column) ? "INTEGER" : "TEXT COLLATE NOCASE"}`).join(", ")})`);
  source.exec(`CREATE TABLE vault (workspace_id, id, kind, owner_key, principal_id, binding, provider, label,
    is_default, revision, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, last4, token_length, meta, created_at, updated_at)`);
  const insert = source.prepare(`INSERT INTO servers VALUES (${Object.keys(row).map(() => "?").join(", ")})`);
  for (const serverId of ["server", "oauth-only", "env-only", "bare", "a", "Z", "é", "𐀀", "\uE000"]) {
    const value = toRow({ record: server({ serverId }), pointers: { env_secret_id: null, oauth_secret_id: null } });
    insert.run(...Object.values(value).map(item => typeof item === "boolean" ? Number(item) : item));
  }
  const foreign = toRow({ record: server({ serverId: "foreign", workspaceId: "other" }), pointers: { env_secret_id: null, oauth_secret_id: null } });
  insert.run(...Object.values(foreign).map(item => typeof item === "boolean" ? Number(item) : item));
  // Unordered scans and a locale-like column default must not accidentally satisfy the contract.
  source.exec("PRAGMA reverse_unordered_selects = ON");
}

test("real SQLite rosters use binary id order despite column collation, reverse scans and reinserts", async () => {
  const source = new sqlite.DatabaseSync(":memory:");
  const queries: CompiledQuery[] = [];
  const kernel = readKernel({ source, queries });
  onTestFinished(async () => { await kernel.close(); source.close(); });
  createTables({ source });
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
  expect((await repo.findByServerId({ workspaceId: "ws", serverId: "bare" }))?.label).toBe("bare");
  source.exec("UPDATE servers SET label='updated' WHERE server_id='bare'; INSERT INTO servers SELECT * FROM servers WHERE server_id='oauth-only'; DELETE FROM servers WHERE rowid=(SELECT min(rowid) FROM servers WHERE server_id='oauth-only')");
  const records = await repo.listByWorkspaceId("ws");
  expect(records.map(record => record.serverId)).toEqual(expected);
  expect(records.find(record => record.serverId === "bare")?.label).toBe("updated");
  expect(await repo.listByWorkspaceId("empty")).toEqual([]);
  expect(queries).toHaveLength(4);
});
