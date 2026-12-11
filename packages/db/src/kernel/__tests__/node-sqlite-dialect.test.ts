import { DatabaseSync } from "node:sqlite";
import { CompiledQuery, Kysely, sql, type Generated } from "kysely";
import { afterEach, expect, it } from "vitest";

import { NodeSqliteDialect } from "../sqlite/node-sqlite.js";

interface TestDatabase {
  items: { id: Generated<number>; label: string };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fixture() {
  const handle = new DatabaseSync(":memory:");
  const db = new Kysely<TestDatabase>({ dialect: new NodeSqliteDialect({ database: handle }) });
  cleanups.push(async () => {
    await db.destroy();
    if (handle.isOpen) handle.close();
  });
  return { db, handle };
}

async function createItems(db: Kysely<TestDatabase>): Promise<void> {
  await db.schema.createTable("items")
    .addColumn("id", "integer", column => column.primaryKey())
    .addColumn("label", "text", column => column.notNull())
    .execute();
}

it("round trips CRUD and returns rows from INSERT RETURNING", async () => {
  const { db } = fixture();
  await createItems(db);
  const inserted = await db.insertInto("items").values({ label: "before" }).returningAll().executeTakeFirstOrThrow();
  expect(inserted).toEqual({ id: 1, label: "before" });
  await db.updateTable("items").set({ label: "after" }).where("id", "=", inserted.id).execute();
  expect(await db.selectFrom("items").selectAll().execute()).toEqual([{ id: 1, label: "after" }]);
  await db.deleteFrom("items").where("id", "=", inserted.id).execute();
  expect(await db.selectFrom("items").selectAll().execute()).toEqual([]);
});

it("commits successful transactions and rolls back rejected transactions", async () => {
  const { db } = fixture();
  await createItems(db);
  await db.transaction().execute(async tx => {
    await tx.insertInto("items").values({ label: "committed" }).execute();
  });
  const failure = new Error("rollback fixture");
  await expect(db.transaction().execute(async tx => {
    await tx.updateTable("items").set({ label: "rolled back" }).execute();
    throw failure;
  })).rejects.toBe(failure);
  expect(await db.selectFrom("items").selectAll().execute()).toEqual([{ id: 1, label: "committed" }]);
});

it("returns exact bigint insert IDs and affected counts, including zero", async () => {
  const { db } = fixture();
  await createItems(db);
  const id = 9007199254740993n;
  expect(await sql`INSERT INTO items (id, label) VALUES (${id}, ${"large ID"})`.execute(db))
    .toEqual({ rows: [], insertId: id, numAffectedRows: 1n });
  expect(await sql`DELETE FROM items WHERE id = ${-1}`.execute(db))
    .toEqual({ rows: [], insertId: id, numAffectedRows: 0n });
});

it("streams ordered rows and releases the connection on early exit", async () => {
  const { db } = fixture();
  await createItems(db);
  await db.insertInto("items").values([{ label: "one" }, { label: "two" }, { label: "three" }]).execute();
  const query = db.selectFrom("items").select("label").where("id", ">", 1).orderBy("id");
  const labels: string[] = [];
  for await (const { label } of query.stream(1)) labels.push(label);
  expect(labels).toEqual(["two", "three"]);

  const first: string[] = [];
  for await (const { label } of query.stream(1)) {
    first.push(label);
    break;
  }
  expect(first).toEqual(["two"]);
  expect((await db.deleteFrom("items").executeTakeFirst()).numDeletedRows).toBe(3n);
});

it("binds an interpolated value twice using separate anonymous parameters", async () => {
  const { db } = fixture();
  const value = "O'Brien ?1";
  const query = sql<{ first: string; second: string }>`SELECT ${value} AS first, ${value} AS second`;
  expect(query.compile(db).sql).toBe("SELECT ? AS first, ? AS second");
  expect(query.compile(db).parameters).toEqual([value, value]);
  expect((await query.execute(db)).rows).toEqual([{ first: value, second: value }]);
});

it("waits for the asynchronous factory and connection hook exactly once", async () => {
  const handle = new DatabaseSync(":memory:");
  const steps: string[] = [];
  const db = new Kysely<TestDatabase>({ dialect: new NodeSqliteDialect({
    database: async () => {
      steps.push("open");
      return handle;
    },
    onCreateConnection: async connection => {
      await connection.executeQuery(CompiledQuery.raw("CREATE TABLE initialized (value INTEGER)"));
      steps.push("initialize");
    },
  }) });
  cleanups.push(async () => {
    await db.destroy();
    if (handle.isOpen) handle.close();
  });
  expect(steps).toEqual([]);
  const query = sql<{ count: number }>`SELECT count(*) AS count FROM initialized`;
  const results = await Promise.all([query.execute(db), query.execute(db)]);
  expect(results.map(result => result.rows)).toEqual([[{ count: 0 }], [{ count: 0 }]]);
  expect(steps).toEqual(["open", "initialize"]);
});

it("gives one direct driver caller at a time the same connection", async () => {
  const driver = new NodeSqliteDialect({ database: () => new DatabaseSync(":memory:") }).createDriver();
  cleanups.push(() => driver.destroy());
  await driver.init();
  const first = await driver.acquireConnection();
  let granted = false;
  const pending = driver.acquireConnection().then(connection => {
    granted = true;
    return connection;
  });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(granted).toBe(false);
  } finally {
    await driver.releaseConnection(first);
    await driver.releaseConnection(await pending);
  }
  expect(await pending).toBe(first);
});

it("closes the injected SQLite handle on destroy", async () => {
  const { db, handle } = fixture();
  await createItems(db);
  await db.destroy();
  expect(handle.isOpen).toBe(false);
});
