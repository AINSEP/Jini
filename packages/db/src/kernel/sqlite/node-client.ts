/**
 * @file A `node:sqlite` client with the better-sqlite3 behaviour callers branch on: statement
 * metadata, raw and plucked rows, `Buffer` blobs, `SqliteError` codes, `serialize` and open options.
 * `openNodeSqlite` (`../../sqlite/node-driver.ts`) stays the plain handle with native values.
 * Not covered: `safeIntegers`, `expand`, `bind`, `aggregate`, `table`, `loadExtension`, and `Buffer`
 * arguments to user functions (they arrive as `Uint8Array`). There is no better-sqlite3 fallback.
 * Left to `node:sqlite`, missing named and positional bindings become SQL NULL. The native statement
 * API does not expose binding metadata for validation before execution, so this client reads the
 * parameters from the SQL and throws `SqliteMissingParameterError` instead.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from "node:sqlite";

import type { SqliteOpenOptions, SqliteSyncClient, SqliteSyncStatement } from "@jini-ai/core/contracts/storage";

import { bindings, openNodeDatabase, transaction } from "../../sqlite/node-driver.js";
import { copySqliteInto } from "./ops.js";
import { assertParametersBound, statementParameters, type StatementParameters } from "./statement-parameters.js";

export interface NodeSqliteClientOptions extends SqliteOpenOptions {
  /** How long to wait on a locked database, in milliseconds. Default 5000. */
  readonly timeout?: number;
}

export type NodeSqliteClientStatement<Parameters extends unknown[] = unknown[], Result = unknown> =
  SqliteSyncStatement<Parameters, Result> & {
    columns(): ReturnType<StatementSync["columns"]>;
    /** Rows as arrays, keeping same-named columns apart. */
    raw(enabled?: boolean): NodeSqliteClientStatement<Parameters, Result>;
    /** Only the first column of each row. */
    pluck(enabled?: boolean): NodeSqliteClientStatement<Parameters, Result>;
  };

export interface NodeSqliteClient extends SqliteSyncClient {
  readonly readonly: boolean;
  prepare<Parameters extends unknown[] | object = unknown[], Result = unknown>(source: string):
    Parameters extends unknown[] ? NodeSqliteClientStatement<Parameters, Result> : NodeSqliteClientStatement<[Parameters], Result>;
  serialize(options?: { attached?: string }): Buffer;
  function(name: string, options: NodeSqliteFunctionOptions | NodeSqliteFunction, fn?: NodeSqliteFunction): NodeSqliteClient;
}

type NodeSqliteFunction = (...args: never[]) => unknown;
type NativeFunction = (...args: SQLOutputValue[]) => SQLInputValue;
interface NodeSqliteFunctionOptions { readonly deterministic?: boolean; readonly directOnly?: boolean; readonly varargs?: boolean }

// Newer than the oldest supported Node, so each is checked before use.
type Handle = DatabaseSync & { serialize?(name?: string): Uint8Array; deserialize?(data: Uint8Array): void };
type Statement = StatementSync & {
  setReturnArrays?(enabled: boolean): void;
  setAllowUnknownNamedParameters?(enabled: boolean): void;
};

// SQLite's primary result codes, by number.
const PRIMARY = ["OK", "ERROR", "INTERNAL", "PERM", "ABORT", "BUSY", "LOCKED", "NOMEM", "READONLY", "INTERRUPT", "IOERR",
  "CORRUPT", "NOTFOUND", "FULL", "CANTOPEN", "PROTOCOL", "EMPTY", "SCHEMA", "TOOBIG", "CONSTRAINT", "MISMATCH", "MISUSE",
  "NOLFS", "AUTH", "FORMAT", "RANGE", "NOTADB"];
const EXTENDED: Readonly<Record<number, string>> = {
  261: "BUSY_RECOVERY", 517: "BUSY_SNAPSHOT", 275: "CONSTRAINT_CHECK", 531: "CONSTRAINT_COMMITHOOK",
  787: "CONSTRAINT_FOREIGNKEY", 1043: "CONSTRAINT_FUNCTION", 1299: "CONSTRAINT_NOTNULL", 1555: "CONSTRAINT_PRIMARYKEY",
  1811: "CONSTRAINT_TRIGGER", 2067: "CONSTRAINT_UNIQUE", 2323: "CONSTRAINT_VTAB", 2579: "CONSTRAINT_ROWID",
};

