import { observeNativeSqlite, type SqliteDb } from "@jini-ai/core/contracts/storage";
import { sql } from "kysely";
import { expect, onTestFinished, test, vi } from "vitest";
import { openSqlite } from "../../__tests__/helpers.js";
import { closeSqliteConnection, sqliteKernel } from "../sqlite/index.js";
import { openNodeSqliteClient } from "../sqlite/node-client.js";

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
    [{ operation: "begin" }], [{ operation: "insert", table: "notes", shape: expect.stringMatching(/^[0-9a-f]{16}$/) }], [{ operation: "commit" }],
  ]);
  expect(() => sqliteKernel({ source: db }, { observability: recorder() })).toThrow("different observability port");
});

test("a connection observeNativeSqlite already wraps records each statement once", async () => {
  const observability = recorder();
  const db = observeNativeSqlite({ db: connection() as unknown as SqliteDb, tables: ["notes"] }, { observability });
  const kernel = sqliteKernel({ source: db }, { observability, tables: ["notes"] });
  await kernel.query(sql`SELECT body FROM notes`);
  expect(observability.end.mock.calls).toStrictEqual([[{ operation: "select", table: "notes", shape: expect.stringMatching(/^[0-9a-f]{16}$/) }]]);
});

test.each([false, true])("records streamed rows once at completion, cancellation or failure (wrapped: %s)", async (wrapped) => {
  const db = openNodeSqliteClient(":memory:");
  onTestFinished(() => closeSqliteConnection({ source: db }));
  db.exec("CREATE TABLE notes (body TEXT)");
  db.exec("INSERT INTO notes VALUES ('first'), ('second')");
  const observability = recorder();
  const source = wrapped ? observeNativeSqlite({ db: db as unknown as SqliteDb, tables: ["notes"] }, { observability }) : db;
  const kernel = sqliteKernel<{ notes: { body: string } }>({ source }, { observability, tables: ["notes"] });
  const expected = { operation: "select", table: "notes", shape: expect.stringMatching(/^[0-9a-f]{16}$/) };

  await kernel.run(async (query) => {
    const stream = () => query.selectFrom("notes").select("body").stream();
    const complete = stream();
    expect(await complete.next()).toMatchObject({ done: false, value: { body: "first" } });
    expect(observability.end).not.toHaveBeenCalled();
    expect(await complete.next()).toMatchObject({ done: false, value: { body: "second" } });
    expect(await complete.next()).toMatchObject({ done: true });
    expect(observability.end.mock.calls).toEqual([[expected]]);

    const cancelled = stream();
    await cancelled.next();
    expect(observability.end).toHaveBeenCalledTimes(1);
    await cancelled.return?.(undefined);
    await cancelled.next();
    expect(observability.end.mock.calls).toEqual([[expected], [expected]]);

    const bad = query.selectFrom("notes").select(sql`abs(-9223372036854775808)`.as("body")).stream();
    await expect(bad.next()).rejects.toThrow();
    expect(observability.end).toHaveBeenCalledTimes(3);
    expect(observability.end).toHaveBeenLastCalledWith({ ...expected, error: expect.any(Error) });
  });
});
