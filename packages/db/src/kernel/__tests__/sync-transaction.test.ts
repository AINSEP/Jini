import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { withSyncSqliteTransaction } from "../../core/sync-transaction.js";

describe("synchronous SQLite transactions", () => {
  test("rolls back a failed savepoint and lets the outer transaction commit", () => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
    const result = withSyncSqliteTransaction({ db, work: () => {
      db.exec("INSERT INTO entries VALUES (1)");
      expect(() => withSyncSqliteTransaction({ db, work: () => {
        db.exec("INSERT INTO entries VALUES (2)");
        throw new Error("inner failure");
      } })).toThrow("inner failure");
      return withSyncSqliteTransaction({ db, work: () => {
        db.exec("INSERT INTO entries VALUES (3)");
        return "committed";
      } });
    } });
    expect(result).toBe("committed");
    expect(db.prepare("SELECT id FROM entries ORDER BY id").all()).toEqual([{ id: 1 }, { id: 3 }]);
  });

  test("rolls back a released savepoint if its outer transaction fails", () => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
    expect(() => withSyncSqliteTransaction({ db, work: () => {
      withSyncSqliteTransaction({ db, work: () => db.exec("INSERT INTO entries VALUES (1)") }, { mode: "savepoint" });
      throw new Error("outer failure");
    } }, { mode: "deferred" })).toThrow("outer failure");
    expect(db.prepare("SELECT id FROM entries").all()).toEqual([]);
  });

  test("propagates the same error object after rolling back a borrowed handle", () => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
    const failure = new Error("caller cancelled");
    const work = () => withSyncSqliteTransaction({ db, work: () => {
      db.exec("INSERT INTO entries VALUES (1)");
      throw failure;
    } });
    const captured = (() => {
      try { work(); } catch (error) { return error; }
    })();
    expect(captured).toBe(failure);
    expect(db.isTransaction).toBe(false);
    expect(db.prepare("SELECT id FROM entries").all()).toEqual([]);
  });

  test("refuses a promise result and rolls back the synchronous writes", () => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
    expect(() => withSyncSqliteTransaction({ db, work: () => {
      db.exec("INSERT INTO entries VALUES (1)");
      return Promise.resolve(1);
    } })).toThrow(TypeError);
    expect(db.prepare("SELECT id FROM entries").all()).toEqual([]);
  });

  test("preserves the error when SQLite already rolled back the transaction", () => {
    using db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY); INSERT INTO entries VALUES (1)");
    expect(() => withSyncSqliteTransaction({ db, work: () => {
      db.exec("INSERT INTO entries VALUES (2); INSERT OR ROLLBACK INTO entries VALUES (1)");
    } })).toThrow("UNIQUE constraint failed: entries.id");
    expect(db.prepare("SELECT id FROM entries").all()).toEqual([{ id: 1 }]);
  });
});
