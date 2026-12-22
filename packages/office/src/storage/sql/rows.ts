import { deserialize, serialize } from 'node:v8';
import { sql, type RawBuilder } from 'kysely';
import { matchRevision, requireRow, validatePageLimit } from '../../core/rows.js';
import { OfficeError } from '../../core/errors.js';
import type {
  HistoryEntry, OfficeRef, OfficeTransaction, OfficeUnitOfWork, Page, RevisionedStore, RowQuery,
  RevisionedTransaction, Versioned,
} from '../../storage.js';

/** Bind query and execute to the same connection as the host-owned write transaction. */
export interface OfficeSqliteKernel {
  readonly dialect: string;
  query<Row>(statement: RawBuilder<Row>): Promise<Row[]>;
  execute(statement: RawBuilder<unknown>): Promise<void>;
  /** Run and commit an independent transaction. Reject active host transactions. */
  transact<T>(work: () => Promise<T>): Promise<T>;
}

export interface SqliteUnitOfWork<Rows> extends OfficeUnitOfWork<Rows> {
  store<Entity extends keyof Rows & string>(entity: Entity): RevisionedStore<Rows[Entity], OfficeRef<Entity>>;
}

export async function migrate(kernel: OfficeSqliteKernel): Promise<void> {
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS office_rows (
    entity TEXT NOT NULL, ref BLOB NOT NULL, content BLOB NOT NULL,
    revision INTEGER NOT NULL, trashed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (entity, ref)
  ) STRICT`);
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS office_history (
    seq INTEGER PRIMARY KEY, entity TEXT NOT NULL, ref BLOB NOT NULL, entry BLOB NOT NULL,
    FOREIGN KEY (entity, ref) REFERENCES office_rows(entity, ref)
  ) STRICT`);
  await kernel.execute(sql`CREATE INDEX IF NOT EXISTS office_history_row ON office_history(entity, ref, seq)`);
}

export async function officeIo<T>(operation: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    // Preserve contract failures across the database and object-store boundaries.
    if (cause instanceof OfficeError) throw cause;
    throw new OfficeError('io-failed', `Office ${operation} failed.`, { cause });
  }
}

function encode(value: unknown): Buffer {
  try {
    return serialize(value);
  } catch (cause) {
    throw new OfficeError('invalid-data', 'Office record data could not be serialized.', { cause });
  }
}

type StoredRow = { ref: Uint8Array; content: Uint8Array; revision: number; trashed: number };

function decode<Row, Ref extends string>(row: StoredRow): Versioned<Row, Ref> {
  return {
    ref: Buffer.from(row.ref).swap16().toString('utf16le') as Ref,
    row: deserialize(row.content) as Row,
    revision: row.revision,
    trashed: Boolean(row.trashed),
  };
}

function queries<Row, Ref extends string>(kernel: OfficeSqliteKernel, entity: string) {
  // Big-endian code units preserve JavaScript ref ordering and round-trip NULs and lone surrogates.
  const key = (ref: Ref) => Buffer.from(ref, 'utf16le').swap16();
  const where = (ref: Ref) => sql`entity = ${entity} AND ref = ${key(ref)}`;
  return {
    async read(ref: Ref) {
      const [row] = await kernel.query(sql<StoredRow>`SELECT * FROM office_rows WHERE ${where(ref)}`);
      return row && decode<Row, Ref>(row);
    },
    async list({ after, limit, includeTrashed = false }: RowQuery<Ref>): Promise<Page<Versioned<Row, Ref>, Ref>> {
      // An omitted cursor starts at the beginning, including an empty opaque ref.
      const cursor = after === undefined ? sql`` : sql`AND ref > ${key(after)}`;
      // An extra row is sufficient to determine whether to return the next cursor.
      const page = limit === undefined ? sql`` : sql`LIMIT ${limit + 1}`;
      if (limit !== undefined) validatePageLimit(limit);
      const rows = await kernel.query(sql<StoredRow>`
        SELECT * FROM office_rows WHERE entity = ${entity} AND (${Number(includeTrashed)} OR trashed = 0)
        ${cursor} ORDER BY ref ${page}`);
      const items = rows.map(decode<Row, Ref>);
      // Keep the lookahead row out of the result and resume after the last returned ref.
      if (limit !== undefined && items.length > limit) {
        items.pop();
        return { items, next: items[limit - 1]!.ref };
      }
      return { items };
    },
    async create(ref: Ref, row: Row) {
      const [saved] = await kernel.query(sql<StoredRow>`INSERT OR IGNORE INTO office_rows(entity, ref, content, revision)
        VALUES (${entity}, ${key(ref)}, ${encode(row)}, 1) RETURNING *`);
      return saved && decode<Row, Ref>(saved);
    },
    async update(ref: Ref, revision: number, changes: ReturnType<typeof sql>) {
      const [saved] = await kernel.query(sql<StoredRow>`UPDATE office_rows SET ${changes}, revision = revision + 1
        WHERE ${where(ref)} AND revision = ${revision} RETURNING *`);
      return saved && decode<Row, Ref>(saved);
    },
    async delete(ref: Ref) {
      // History first: it references the row.
      await kernel.execute(sql`DELETE FROM office_history WHERE ${where(ref)}`);
      await kernel.execute(sql`DELETE FROM office_rows WHERE ${where(ref)}`);
    },
    async appendHistory(ref: Ref, entry: Uint8Array) {
      await kernel.execute(sql`INSERT INTO office_history(entity, ref, entry)
        VALUES (${entity}, ${key(ref)}, ${entry})`);
    },
    async readHistory(ref: Ref) {
      const rows = await kernel.query(sql<{ entry: Uint8Array }>`
        SELECT entry FROM office_history WHERE ${where(ref)} ORDER BY seq`);
      return rows.map(({ entry }) => deserialize(entry) as HistoryEntry);
    },
  };
}