/** Name a native error the way better-sqlite3 does, keeping `errcode`. Anything unknown is untouched. */
function rethrow(error: unknown): never {
  const errcode = (error as { errcode?: unknown } | null | undefined)?.errcode;
  if (error instanceof Error && typeof errcode === "number" && errcode > 0) {
    const code = EXTENDED[errcode] ?? PRIMARY[errcode & 255];
    if (code !== undefined) Object.assign(error, { name: "SqliteError", code: `SQLITE_${code}` });
  }
  throw error;
}

function checked<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    rethrow(error);
  }
}

const cell = (value: unknown): unknown => (value instanceof Uint8Array ? Buffer.from(value) : value);

type RowMode = "object" | "raw" | "pluck";

function shapeRow(row: unknown, mode: RowMode): unknown {
  if (row === undefined) return undefined;
  if (Array.isArray(row)) return mode === "pluck" ? cell(row[0]) : row.map(cell);
  return Object.fromEntries(Object.entries(row as object).map(([key, value]) => [key, cell(value)]));
}

function clientStatement(statement: Statement): NodeSqliteClientStatement {
  // better-sqlite3 ignores extra keys. A misspelt one still fails: the real parameter is missing.
  if (statement.setAllowUnknownNamedParameters !== undefined) statement.setAllowUnknownNamedParameters(true);
  let mode: RowMode = "object";
  const setMode = (next: RowMode) => {
    if (statement.setReturnArrays === undefined) {
      throw Object.assign(new Error("raw() and pluck() need a newer Node: its node:sqlite has no setReturnArrays"), { code: "NODE_SQLITE_UNSUPPORTED" });
    }
    statement.setReturnArrays(next !== "object");
    mode = next;
    return client;
  };
  let parameters: StatementParameters | undefined;
  const bound = (values: unknown[]) => {
    const args = bindings(values);
    parameters ??= statementParameters(statement.sourceSQL);
    assertParametersBound(parameters, args);
    return args;
  };
  const client: NodeSqliteClientStatement = {
    get reader() { return statement.columns().length > 0; },
    columns: () => statement.columns(),
    raw: (enabled = true) => setMode(enabled ? "raw" : "object"),
    pluck: (enabled = true) => setMode(enabled ? "pluck" : "object"),
    run: (...values) => checked(() => statement.run(...bound(values))),
    get: (...values) => checked(() => shapeRow(statement.get(...bound(values)), mode)),
    all: (...values) => checked(() => statement.all(...bound(values))).map((row) => shapeRow(row, mode)),
    *iterate(...values) {
      try {
        for (const row of statement.iterate(...bound(values))) yield shapeRow(row, mode);
      } catch (error) {
        rethrow(error);
      }
    },
  };
  return client;
}

/** Refuse async work, which would run after the transaction had already committed. */
function synchronousOnly<Args extends unknown[], Result>(body: (...args: Args) => Result): (...args: Args) => Result {
  return (...args) => {
    const result = body(...args);
    if (typeof (result as PromiseLike<unknown> | null | undefined)?.then === "function") {
      throw new TypeError("Transaction function cannot return a promise");
    }
    return result;
  };
}

function checkedTransaction<Args extends unknown[], Result>(db: DatabaseSync, body: (...args: Args) => Result) {
  const native = transaction(db, synchronousOnly(body));
  const wrap = (run: (...args: Args) => Result) => (...args: Args) => checked(() => run(...args));
  return Object.assign(wrap(native), { deferred: wrap(native.deferred), immediate: wrap(native.immediate), exclusive: wrap(native.exclusive) });
}

