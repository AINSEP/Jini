import { createRequire } from "node:module";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type RawBuilder,
} from "kysely";
import { expect, onTestFinished, test } from "vitest";
import { VaultError, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { externalMcpAdmissionRevision } from "../access.js";
import { SqlExternalMcpServerRepo, migrateExternalMcpToolEnablementHints, type ReadReviewedExternalMcpTools } from "../external-mcp-repo.js";
import { toRow } from "../external-mcp-repo.writes.js";
import { server } from "./external-mcp-repo.order.fixture.js";

const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function readKernel({ source, queries }: { source: DatabaseSync; queries: CompiledQuery[] }, { writable = false } = {}) {
  const connection: DatabaseConnection = {
    async executeQuery<Row>(query: CompiledQuery) {
      queries.push(query);
      const statement = source.prepare(query.sql);
      const parameters = query.parameters.map(value => typeof value === "boolean" ? Number(value) : value) as SQLInputValue[];
      if (statement.columns().length > 0) return { rows: statement.all(...parameters) as unknown as Row[] };
      return { rows: [], numAffectedRows: BigInt(statement.run(...parameters).changes) };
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
    async transaction<T>(work: () => Promise<T>): Promise<T> {
      if (!writable) throw new Error("read must not open a transaction");
      source.exec("BEGIN");
      try {
        const result = await work();
        source.exec("COMMIT");
        return result;
      } catch (error) {
        source.exec("ROLLBACK");
        throw error;
      }
    },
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

test("the Settings save persists only new enablements in the same transaction as the roster", async () => {
  const source = new sqlite.DatabaseSync(":memory:");
  const kernel = readKernel({ source, queries: [] }, { writable: true });
  onTestFinished(async () => { await kernel.close(); source.close(); });
  createTables({ source });
  source.exec("CREATE UNIQUE INDEX servers_key ON servers (workspace_id, server_id)");
  await migrateExternalMcpToolEnablementHints({ kernel, serverTable: "servers" });

  const record = { ...server({ serverId: "reviewed" }), enabled: true, allowedToolNames: '["search"]', writeAllowedToolNames: "[]" };
  const key = { workspaceId: record.workspaceId, serverId: record.serverId };
  let actualReview: Parameters<ReadReviewedExternalMcpTools>[0] | undefined;
  let reviewed: Awaited<ReturnType<ReadReviewedExternalMcpTools>> = [
    { remoteName: "search", declaredAnnotations: { readOnlyHint: true, title: "Display title" } },
    { remoteName: "list" },
    { remoteName: "extra", declaredAnnotations: { openWorldHint: true } },
  ];
  const vaultRepo: VaultRepoPort = {
    find: async () => null, list: async () => [], delete: async () => false,
    put: async () => { throw new Error("no credentials were supplied"); },
    patchMeta: async () => { throw new Error("no credentials were supplied"); },
  };
  const repo = new SqlExternalMcpServerRepo({
    kernel, vaultRepo, tables: { servers: "servers", vault: "vault" },
    vaultErrors: { create: ({ code }) => new VaultError({ code }) },
    readReviewedTools: async input => { actualReview = input; return reviewed; },
  });
  const read = (remoteName: string) => repo.readToolEnablementHints({ ...key, remoteName });
  expect(await repo.insert({ record })).toBe(true);
  expect(actualReview).toEqual({ ...key, admissionRevision: externalMcpAdmissionRevision(record), expectedVersion: null });
  expect(await read("search")).toEqual({ declaredAnnotations: { readOnlyHint: true } });
  expect(await read("list")).toBeNull();
  expect(await repo.readToolEnablementHints({ ...key, workspaceId: "other", remoteName: "search" })).toBeNull();

  reviewed = [{ remoteName: "search", declaredAnnotations: { readOnlyHint: false } }, { remoteName: "list" }];
  const update = (expectedVersion: number, allowedToolNames: string) => repo.updateIfVersion({
    record: { ...record, allowedToolNames }, expectedVersion, replaces: { sealedEnv: null, sealedOAuth: null },
  });
  expect(await update(1, '["search","list"]')).toBe(true);
  expect(actualReview?.expectedVersion).toBe(1);
  expect(await read("search")).toEqual({ declaredAnnotations: { readOnlyHint: true } });
  expect(await read("list")).toEqual({ declaredAnnotations: {} });
  expect(await read("extra")).toBeNull();

  reviewed = [{ remoteName: "extra" }];
  expect(await update(1, '["search","list","extra"]')).toBe(false);
  expect(await read("extra")).toBeNull();
  source.exec("CREATE TRIGGER refuse_extra BEFORE INSERT ON external_mcp_tool_enablement_hints WHEN NEW.remote_name = 'extra' BEGIN SELECT RAISE(ABORT, 'baseline write failed'); END");
  await expect(update(2, '["search","list","extra"]')).rejects.toThrow("baseline write failed");
  expect(await repo.findByServerId(key)).toMatchObject({ version: 2, allowedToolNames: '["search","list"]' });
  expect(await read("extra")).toBeNull();

  expect(await repo.deleteByServerId(key)).toBe(true);
  expect(await read("search")).toBeNull();
  expect(await read("list")).toBeNull();
});
