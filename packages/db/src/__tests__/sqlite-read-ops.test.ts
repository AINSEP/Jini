import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  quickCheckSqlite, readSqliteMigrationLedger, readSqliteTextColumn, sqliteHasColumn,
  type SqliteReadClient, type SqliteReadonlyOpener,
} from "../kernel/sqlite/index.js";

function memory(_required: Record<string, never>, _optional = {}) {
  const client = new Database(":memory:");
  onTestFinished(() => { client.close(); });
  return client;
}

test("ledger reads require an existing read-only file, sort by time then id and close once", () => {
  const client = memory({});
  client.exec(`CREATE TABLE "migration""ledger" (id TEXT, checksum TEXT, applied_at TEXT);
    INSERT INTO "migration""ledger" VALUES ('later', 'c3', '2'), ('b', 'c2', '1'), ('a', 'c1', '1')`);
  const calls: unknown[] = [];
  const open: SqliteReadonlyOpener = (path, options) => {
    calls.push([path, options]);
    return { prepare: client.prepare.bind(client), close: () => { calls.push("closed"); } };
  };
  expect(readSqliteMigrationLedger({ open, path: "stopped.db", table: 'migration"ledger' })).toEqual([
    { id: "a", checksum: "c1" }, { id: "b", checksum: "c2" }, { id: "later", checksum: "c3" },
  ]);
  expect(calls).toEqual([["stopped.db", { readonly: true, fileMustExist: true }], "closed"]);
  expect(client.prepare('SELECT count(*) AS n FROM "migration""ledger"').get()).toEqual({ n: 3 });
});

test.each([null, 12, {}, { id: "a", checksum: null }, { id: 12, checksum: "c" }])(
  "an invalid ledger row refuses without exposing its contents: %j", row => {
    let closed = 0;
    const open: SqliteReadonlyOpener = () => ({
      prepare: () => ({ all: () => [row] }), close: () => { closed += 1; },
    });
    expect(() => readSqliteMigrationLedger({ open, path: "stopped.db", table: "ledger" }))
      .toThrow("The SQLite migration ledger contains an invalid row.");
    expect(closed).toBe(1);
  },
);

test("empty ledgers are valid and failed reads still close", () => {
  const client = memory({});
  client.exec("CREATE TABLE ledger (id TEXT, checksum TEXT, applied_at TEXT)");
  let closed = 0;
  const open: SqliteReadonlyOpener = () => ({
    prepare: client.prepare.bind(client), close: () => { closed += 1; },
  });
  expect(readSqliteMigrationLedger({ open, path: "stopped.db", table: "ledger" })).toEqual([]);
  expect(() => readSqliteMigrationLedger({ open, path: "stopped.db", table: "missing" }))
    .toThrow("The SQLite database could not be read.");
  expect(closed).toBe(2);
});

test("ledger validation refuses a malformed later row without returning a partial history", () => {
  let closed = 0;
  const open: SqliteReadonlyOpener = () => ({
    prepare: () => ({ all: () => [{ id: "valid", checksum: "sum" }, { id: "private-value", checksum: 3 }] }),
    close: () => { closed += 1; },
  });
  expect(() => readSqliteMigrationLedger({ open, path: "stopped.db", table: "ledger" }))
    .toThrow(/^The SQLite migration ledger contains an invalid row\.$/);
  expect(closed).toBe(1);
});

test.each(["open", "prepare", "read", "close"] as const)("%s failures are redacted", stage => {
  const fail = () => { throw new Error("secret-value in private/path.db"); };
  let closed = 0;
  const open: SqliteReadonlyOpener = () => {
    if (stage === "open") return fail();
    return {
      prepare: () => { if (stage === "prepare") return fail(); return { all: () => stage === "read" ? fail() : [] }; },
      close: () => { closed += 1; if (stage === "close") fail(); },
    };
  };
  expect(() => readSqliteMigrationLedger({ open, path: "private/path.db", table: "ledger" }))
    .toThrow(/^The SQLite database could not be read\.$/);
  expect(closed).toBe(stage === "open" ? 0 : 1);
});

test("the column probe binds names and observes schema changes on a borrowed handle", () => {
  const client = memory({});
  client.exec('CREATE TABLE "chat\'s" (id TEXT)');
  expect(sqliteHasColumn({ client, table: "chat's", column: "pinned_at" })).toBe(false);
  client.exec('ALTER TABLE "chat\'s" ADD COLUMN pinned_at TEXT');
  expect(sqliteHasColumn({ client, table: "chat's", column: "pinned_at" })).toBe(true);
  expect(sqliteHasColumn({ client, table: "missing", column: "pinned_at" })).toBe(false);
  expect(sqliteHasColumn({ client, table: "chat's", column: "pinned_at' OR 1=1 --" })).toBe(false);
  expect(client.open).toBe(true);
});

test("text projections quote identifiers, retain duplicates and empty strings, and reject missing columns", () => {
  const client = memory({});
  client.exec(`CREATE TABLE "restore""points" ("artifact""ref" TEXT);
    INSERT INTO "restore""points" VALUES ('one'), (''), ('one')`);
  expect(readSqliteTextColumn({ client, table: 'restore"points', column: 'artifact"ref' })).toEqual(["one", "", "one"]);
  expect(() => readSqliteTextColumn({ client, table: 'restore"points', column: "missing" }))
    .toThrow("The SQLite database could not be read.");
  expect(() => readSqliteTextColumn({ client, table: 'restore"points"; DROP TABLE x; --', column: 'artifact"ref' }))
    .toThrow("The SQLite database could not be read.");
  expect(client.open).toBe(true);
});