function serializeDatabase(db: Handle, attached: string): Buffer {
  if (db.serialize !== undefined) return Buffer.from(db.serialize(attached));
  if (attached !== "main") {
    throw Object.assign(new Error("Serializing an attached database needs a newer Node: its node:sqlite has no serialize"), { code: "NODE_SQLITE_UNSUPPORTED" });
  }
  const directory = mkdtempSync(join(tmpdir(), "jini-sqlite-"));
  try {
    const targetPath = join(directory, "copy.db");
    copySqliteInto({ source: db, targetPath });
    return readFileSync(targetPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

interface Opened { readonly db: Handle; readonly name: string; readonly memory: boolean; readonly directory?: string }

function openPath(source: string, options: NodeSqliteClientOptions): Opened {
  const name = source.trim();
  const memory = name === ":memory:" || name === "";
  // Resolving keeps a literal file name literal: SQLite would otherwise read a `file:` prefix as a URI.
  return { db: openNodeDatabase(memory ? name : resolve(name), options), name, memory };
}

/** `deserialize` always gives a writable database, so a read-only snapshot goes through a private file. */
function openSnapshot(source: Buffer, options: NodeSqliteClientOptions): Opened {
  if (options.readonly !== true) {
    const db: Handle = openNodeDatabase(":memory:");
    if (db.deserialize !== undefined) {
      try {
        db.deserialize(source);
      } catch (error) {
        db.close();
        throw error;
      }
      return { db, name: ":memory:", memory: true };
    }
    db.close();
  }
  const directory = mkdtempSync(join(tmpdir(), "jini-sqlite-"));
  try {
    const file = join(directory, "snapshot.db");
    writeFileSync(file, source, { mode: 0o600 });
    return { db: openNodeDatabase(file, options), name: ":memory:", memory: true, directory };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function busyTimeout(timeout: number): string {
  if (!Number.isSafeInteger(timeout) || timeout < 0) throw new TypeError("The timeout option must be a non-negative integer");
  return `PRAGMA busy_timeout = ${timeout}`;
}

function nodeClient({ db, name, memory, directory }: Opened, readonly: boolean): NodeSqliteClient {
  const prepare = (source: string) => checked(() => clientStatement(db.prepare(source)));
  const client: NodeSqliteClient = {
    name,
    memory,
    readonly,
    get open() { return db.isOpen; },
    get inTransaction() { return db.isOpen && db.isTransaction; },
    prepare: prepare as NodeSqliteClient["prepare"],
    exec: (source) => {
      checked(() => db.exec(source));
      return client;
    },
    pragma(source, options) {
      const statement = prepare(`PRAGMA ${source}`);
      return options?.simple ? statement.pluck().get() : statement.all();
    },
    transaction: (body) => checkedTransaction(db, body),
    async backup(destination) {
      const { backup } = await import("node:sqlite");
      const totalPages = await backup(db, destination).catch(rethrow);
      return { totalPages, remainingPages: 0 };
    },
    serialize: ({ attached = "main" } = {}) => checked(() => serializeDatabase(db, attached)),
    function(functionName, options, fn) {
      if (typeof options === "function") db.function(functionName, options as NativeFunction);
      else if (fn !== undefined) db.function(functionName, options, fn as NativeFunction);
      else throw new TypeError(`SQLite function ${functionName} needs a callback`);
      return client;
    },
    close() {
      if (db.isOpen) db.close();
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
      return client;
    },
  };
  return client;
}

/**
 * Open a `node:sqlite` database that behaves like a better-sqlite3 one.
 *
 * @param source a file path, `:memory:`, or the bytes of a database (a snapshot).
 * @throws {Error} with `code` `SQLITE_*` when SQLite refuses the open, for example `SQLITE_CANTOPEN`
 *   for a missing file with `fileMustExist` or `readonly`.
 */
export function openNodeSqliteClient(source: string | Buffer, options: NodeSqliteClientOptions = {}): NodeSqliteClient {
  const pragma = busyTimeout(options.timeout ?? 5000);
  return checked(() => {
    const opened = typeof source === "string" ? openPath(source, options) : openSnapshot(source, options);
    const client = nodeClient(opened, options.readonly === true);
    try {
      opened.db.exec(pragma);
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  });
}
