import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { openNodeSqliteClient, SqliteMissingParameterError } from "../sqlite/index.js";
import { assertParametersBound, statementParameters } from "../sqlite/statement-parameters.js";

it("shapes rows, blobs, error codes and transactions like better-sqlite3", () => {
  const db = openNodeSqliteClient(":memory:");
  try {
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, body BLOB)");
    const insert = db.prepare("INSERT INTO entries VALUES (?, ?)");
    insert.run(1, new Uint8Array([7]));
    expect(() => insert.run(1, null)).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_PRIMARYKEY", errcode: 1555 }));
    const select = db.prepare("SELECT id, body FROM entries");
    expect(select.columns().map((column) => column.name)).toEqual(["id", "body"]);
    expect(select.get()).toEqual({ id: 1, body: Buffer.from([7]) });
    expect(select.raw().all()).toEqual([[1, Buffer.from([7])]]);
    expect(select.pluck().get()).toBe(1);
    expect(db.transaction(() => Promise.resolve())).toThrow("cannot return a promise");
    expect(db.inTransaction).toBe(false);
  } finally {
    db.close();
  }
});

it("refuses a call that leaves a parameter unbound, before anything is written", () => {
  const db = openNodeSqliteClient(":memory:");
  try {
    db.exec("CREATE TABLE entries (title TEXT, body TEXT); INSERT INTO entries VALUES ('kept', 'kept')");
    const named = db.prepare<object>("UPDATE entries SET title = :title, body = $body");
    expect(() => named.run({ title: "private value" })).toThrow(expect.objectContaining(
      { parameter: "body", message: 'Missing named parameter "body"', code: "NODE_SQLITE_MISSING_PARAMETER" }));
    const positional = db.prepare("UPDATE entries SET title = ?, body = ?");
    expect(() => positional.run("private value")).toThrow(SqliteMissingParameterError);
    expect(() => positional.run("private value")).toThrow(
      "Too few parameter values were provided: parameter 2 of 2 has no value");
    expect(db.prepare("SELECT title, body FROM entries").get()).toEqual({ title: "kept", body: "kept" });
    // Look-alikes inside strings, quoted names and comments are not parameters, and null is a value.
    const lookalikes = db.prepare(`SELECT ':a ?' AS "@b", 1 AS c$d, :e AS [?f], :e AS g, ? AS h /* ?9 */ -- $i`);
    expect(lookalikes.get({ e: 2 }, null)).toEqual({ "@b": ":a ?", c$d: 1, "?f": 2, g: 2, h: null });
    expect(db.prepare("SELECT ?1 AS a, ?1 AS b").get({ 1: 3 })).toEqual({ a: 3, b: 3 });
    // Extra keys are ignored, so a misspelt key shows up as the real parameter missing.
    expect(db.prepare("SELECT :a AS a").get({ a: 1, extra: 2 })).toEqual({ a: 1 });
    expect(() => named.run({ titel: "private value", body: "private value" })).toThrow(
      expect.objectContaining({ parameter: "title", message: 'Missing named parameter "title"' }));
  } finally {
    db.close();
  }
});

// Checked directly: whether `node:sqlite` binds a `?N` by position depends on the Node version.
it("accepts a numbered parameter by its key or by position", () => {
  const parameters = statementParameters("SELECT ?1, ?2");
  const check = (...values: unknown[]) => () => assertParametersBound(parameters, values);
  expect(check(1, 2)).not.toThrow();
  expect(check({ 1: 1, 2: 2 })).not.toThrow();
  expect(check({ "?2": 2 }, 1)).not.toThrow();
  expect(check(1)).toThrow(expect.objectContaining(
    { parameter: 2, message: "Too few parameter values were provided: parameter 2 of 2 has no value" }));
  expect(check({ 2: 2 })).toThrow(expect.objectContaining({ parameter: 1 }));
  // The positional value goes to `?1`, which leaves `?2` with nothing.
  expect(check({ 1: 1 }, 2)).toThrow(expect.objectContaining({ parameter: 2 }));
});

it("opens a buffer snapshot read-only in a private file that close removes", () => {
  const source = openNodeSqliteClient(":memory:");
  source.exec("CREATE TABLE entries (id INTEGER)");
  const bytes = source.serialize();
  source.close();
  const db = openNodeSqliteClient(bytes, { readonly: true });
  const file = (db.prepare("PRAGMA database_list").get() as { file: string }).file;
  try {
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(() => db.exec("DELETE FROM entries")).toThrow(expect.objectContaining({ code: "SQLITE_READONLY" }));
  } finally {
    db.close();
  }
  expect(existsSync(file)).toBe(false);
});

it("lets SQLite refuse to create a missing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "sqlite-client-"));
  try {
    const file = join(dir, "missing.db");
    expect(() => openNodeSqliteClient(file, { fileMustExist: true })).toThrow(expect.objectContaining({ code: "SQLITE_CANTOPEN" }));
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