test.each([null, 17, new Uint8Array([1])])("text reads refuse a non-text value: %j", value => {
  const client: SqliteReadClient = { prepare: () => ({ all: () => [{ value }] }) };
  expect(() => readSqliteTextColumn({ client, table: "copies", column: "artifact" }))
    .toThrow("The SQLite text column contains an invalid value.");
});

test.each(["", "bad\0name"])("invalid identifiers refuse before any SQL: %j", identifier => {
  const client: SqliteReadClient = { prepare: () => { throw new Error("SQL must not run"); } };
  expect(() => readSqliteTextColumn({ client, table: identifier, column: "artifact" }))
    .toThrow("A SQLite identifier must be non-empty and contain no null characters.");
  expect(() => readSqliteTextColumn({ client, table: "copies", column: identifier }))
    .toThrow("A SQLite identifier must be non-empty and contain no null characters.");
});

test("quick checks support owned read-only and borrowed handles, including a one-error bound", () => {
  const client = memory({});
  client.exec("CREATE TABLE sample (id INTEGER PRIMARY KEY)");
  let closed = 0;
  const open: SqliteReadonlyOpener = (path, options) => {
    expect([path, options]).toEqual(["copy.db", { readonly: true, fileMustExist: true }]);
    return { prepare: client.prepare.bind(client), close: () => { closed += 1; } };
  };
  expect(quickCheckSqlite({ path: "copy.db", open })).toBe(true);
  expect(closed).toBe(1);
  expect(quickCheckSqlite({ client }, { maxErrors: 1 })).toBe(true);
  expect(client.open).toBe(true);
  expect(closed).toBe(1);
});

test.each([[], [{ quick_check: "damaged secret-value" }], [{ quick_check: "ok" }, { quick_check: "damaged" }], [null]]
  .map(rows => ({ rows })))(
  "a quick check accepts only one exact ok row: %j", ({ rows }) => {
    const client: SqliteReadClient = { prepare: () => ({ all: () => rows }) };
    expect(quickCheckSqlite({ client })).toBe(false);
  },
);

test("bounded checks use the requested bound and owned checks close even when reading fails", () => {
  const statements: string[] = [];
  const client: SqliteReadClient = { prepare: source => {
    statements.push(source); return { all: () => [{ quick_check: "ok" }] };
  } };
  expect(quickCheckSqlite({ client }, { maxErrors: 1 })).toBe(true);
  expect(statements).toEqual(["PRAGMA quick_check(1)"]);
  let closed = 0;
  const open: SqliteReadonlyOpener = () => ({
    prepare: () => { throw new Error("private/path.db secret-value"); }, close: () => { closed += 1; },
  });
  expect(() => quickCheckSqlite({ path: "copy.db", open })).toThrow(/^The SQLite database could not be read\.$/);
  expect(closed).toBe(1);
});

test("real SQLite quick checks detect a violated constraint on a borrowed handle", () => {
  const client = memory({});
  client.exec(`CREATE TABLE checked (value INTEGER CHECK(value > 0));
    PRAGMA ignore_check_constraints = ON; INSERT INTO checked VALUES (-1);
    PRAGMA ignore_check_constraints = OFF`);
  expect(quickCheckSqlite({ client })).toBe(false);
  expect(quickCheckSqlite({ client }, { maxErrors: 1 })).toBe(false);
  expect(client.prepare("SELECT value FROM checked").all()).toEqual([{ value: -1 }]);
  expect(client.open).toBe(true);
});

test.each([0, -1, 1.5, NaN, Infinity, 2_147_483_648])("invalid quick-check bounds refuse before opening: %j", maxErrors => {
  const open: SqliteReadonlyOpener = () => { throw new Error("must not open"); };
  expect(() => quickCheckSqlite({ path: "copy.db", open }, { maxErrors }))
    .toThrow("The SQLite quick-check error limit must be a positive 32-bit integer.");
});

test("real file reads leave bytes unchanged and never create a missing database", () => {
  const root = mkdtempSync(join(tmpdir(), "sqlite-read-ops-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "stopped.db");
  const writer = new Database(path);
  writer.exec("CREATE TABLE ledger (id TEXT, checksum TEXT, applied_at TEXT); INSERT INTO ledger VALUES ('a', 'sum', '1')");
  writer.close();
  const before = readFileSync(path);
  const opened: Database.Database[] = [];
  const open: SqliteReadonlyOpener = (file, options) => {
    const client = new Database(file, options);
    opened.push(client);
    return client;
  };
  expect(readSqliteMigrationLedger({ open, path, table: "ledger" })).toEqual([{ id: "a", checksum: "sum" }]);
  expect(quickCheckSqlite({ open, path })).toBe(true);
  expect(opened.map(client => client.open)).toEqual([false, false]);
  expect(readFileSync(path)).toEqual(before);
  const missing = join(root, "missing.db");
  expect(() => readSqliteMigrationLedger({ open, path: missing, table: "ledger" })).toThrow("The SQLite database could not be read.");
  expect(() => quickCheckSqlite({ open, path: missing })).toThrow("The SQLite database could not be read.");
  expect(existsSync(missing)).toBe(false);
});
