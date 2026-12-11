import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
} from "kysely";
import { TurnLock } from "../turn-lock.js";

export interface NodeSqliteDialectOptions {
  database: DatabaseSync | (() => DatabaseSync | Promise<DatabaseSync>);
  /** Called before the initialized connection is made available to queries. */
  onCreateConnection?: (connection: DatabaseConnection) => void | Promise<void>;
}

function binding(value: unknown): SQLInputValue {
  if (typeof value === "boolean") return Number(value);
  // A leading object would be treated as named bindings by node:sqlite.
  if (value !== null && typeof value === "object" && !ArrayBuffer.isView(value)) {
    throw new TypeError("The node:sqlite dialect requires positional SQLite binding values");
  }
  return value as SQLInputValue;
}

class NodeSqliteConnection implements DatabaseConnection {
  constructor(private readonly database: DatabaseSync) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const statement = this.database.prepare(query.sql);
    const parameters = query.parameters.map(binding);
    if (statement.columns().length > 0) return { rows: statement.all(...parameters) as R[] };
    // Preserve 64-bit row IDs in write metadata while keeping ordinary integer rows numeric.
    statement.setReadBigInts(true);
    const { changes, lastInsertRowid } = statement.run(...parameters);
    return { rows: [], numAffectedRows: BigInt(changes), insertId: BigInt(lastInsertRowid) };
  }

  async *streamQuery<R>(query: CompiledQuery): AsyncIterableIterator<QueryResult<R>> {
    const statement = this.database.prepare(query.sql);
    if (statement.columns().length === 0) {
      throw new Error("The node:sqlite dialect can only stream statements that return rows");
    }
    for (const row of statement.iterate(...query.parameters.map(binding))) {
      yield { rows: [row as R] };
    }
  }
}

class NodeSqliteDriver implements Driver {
  private readonly mutex = new TurnLock();
  private database: DatabaseSync | undefined;
  private connection: DatabaseConnection | undefined;

  constructor(private readonly options: NodeSqliteDialectOptions) {}

  async init(): Promise<void> {
    const { database, onCreateConnection } = this.options;
    const handle = typeof database === "function" ? await database() : database;
    const connection = new NodeSqliteConnection(handle);
    try {
      await onCreateConnection?.(connection);
    } catch (error) {
      // A retry can reopen a factory-owned handle. A supplied handle stays usable for a retry.
      if (typeof database === "function") handle.close();
      throw error;
    }
    this.database = handle;
    this.connection = connection;
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    // Also protect direct Driver users who do not acquire through Kysely's RuntimeDriver.
    await this.mutex.acquire("exclusive");
    if (this.connection === undefined) {
      this.mutex.release("exclusive");
      throw new Error("Initialize the node:sqlite driver before acquiring its connection");
    }
    return this.connection;
  }

  async releaseConnection(): Promise<void> {
    this.mutex.release("exclusive");
  }

  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    // Take the write lock up front for the stores' read-then-write transactions.
    await connection.executeQuery(CompiledQuery.raw("BEGIN IMMEDIATE"));
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("COMMIT"));
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("ROLLBACK"));
  }

  async destroy(): Promise<void> {
    await this.mutex.acquire("exclusive");
    try {
      this.database?.close();
      this.database = undefined;
      this.connection = undefined;
    } finally {
      this.mutex.release("exclusive");
    }
  }
}

/** Kysely's SQLite compiler and adapter over one host-supplied Node SQLite connection. */
export class NodeSqliteDialect implements Dialect {
  #options: NodeSqliteDialectOptions;

  constructor(options: NodeSqliteDialectOptions) {
    this.#options = { ...options };
  }

  createAdapter(): SqliteAdapter {
    return new SqliteAdapter();
  }

  createDriver(): Driver {
    return new NodeSqliteDriver(this.#options);
  }

  createQueryCompiler(): SqliteQueryCompiler {
    return new SqliteQueryCompiler();
  }

  createIntrospector(db: Kysely<unknown>): SqliteIntrospector {
    return new SqliteIntrospector(db);
  }
}
