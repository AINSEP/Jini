import { observeNativeSqlite, type SqliteDb } from "@jini-ai/core/contracts/storage";
import { sql } from "kysely";
import { expect, onTestFinished, test, vi } from "vitest";
import { openSqlite } from "../../__tests__/helpers.js";
import { closeSqliteConnection, sqliteKernel } from "../sqlite/index.js";

function connection() {
  const db = openSqlite(":memory:", {});
  onTestFinished(() => closeSqliteConnection({ source: db }));
  db.exec("CREATE TABLE notes (body TEXT)");
  return db;
}
function recorder() {
  const end = vi.fn();
  return { end, trackDbQuery: () => ({ end, run: <T>(work: () => T) => work() }) };
}

test("a later caller turns timing on for the memoized kernel; BEGIN and COMMIT are recorded without SQL or values", async () => {
  const db = connection();
  const kernel = sqliteKernel({ source: db });
  const observability = recorder();
  expect(sqliteKernel({ source: db }, { observability, tables: ["notes"] })).toBe(kernel);
  await kernel.transaction(() => kernel.execute(sql`INSERT INTO "notes" (body) VALUES (${"secret"})`));
  expect(observability.end.mock.calls).toStrictEqual([
    [{ operation: "begin" }], [{ operation: "insert", table: "notes" }], [{ operation: "commit" }],
  ]);
  expect(() => sqliteKernel({ source: db }, { observability: recorder() })).toThrow("different observability port");
});

test("a connection observeNativeSqlite already wraps records each statement once", async () => {
  const observability = recorder();
  const db = observeNativeSqlite({ db: connection() as unknown as SqliteDb, tables: ["notes"] }, { observability });
  const kernel = sqliteKernel({ source: db }, { observability, tables: ["notes"] });
  await kernel.query(sql`SELECT body FROM notes`);
  expect(observability.end.mock.calls).toStrictEqual([[{ operation: "select", table: "notes" }]]);
});
