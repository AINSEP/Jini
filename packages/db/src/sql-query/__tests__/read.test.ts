import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqliteReadQuery, type SqliteReadQueryOptions } from "../index.js";
import { createSqliteReadQueryTools } from "../../tools/sql-query.js";

let directory: string;
let filePath: string;
let writer: DatabaseSync;
const readable = [{ table: "items", columns: ["id", "name"] }, { table: "labels", columns: ["id", "label"] }];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sqlite-read-"));
  filePath = join(directory, "data.db");
  writer = new DatabaseSync(filePath);
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, private_note TEXT);
    CREATE TABLE labels (id INTEGER PRIMARY KEY, label TEXT);
    CREATE TABLE hidden (id INTEGER PRIMARY KEY);
    CREATE VIEW item_view AS SELECT name FROM items;
    CREATE VIRTUAL TABLE search USING fts5(content);
    INSERT INTO items VALUES (1, 'first', 'private'), (2, 'second', 'private');
    INSERT INTO labels VALUES (1, 'A'), (2, 'B');
  `);
});

afterEach(() => {
  writer.close();
  rmSync(directory, { recursive: true, force: true });
});

function mount(options: Partial<SqliteReadQueryOptions> = {}) {
  return createSqliteReadQuery({ filePath, readable, ...options });
}

describe("SQLite read projection", () => {
  it("lists effective grants and joins two approved tables while the writer remains open", async () => {
    const read = mount();
    expect(await read.list()).toEqual(expect.arrayContaining(readable));
    expect(await read.query(`
      WITH a AS (SELECT id, name FROM items)
      SELECT a.name, labels.label FROM a JOIN labels USING (id) ORDER BY a.id;
    `)).toEqual({ columns: ["name", "label"], rows: [["first", "A"], ["second", "B"]], truncated: null });
  });

  it.each([
    ["unlisted table", "SELECT 1 FROM hidden", /allowed ordinary table/],
    ["join", "SELECT items.name FROM items LEFT JOIN hidden USING (id)", /allowed ordinary table/],
    ["subquery", "SELECT name FROM items WHERE id IN (SELECT id FROM hidden)", /allowed ordinary table/],
    ["CTE", "WITH a AS (SELECT id FROM hidden) SELECT id FROM a", /allowed ordinary table/],
    ["view", "SELECT name FROM item_view", /views are disabled/],
    ["table-valued function", "SELECT value FROM json_each('[1]')", /allowed ordinary table/],
    ["pragma table-valued function", "SELECT name FROM pragma_table_info('items')", /allowed ordinary table|pragmas are disabled/],
    ["pragma", "PRAGMA table_info(items)", /only a SELECT/],
    ["schema table", "SELECT name FROM main.sqlite_schema", /allowed ordinary table/],
    ["attached database", "SELECT name FROM other.items", /outside the main database/],
    ["virtual table", "SELECT content FROM search", /allowed ordinary table/],
    ["shadow table", "SELECT c0 FROM search_content", /allowed ordinary table/],
    ["unlisted result column", "SELECT private_note FROM items", /column is not on the readable list/],
    ["unlisted predicate column", "SELECT name FROM items WHERE private_note IS NOT NULL", /column is not on the readable list/],
    ["unlisted join column", "SELECT items.name FROM items JOIN labels ON items.private_note = labels.label", /column is not on the readable list/],
    ["connection function", "SELECT load_extension('example')", /function is not permitted/],
    ["attach", "ATTACH ':memory:' AS other", /only a SELECT/],
    ["write", "DELETE FROM items", /only a SELECT/],
    ["CTE write", "WITH a AS (SELECT 1) UPDATE items SET name = 'changed'", /only a SELECT/],
    ["explain", "EXPLAIN SELECT name FROM items", /only a SELECT/],
    ["values", "WITH a AS (SELECT 1) VALUES (1)", /only a SELECT/],
    ["second statement", "SELECT name FROM items; SELECT 2", /after the first statement/],
    ["second statement with comments", "SELECT 1; /* first */ SELECT 2; /* last */", /after the first statement/],
    ["trailing junk", "SELECT 1; invalid", /after the first statement/],
    ["NUL", "SELECT 1;\0SELECT 2", /NUL byte/],
  ])("refuses %s", async (_case, sql, error) => {
    const read = mount({ readable: [...readable,
      { table: "item_view", columns: ["name"] },
      { table: "search", columns: ["content"] },
      { table: "search_content", columns: ["c0"] },
      { table: "sqlite_schema", columns: ["name"] },
      { table: "json_each", columns: ["value"] },
    ] });
    await expect(read.query(sql)).rejects.toThrow(error);
  });

  it("allows SQL comments and zero-column reads over a listed ordinary table", async () => {
    expect(await mount().query("/* start */ SELECT count(*) AS total FROM items; -- end")).toEqual({
      columns: ["total"], rows: [[2]], truncated: null,
    });
  });

  it("grants no table access for an empty list", async () => {
    const read = mount({ readable: [] });
    expect(await read.list()).toEqual([]);
    await expect(read.query("SELECT count(*) FROM items")).rejects.toThrow(/allowed ordinary table/);
  });

  it("redacts values and column labels, preserving duplicate result labels", async () => {
    writer.prepare("UPDATE items SET name = ? WHERE id = 1").run("example-exact-secret");
    const read = mount({ exactSecrets: ["example-exact-secret"] });
    const result = await read.query("SELECT name AS 'example-exact-secret', name AS 'example-exact-secret' FROM items WHERE id = 1");
    expect(result.columns).toEqual(["[REDACTED:exact_secret]", "[REDACTED:exact_secret]"]);
    expect(result.rows).toEqual([["[REDACTED:exact_secret]", "[REDACTED:exact_secret]"]]);
  });

  it("reports row and serialized byte truncation", async () => {
    expect(await mount({ maxRows: 1 }).query("SELECT id FROM items ORDER BY id")).toEqual({
      columns: ["id"], rows: [[1]], truncated: "rows",
    });
    writer.prepare("UPDATE items SET name = ? WHERE id = 2").run("x".repeat(150));
    const result = await mount({ maxBytes: 80 }).query("SELECT name FROM items ORDER BY id");
    expect(result).toEqual({ columns: ["name"], rows: [["first"]], truncated: "bytes" });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(80);
  });

  it("interrupts a running query while the host remains responsive", async () => {
    const read = mount({ timeoutMs: 900 });
    // Confirm this runtime can start the child within the configured deadline.
    expect((await read.query("SELECT 1")).rows).toEqual([[1]]);
    let hostTicked = false;
    const tick = setTimeout(() => { hostTicked = true; }, 100);
    try {
      await expect(read.query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT sum(i) FROM n"))
        .rejects.toThrow(/interrupted.*900 ms/);
      expect(hostTicked).toBe(true);
      expect((await read.query("SELECT id FROM items")).rows).toEqual([[1], [2]]);
    } finally {
      clearTimeout(tick);
    }
  });

  it("registers two card-free read-only tools", () => {
    const tools = createSqliteReadQueryTools(mount());
    expect(tools.map(({ descriptor }) => [descriptor.id, descriptor.readOnly]))
      .toEqual([["sqlite_list_readable", true], ["sqlite_read_query", true]]);
  });
});

it("links child work to the query without sending SQL or error text to telemetry", async () => {
  const traceparent = `00-${"1".repeat(32)}-${"2".repeat(16)}-01`;
  const events: unknown[] = [];
  let active = false;
  const read = mount({ observability: {
    activeTraceparent: () => active ? traceparent : undefined,
    trackDbQuery: () => ({
      run: work => { active = true; try { return work(); } finally { active = false; } },
      end: outcome => { events.push(outcome); },
    }),
    recordFinished: event => { events.push(event); },
  } });
  await read.query("SELECT id FROM items");
  await expect(read.query("SELECT private_note FROM items")).rejects.toThrow();
  expect(events).toMatchObject([
    { name: "sqlite.read", traceparent, failed: false }, { operation: "select" },
    { name: "sqlite.read", traceparent, failed: true }, { operation: "select", error: new Error("SQLite read failed.") },
  ]);
  expect(JSON.stringify(events)).not.toMatch(/items|private_note|SELECT/);
});