function configureTransaction<Row, Ref extends string>(
  query: ReturnType<typeof queries<Row, Ref>>, assertActive: () => void,
): RevisionedTransaction<Row, Ref> {
  function run<T>(work: () => Promise<T>) {
    return officeIo('revision transaction operation', async () => {
      assertActive();
      return work();
    });
  }

  const load = async (ref: Ref) => requireRow(ref, await query.read(ref));
  function change(ref: Ref, expected: number, update: ReturnType<typeof sql>) {
    return run(async () => {
      const saved = await query.update(ref, expected, update);
      // A conditional update can miss either a missing row or a competing revision.
      if (saved) return saved;
      const current = await load(ref);
      matchRevision(ref, expected, current.revision);
      throw new OfficeError('io-failed', `SQLite did not update Office record "${ref}".`);
    });
  }

  return {
    read: ref => run(() => query.read(ref)),
    create: (ref, row) => run(async () => {
      // Keep an existing row and history even when that row is in the trash.
      const saved = await query.create(ref, row);
      if (!saved) throw new OfficeError('already-exists', `Office record "${ref}" already exists.`);
      return saved;
    }),
    async compareAndSwap(ref, expected, row) {
      assertActive();
      return change(ref, expected, sql`content = ${encode(row)}`);
    },
    appendHistory: (ref, entry) => run(async () => {
      // Own the history snapshot before the asynchronous row existence check.
      const encoded = encode(entry);
      await load(ref);
      assertActive();
      await query.appendHistory(ref, encoded);
    }),
    readHistory: ref => run(() => query.readHistory(ref)),
    setTrash: (ref, expected, trashed) => change(ref, expected, sql`trashed = ${Number(trashed)}`),
    delete: (ref, expected) => run(async () => {
      matchRevision(ref, expected, (await load(ref)).revision);
      assertActive();
      await query.delete(ref);
    }),
  };
}

async function transactionWork<Rows, T>(kernel: OfficeSqliteKernel, work: (tx: OfficeTransaction<Rows>) => Promise<T>) {
  let active = true;
  function assertActive() {
    // A retained handle must never run against the connection outside the original transaction.
    if (!active) throw new OfficeError('transaction-closed', 'The Office transaction has already finished.');
  }

  const tx: OfficeTransaction<Rows> = {
    store<Entity extends keyof Rows & string>(entity: Entity) {
      return configureTransaction(queries<Rows[Entity], OfficeRef<Entity>>(kernel, entity), assertActive);
    },
  };

  try {
    return await work(tx);
  } catch (cause) {
    // Keep coded failures intact and distinguish callback failures from SQLite I/O.
    if (cause instanceof OfficeError) throw cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new OfficeError('transaction-failed', `Office transaction rolled back. ${message}`, { cause });
  } finally {
    active = false;
  }
}

export function bindSqliteUnitOfWork<Rows>(kernel: OfficeSqliteKernel): SqliteUnitOfWork<Rows> {
  function transact<T>(work: (tx: OfficeTransaction<Rows>) => Promise<T>) {
    return officeIo('SQLite transaction', () => kernel.transact(() => transactionWork(kernel, work)));
  }

  return {
    transact,
    store<Entity extends keyof Rows & string>(entity: Entity): RevisionedStore<Rows[Entity], OfficeRef<Entity>> {
      const query = queries<Rows[Entity], OfficeRef<Entity>>(kernel, entity);
      return {
        read: ref => officeIo('record read', () => query.read(ref)),
        list: queryPage => officeIo('record list', () => query.list(queryPage)),
        transact: work => transact(tx => work(tx.store(entity))),
      };
    },
  };
}
