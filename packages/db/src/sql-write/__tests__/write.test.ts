import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { createApprovalProposalStore } from "@jini-ai/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseQuiescence, createSqliteWriteCommands, type SqliteChangeCard, type SqliteWriteOptions, type SqliteWriteReceipt } from "../index.js";
import { createSqliteWriteTools } from "../../tools/sql-write.js";

let directory: string;
let filePath: string;
let snapshotDirectory: string;
let writer: DatabaseSync;
let approval: ReturnType<typeof createApprovalProposalStore<SqliteChangeCard>>;
const writable = [{ table: "items", columns: ["id", "name"] }, { table: "events", columns: ["id", "label"] }];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sqlite-write-"));
  filePath = join(directory, "data.db");
  snapshotDirectory = join(directory, "backup");
  writer = new DatabaseSync(filePath, { enableForeignKeyConstraints: true });
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, label TEXT);
    CREATE TABLE private_data (id INTEGER PRIMARY KEY, field TEXT);
    CREATE TABLE approvals (id INTEGER PRIMARY KEY, field TEXT);
    CREATE TABLE sequence_data (id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE defaults (id INTEGER PRIMARY KEY, value TEXT UNIQUE ON CONFLICT REPLACE);
    CREATE VIRTUAL TABLE search USING fts5(body);
    INSERT INTO items VALUES (1, 'first'), (2, 'second');
  `);
  approval = createApprovalProposalStore<SqliteChangeCard>({
    ids: { newId: randomUUID },
    responseTool: "reply_to_approval",
    messages: { closed: "closed", pending: "pending", missing: "missing" },
    scheduler: {
      schedule: ({ callback, delayMs }) => setTimeout(callback, delayMs),
      cancel: ({ handle }) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
});

afterEach(() => {
  if (writer.isOpen) writer.close();
  rmSync(directory, { recursive: true, force: true });
});

function commands(options: Partial<SqliteWriteOptions> = {}) {
  return createSqliteWriteCommands({ filePath, snapshotDirectory, approval, writable, readable: writable, foreignKeys: true, ...options });
}

function field(id = 1): unknown {
  return writer.prepare("SELECT name FROM items WHERE id = ?").get(id)?.name;
}

async function cardFor<T>(work: Promise<T>) {
  const early = work.then(() => { throw new Error("Command finished before its approval card."); });
  const appeared = new Promise<void>((resolve) => {
    if (approval.getSnapshot().pending) return resolve();
    const unsubscribe = approval.subscribe({ listener: () => {
      if (!approval.getSnapshot().pending) return;
      unsubscribe();
      resolve();
    } });
    void work.catch(() => unsubscribe());
  });
  await Promise.race([appeared, early]);
  return approval.getSnapshot().pending!;
}

async function approvedWrite(sql: string, mount = commands()): Promise<SqliteWriteReceipt> {
  const execution = mount.write(sql);
  const card = await cardFor(execution);
  await approval.respond({ approvalId: card.approvalId, approved: true }, { source: "human" });
  const result = await execution;
  if ("cancelled" in result) throw new Error(result.note);
  return result;
}

describe("approved SQLite edits", () => {
  it("checks the current scheduled approval against the exact SQL and database on each run", async () => {
    const sql = "UPDATE items SET name = 'scheduled' WHERE id = 1";
    let approved: string | null = sql;
    const mount = commands({
      readScheduledApproval: async key => {
        expect(key.filePath).toBe(filePath);
        return key.scheduleId === "daily" && approved !== null ? { sql: approved } : null;
      },
    });
    const daily = { scheduleId: "daily" };
    await expect(commands().write(sql, daily)).resolves.toMatchObject({ cancelled: true });
    await expect(mount.write(sql, { scheduleId: "other" })).resolves.toMatchObject({ cancelled: true });
    await expect(mount.write(sql + " ", daily)).resolves.toMatchObject({ cancelled: true });
    expect(field()).toBe("first");
    await expect(mount.write(sql, daily)).resolves.toHaveProperty("snapshotId");
    expect(field()).toBe("scheduled");
    const changed = sql.replace("scheduled", "changed");
    await expect(mount.write(changed, daily)).resolves.toMatchObject({ cancelled: true });
    expect(field()).toBe("scheduled");
    approved = changed;
    await expect(mount.write(changed, daily)).resolves.toHaveProperty("snapshotId");
    expect(field()).toBe("changed");
    approved = null;
    await expect(mount.write(changed, daily)).resolves.toMatchObject({ cancelled: true });
    expect(approval.getSnapshot().pending).toBeNull();
  });

  it.each([
    ["SELECT", "SELECT id FROM items", /only INSERT, UPDATE or DELETE/],
    ["schema change", "CREATE TABLE another (id)", /only INSERT, UPDATE or DELETE/],
    ["attach", "ATTACH ':memory:' AS other", /only INSERT, UPDATE or DELETE/],
    ["extension", "UPDATE items SET name = load_extension('example')", /function is not permitted/],
    ["pragma", "PRAGMA foreign_keys=OFF", /only INSERT, UPDATE or DELETE/],
    ["vacuum", "VACUUM", /only INSERT, UPDATE or DELETE/],
    ["transaction", "BEGIN IMMEDIATE", /only INSERT, UPDATE or DELETE/],
    ["explain", "EXPLAIN DELETE FROM items", /only INSERT, UPDATE or DELETE/],
    ["second statement", "UPDATE items SET name = 'new'; DELETE FROM items;", /after the first statement/],
    ["trailing text", "UPDATE items SET name = 'new'; /* trailing */", /after the first statement/],
    ["unlisted table", "DELETE FROM private_data", /allowed ordinary writable table/],
    ["unlisted column", "UPDATE items SET id = 5", /column is not on the writable list/],
    ["protected table", "DELETE FROM approvals", /allowed ordinary writable table/],
    ["custom protected table", "UPDATE events SET label = 'blocked'", /allowed ordinary writable table/],
    ["schema table", "DELETE FROM sqlite_sequence", /allowed ordinary writable table/],
    ["virtual table", "INSERT INTO search VALUES ('blocked')", /allowed ordinary writable table/],
    ["shadow table", "DELETE FROM search_content", /system or shadow table/],
    ["SQLite sequence update", "INSERT INTO sequence_data DEFAULT VALUES", /protected SQLite sequence/],
    ["partial insert", "INSERT INTO items (name) VALUES ('new')", /grant for every column/],
    ["partial delete", "DELETE FROM items", /grant for every column/],
    ["read outside grants", "UPDATE items SET name = (SELECT field FROM private_data)", /outside the SQLite grants/],
    ["replace strategy", "INSERT OR REPLACE INTO items VALUES (1, 'new')", /REPLACE conflict strategy/],
    ["replace schema", "INSERT INTO defaults VALUES (1, 'a')", /allowed ordinary writable table/],
  ])("refuses %s before issuing approval", async (_case, sql, error) => {
    const mount = commands({
      protectedTables: ["events"],
      writable: [{ table: "items", columns: ["name"] },
        { table: "approvals", columns: ["id", "field"] },
        { table: "events", columns: ["id", "label"] },
        { table: "sqlite_sequence", columns: ["name", "seq"] },
        { table: "search", columns: ["body"] },
        { table: "search_content", columns: ["id", "c0"] },
        { table: "sequence_data", columns: ["id"] },
        { table: "defaults", columns: ["id", "value"] },
      ],
    });
    await expect(mount.write(sql)).rejects.toThrow(error);
    expect(approval.getSnapshot().pending).toBeNull();
    expect(field()).toBe("first");
  });

  it("grants no mutations with an empty write list", async () => {
    await expect(commands({ writable: [] }).write("DELETE FROM items")).rejects.toThrow(/allowed ordinary writable table/);
  });

  it("previews the whole SQL, redacts samples, and rolls back before displaying the card", async () => {
    const sql = "WITH patch(x) AS (SELECT 'example-exact-secret') UPDATE items SET name = (SELECT x FROM patch) WHERE id = 1";
    const work = commands({ exactSecrets: ["example-exact-secret"] }).write(sql);
    const { approvalId, description } = await cardFor(work);
    expect(description).toMatchObject({
      kind: "sqlite-write", sql, expiresAt: expect.any(String), restore: expect.stringContaining("snapshot"),
      effect: {
        tables: [{ table: "items", insert: 0, update: 1, delete: 0 }],
        directRows: 1, indirectRows: 0,
        samples: [{ table: "items", operation: "update", before: { id: "1", name: "first" }, after: { id: "1", name: "[REDACTED:exact_secret]" } }],
      },
    });
    expect(field()).toBe("first");
    await expect(approval.respond({ approvalId, approved: true })).rejects.toThrow(/cannot answer its own approval card/);
    await approval.respond({ approvalId, approved: false }, { source: "human" });
    await expect(work).resolves.toMatchObject({ cancelled: true });
    expect(field()).toBe("first");
    expect(readdirSync(directory)).not.toContain("backup");
  });

  it("expires a pending card and refuses its later reply", async () => {
    const work = commands({ approvalTimeoutMs: 50 }).write("UPDATE items SET name = 'new' WHERE id = 1");
    const { approvalId } = await cardFor(work);
    await expect(work).resolves.toEqual({ cancelled: true, note: "Approval expired. Nothing was changed." });
    await expect(approval.respond({ approvalId, approved: true }, { source: "human" })).rejects.toThrow("missing");
    expect(field()).toBe("first");
  });

  it("counts allowed trigger and cascade writes during dry run and application", async () => {
    writer.exec(`
      CREATE TABLE detail (id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE);
      INSERT INTO detail VALUES (1);
      CREATE TRIGGER item_removed AFTER DELETE ON items BEGIN INSERT INTO events VALUES (OLD.id, 'removed'); END;
    `);
    const grants = [...writable, { table: "detail", columns: ["id"] }];
    const mount = commands({ writable: grants, readable: grants });
    const work = mount.write("DELETE FROM items WHERE id = 1");
    const { approvalId, description } = await cardFor(work);
    expect(description).toMatchObject({ effect: {
      directRows: 1, indirectRows: 2,
      tables: expect.arrayContaining([
        { table: "items", insert: 0, update: 0, delete: 1 },
        { table: "events", insert: 1, update: 0, delete: 0 },
        { table: "detail", insert: 0, update: 0, delete: 1 },
      ]),
    } });
    expect(field()).toBe("first");
    expect(writer.prepare("SELECT * FROM events").all()).toEqual([]);
    expect(writer.prepare("SELECT * FROM detail").all()).toHaveLength(1);
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    await expect(work).resolves.toMatchObject({ snapshotId: expect.any(String) });
    expect(field()).toBeUndefined();
    expect(writer.prepare("SELECT label FROM events").get()?.label).toBe("removed");
    expect(writer.prepare("SELECT * FROM detail").all()).toEqual([]);
  });

  it.each(["trigger", "cascade"])("refuses %s writes to unlisted tables", async (origin) => {
    if (origin === "trigger") writer.exec("CREATE TRIGGER change_private AFTER DELETE ON items BEGIN INSERT INTO private_data VALUES (OLD.id, 'changed'); END");
    else writer.exec("CREATE TABLE detail (id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE); INSERT INTO detail VALUES (1)");
    const readable = [...writable, { table: "detail", columns: ["id"] }, { table: "private_data", columns: ["id", "field"] }];
    await expect(commands({ readable }).write("DELETE FROM items WHERE id = 1")).rejects.toThrow(/allowed ordinary writable table/);
    expect(approval.getSnapshot().pending).toBeNull();
    expect(field()).toBe("first");
  });

  it("uses the host foreign key setting", async () => {
    writer.exec("PRAGMA foreign_keys = OFF; CREATE TABLE detail (id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE); INSERT INTO detail VALUES (1)");
    const receipt = await approvedWrite("DELETE FROM items WHERE id = 1", commands({ foreignKeys: false }));
    expect(receipt.effect.indirectRows).toBe(0);
    expect(writer.prepare("SELECT id FROM detail").get()?.id).toBe(1);
  });

  it("refuses a busy writer before issuing an approval", async () => {
    writer.exec("BEGIN IMMEDIATE");
    await expect(commands().write("UPDATE items SET name = 'new' WHERE id = 1")).rejects.toThrow(/database is busy/);
    writer.exec("ROLLBACK");
    expect(approval.getSnapshot().pending).toBeNull();
  });

  it("refuses a triggered REPLACE and a triggered update of an unlisted column", async () => {
    writer.exec("CREATE TRIGGER replace_event AFTER UPDATE ON items BEGIN REPLACE INTO events VALUES (1, 'replacement'); END");
    await expect(commands().write("UPDATE items SET name = 'new' WHERE id = 1")).rejects.toThrow(/REPLACE conflict strategy/);
    writer.exec("DROP TRIGGER replace_event; CREATE TRIGGER update_event AFTER UPDATE ON items BEGIN UPDATE events SET id = 3; END");
    const mount = commands({ writable: [writable[0]!, { table: "events", columns: ["label"] }] });
    await expect(mount.write("UPDATE items SET name = 'new' WHERE id = 1")).rejects.toThrow(/column is not on the writable list/);
  });

  it("caps total changed rows and uncapped recursive computation", async () => {
    await expect(commands({ maxRows: 1 }).write("UPDATE items SET name = 'new'")).rejects.toThrow(/1 changed-row limit/);
    const sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) UPDATE items SET name = (SELECT sum(i) FROM n) WHERE id = 1";
    await expect(commands({ timeoutMs: 900 }).write(sql)).rejects.toThrow(/interrupted.*900 ms/);
    expect(field()).toBe("first");
  });

  it("refuses post-preview data drift even if the expected row count is unchanged", async () => {
    const work = commands().write("UPDATE items SET name = 'new' WHERE id = 1");
    const { approvalId } = await cardFor(work);
    writer.exec("UPDATE items SET name = 'outside change' WHERE id = 2");
    const refused = expect(work).rejects.toThrow(/database changed since preview/);
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    await refused;
    expect(field()).toBe("first");
    expect(field(2)).toBe("outside change");
    expect(readdirSync(directory)).not.toContain("backup");
  });

  it("rolls back an effect change when the underlying state is unchanged", async () => {
    const work = commands().write("UPDATE items SET name = unixepoch('now') WHERE id = 1");
    const { approvalId } = await cardFor(work);
    await delay(1100);
    const refused = expect(work).rejects.toThrow(/write effect changed since preview/);
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    await refused;
    expect(field()).toBe("first");
  });

  it("applies CTE upserts only once and takes a recoverable pre-write snapshot", async () => {
    const sql = "WITH patch(v) AS (SELECT 'changed') INSERT INTO items VALUES (1, (SELECT v FROM patch)) ON CONFLICT(id) DO UPDATE SET name = excluded.name";
    const mount = commands();
    const work = mount.write(sql);
    const { approvalId } = await cardFor(work);
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    await expect(approval.respond({ approvalId, approved: true }, { source: "human" })).rejects.toThrow("missing");
    const receipt = await work;
    if ("cancelled" in receipt) throw new Error(receipt.note);
    expect(receipt.effect.tables).toEqual([{ table: "items", insert: 0, update: 1, delete: 0 }]);
    expect(receipt.effect).not.toHaveProperty("samples");
    expect(field()).toBe("changed");
    const subdirectory = readdirSync(snapshotDirectory)[0]!;
    const snapshot = new DatabaseSync(join(snapshotDirectory, subdirectory, receipt.snapshotId + ".sqlite"), { readOnly: true });
    try {
      expect(snapshot.prepare("SELECT name FROM items WHERE id = 1").get()?.name).toBe("first");
    } finally {
      snapshot.close();
    }
  });

  it("refuses to write if a verified snapshot cannot be retained", async () => {
    mkdirSync(snapshotDirectory);
    rmSync(snapshotDirectory, { recursive: true });
    writeFileSync(snapshotDirectory, "not a directory");
    const work = commands().write("UPDATE items SET name = 'new' WHERE id = 1");
    const { approvalId } = await cardFor(work);
    const refused = expect(work).rejects.toThrow(/verified SQLite recovery snapshot/);
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    await refused;
    expect(field()).toBe("first");
  });

  it("requires a separate restore approval, saves the live state and reopens host connections", async () => {
    const mount = commands({ snapshotKeepCount: 1, withDatabaseQuiesced: async (restore) => {
      writer.close();
      try { return await restore(); }
      finally { writer = new DatabaseSync(filePath); }
    } });
    const original = await approvedWrite("UPDATE items SET name = 'updated' WHERE id = 1", mount);
    const work = mount.restore(original.snapshotId);
    const { approvalId, description } = await cardFor(work);
    expect(description).toMatchObject({ kind: "sqlite-restore", snapshotId: original.snapshotId, warning: expect.stringContaining("will be lost") });
    expect(writer.isOpen).toBe(true);
    expect(field()).toBe("updated");
    await approval.respond({ approvalId, approved: true }, { source: "human" });
    const restored = await work;
    if ("cancelled" in restored) throw new Error(restored.note);
    expect(restored.restored).toBe(original.snapshotId);
    expect(field()).toBe("first");
    const subdirectory = readdirSync(snapshotDirectory)[0]!;
    const snapshot = new DatabaseSync(join(snapshotDirectory, subdirectory, restored.snapshotId + ".sqlite"), { readOnly: true });
    try {
      expect(snapshot.prepare("SELECT name FROM items WHERE id = 1").get()?.name).toBe("updated");
    } finally {
      snapshot.close();
    }
  });

  it("restores through the shared quiescence helper with two live connections", async () => {
    let reader = new DatabaseSync(filePath, { readOnly: true });
    const previousWriter = writer;
    const previousReader = reader;
    const lifecycle = createDatabaseQuiescence({ connections: [
      { close: () => writer.close(), reopen: () => { writer = new DatabaseSync(filePath); } },
      { close: () => reader.close(), reopen: () => { reader = new DatabaseSync(filePath, { readOnly: true }); } },
    ] });
    try {
      const mount = commands({ withDatabaseQuiesced: lifecycle.withDatabaseQuiesced });
      const changed = await approvedWrite("UPDATE items SET name = 'updated' WHERE id = 1", mount);
      let finishReading!: () => void;
      const inFlight = new Promise<void>(resolve => { finishReading = resolve; });
      const reading = lifecycle.runWithDatabase(async () => {
        await inFlight;
        return reader.prepare("SELECT name FROM items WHERE id = 1").get()?.name;
      });
      try {
        const restore = mount.restore(changed.snapshotId);
        const card = await cardFor(restore);
        await approval.respond({ approvalId: card.approvalId, approved: true }, { source: "human" });
        expect(previousWriter.isOpen).toBe(true);
        expect(previousReader.isOpen).toBe(true);
        finishReading();
        await expect(reading).resolves.toBe('updated');
        await expect(restore).resolves.toMatchObject({ restored: changed.snapshotId });
      } finally {
        finishReading();
        await reading;
      }
      expect(previousWriter.isOpen).toBe(false);
      expect(previousReader.isOpen).toBe(false);
      await expect(lifecycle.runWithDatabase(() => field())).resolves.toBe('first');
      await expect(lifecycle.runWithDatabase(() => reader.prepare("SELECT name FROM items WHERE id = 1").get()?.name)).resolves.toBe('first');
    } finally {
      if (reader.isOpen) reader.close();
    }
  });

  it("retains only the configured number of snapshots and reports a missing restore point", async () => {
    const mount = commands({ snapshotKeepCount: 1, withDatabaseQuiesced: async (restore) => restore() });
    const first = await approvedWrite("UPDATE items SET name = 'updated' WHERE id = 1", mount);
    const next = await approvedWrite("UPDATE items SET name = 'latest' WHERE id = 1", mount);
    const subdirectory = readdirSync(snapshotDirectory)[0]!;
    const snapshots = readdirSync(join(snapshotDirectory, subdirectory)).filter(name => name.endsWith(".sqlite"));
    expect(snapshots).toEqual([next.snapshotId + ".sqlite"]);
    await expect(mount.restore(first.snapshotId)).rejects.toThrow(/unavailable or has been pruned/);
  });

  it("enforces total snapshot bytes independently of the count limit", async () => {
    const pages = Number(writer.prepare("PRAGMA page_count").get()?.page_count);
    const pageSize = Number(writer.prepare("PRAGMA page_size").get()?.page_size);
    const mount = commands({ snapshotKeepCount: 5, snapshotKeepBytes: pages * pageSize });
    await approvedWrite("UPDATE items SET name = 'updated' WHERE id = 1", mount);
    const second = await approvedWrite("UPDATE items SET name = 'latest' WHERE id = 1", mount);
    const subdirectory = readdirSync(snapshotDirectory)[0]!;
    expect(readdirSync(join(snapshotDirectory, subdirectory))).toEqual([second.snapshotId + ".sqlite"]);
  });

  it("refuses restore without a host connection lifecycle", async () => {
    const mount = commands();
    const { snapshotId } = await approvedWrite("UPDATE items SET name = 'updated' WHERE id = 1", mount);
    await expect(mount.restore(snapshotId)).rejects.toThrow(/closes and reopens the live database connections/);
    expect(approval.getSnapshot().pending).toBeNull();
    expect(field()).toBe("updated");
  });

  it("registers write and restore tools with direct approval metadata", () => {
    expect(createSqliteWriteTools(commands()).map(({ descriptor }) => [descriptor.id, descriptor.readOnly, descriptor.metadata?.approval]))
      .toEqual([
        ["sqlite_write", false, { class: "edit", confirmation: "direct" }],
        ["sqlite_restore_snapshot", false, { class: "edit", confirmation: "direct" }],
      ]);
  });
});
