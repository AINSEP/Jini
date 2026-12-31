import { canonicalJson } from '@jini-ai/core/records';
import { classifyConfirmationAnswer } from '../surface-exchanges.js';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { SurfaceExchangeBinding } from '@jini-ai/core';
import type { Clock, IdGenerator, JsonObject } from '@jini-ai/core/primitives';

type Binding = Required<SurfaceExchangeBinding>;
type Emission = { readonly channel: string; readonly payload: JsonObject };

export interface DetachedSurfaceExchange {
  readonly exchangeId: string;
  readonly binding: Binding;
  readonly emission: Emission;
  readonly expiresAtMs: number;
}

type RestoredExchange = DetachedSurfaceExchange & (
  | { readonly status: 'pending' }
  | { readonly status: 'answered'; readonly params: JsonObject }
);

export interface DetachedSurfaceExchangeStore {
  present(input: Omit<DetachedSurfaceExchange, 'exchangeId'>): DetachedSurfaceExchange;
  answer(input: { exchangeId: string; binding: Binding; params: JsonObject }): boolean;
  listPending(input: { binding: Binding }): readonly DetachedSurfaceExchange[];
  revoke(input: { exchangeId: string; binding: Binding }): boolean;
  restore(input: { exchangeId: string; binding: Binding }): RestoredExchange | undefined;
  close(input: Record<string, never>): void;
}

type Operation = { runId: string; input: JsonObject };
type BoundOperation = Operation & { exchangeId: string; binding: Binding };

export interface RestorableExchangeStore extends DetachedSurfaceExchangeStore {
  present(input: Omit<DetachedSurfaceExchange, 'exchangeId'> & { operation?: Operation }): DetachedSurfaceExchange;
  /** Use the authenticated human answer channel. Route both live and restarted dispatch through
   * this claim, and authorize the supplied snapshot using the host's normal tool policy. */
  resumeOperation<T>(request: BoundOperation & {
    execute: (snapshot: BoundOperation) => Promise<T>;
  }): Promise<T | undefined>;
}

function fingerprint(operation: Operation) {
  return createHash('sha256').update(canonicalJson({ value: operation })).digest('hex');
}

type ExchangeRow = {
  id: string;
  principal_id: string;
  tool_id: string;
  channel: string;
  emission: string;
  expires_at: number;
  answer: string | null;
};

function fromRow(row: ExchangeRow): DetachedSurfaceExchange {
  return {
    exchangeId: row.id,
    binding: { principalId: row.principal_id, toolId: row.tool_id, channel: row.channel },
    emission: JSON.parse(row.emission) as Emission,
    expiresAtMs: row.expires_at,
  };
}

function writeExchange<Result extends DetachedSurfaceExchange | boolean>(
  db: DatabaseSync,
  work: () => Result,
): Result {
  // The store owns its connection, but a synchronous host callback can reenter it during a write.
  const savepoint = db.isTransaction ? `surface_exchange_${randomUUID().replaceAll('-', '')}` : undefined;
  db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction === false) throw error;
    try {
      db.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'SQLite exchange write and rollback failed.');
    }
    throw error;
  }
}

function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS jini_detached_surface_exchanges (
        id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        emission TEXT NOT NULL,
        expires_at REAL NOT NULL,
        answer TEXT,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS jini_surface_operations (
        exchange_id TEXT PRIMARY KEY NOT NULL,
        fingerprint TEXT NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS jini_detached_surface_pending
        ON jini_detached_surface_exchanges (principal_id, tool_id, channel, expires_at, id)
        WHERE revoked = 0 AND answer IS NULL;
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const bindingFilter = 'principal_id = ? AND tool_id = ? AND channel = ?';
const pendingFilter = 'revoked = 0 AND answer IS NULL AND expires_at > ?';

function bindingValues({ principalId, toolId, channel }: Binding): [string, string, string] {
  return [principalId, toolId, channel];
}

/**
 * Store JSON-safe cards and answers in a host-owned private SQLite file. Host routes supply
 * authenticated bindings and display persisted emissions with their exchange IDs. The host owns
 * retention of the file and must keep credentials and other secrets out of the payloads.
 */
export function createSqliteDetachedSurfaceExchangeStore(
  { path, clock, idGenerator }: { path: string; clock: Clock; idGenerator: IdGenerator },
  _options: Record<string, never> = {},
): RestorableExchangeStore {
  const db = openDatabase(path);
  const insert = db.prepare(`INSERT INTO jini_detached_surface_exchanges
    (id, principal_id, tool_id, channel, emission, expires_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const answer = db.prepare(`UPDATE jini_detached_surface_exchanges SET answer = ?
    WHERE id = ? AND ${bindingFilter} AND ${pendingFilter}`);
  const revoke = db.prepare(`UPDATE jini_detached_surface_exchanges SET revoked = 1
    WHERE id = ? AND ${bindingFilter} AND ${pendingFilter}`);
  const pending = db.prepare(`SELECT * FROM jini_detached_surface_exchanges
    WHERE ${bindingFilter} AND ${pendingFilter} ORDER BY expires_at, id`);
  const restore = db.prepare(`SELECT * FROM jini_detached_surface_exchanges
    WHERE id = ? AND ${bindingFilter} AND revoked = 0 AND (answer IS NOT NULL OR expires_at > ?)`);
  const save = db.prepare('INSERT INTO jini_surface_operations (exchange_id, fingerprint) VALUES (?, ?)');
  const claim = db.prepare(`UPDATE jini_surface_operations SET claimed = 1
    WHERE exchange_id = ? AND fingerprint = ? AND claimed = 0`);
  return {
    async resumeOperation({ exchangeId, binding, runId, input, execute }) {
      const snapshot = JSON.parse(canonicalJson({ value: { runId, input } })) as Operation;
      const owner = { ...binding };
      const row = restore.get(exchangeId, ...bindingValues(owner), clock.nowMs()) as ExchangeRow | undefined;
      if (!row?.answer) return undefined;
      const answer = { status: 'received' as const, params: JSON.parse(row.answer) as JsonObject };
      if (!classifyConfirmationAnswer({ answer }).confirmed) return undefined;
      // A callback can fail after writing. Commit the claim independently before handing it control.
      if (db.isTransaction) throw new Error('A tool claim requires an independent commit.');
      if (claim.run(exchangeId, fingerprint(snapshot)).changes !== 1) return undefined;
      return execute({ exchangeId, binding: owner, ...snapshot });
    },
    present({ binding, emission, expiresAtMs, operation }) {
      const exchangeId = idGenerator.newId();
      const encoded = JSON.stringify(emission);
      return writeExchange(db, () => {
        // Sample the clock after acquiring the write lock so contention cannot extend the deadline.
        // Commit the exact display payload before the caller can publish its correlation handle.
        if (!exchangeId || !Number.isFinite(expiresAtMs) || expiresAtMs <= clock.nowMs()) {
          throw new Error('Detached surface exchange requires an ID and a future finite deadline');
        }
        insert.run(exchangeId, ...bindingValues(binding), encoded, expiresAtMs);
        if (operation) save.run(exchangeId, fingerprint({ runId: operation.runId, input: operation.input }));
        return { exchangeId, binding: { ...binding }, emission: JSON.parse(encoded) as Emission, expiresAtMs };
      });
    },
    answer({ exchangeId, binding, params }) {
      const encoded = JSON.stringify(params);
      return writeExchange(db, () =>
        Number(answer.run(encoded, exchangeId, ...bindingValues(binding), clock.nowMs()).changes) === 1);
    },
    listPending({ binding }) {
      return (pending.all(...bindingValues(binding), clock.nowMs()) as unknown as ExchangeRow[]).map(fromRow);
    },
    revoke({ exchangeId, binding }) {
      return writeExchange(db, () =>
        Number(revoke.run(exchangeId, ...bindingValues(binding), clock.nowMs()).changes) === 1);
    },
    restore({ exchangeId, binding }) {
      const row = restore.get(exchangeId, ...bindingValues(binding), clock.nowMs()) as ExchangeRow | undefined;
      // Expiry prevents new decisions. A persisted answer remains available to its owner after expiry.
      if (!row) return undefined;
      return row.answer === null
        ? { ...fromRow(row), status: 'pending' }
        : { ...fromRow(row), status: 'answered', params: JSON.parse(row.answer) as JsonObject };
    },
    close() { db.close(); },
  };
}

/** Use one stable owner per executor. The host owns the connection and closes its
 * card idempotently by execution ID. No tool input or answer is stored here.
 * Recovery marks waits closed before notifying the host. An interrupted notification
 * is retried at startup, but the action can no longer claim the wait. */
export function createSqliteConfirmationStore({ db, owner, closeCard }: {
  db: DatabaseSync;
  owner: string;
  closeCard: (card: { executionId: string; runId: string; principalId: string; toolId: string; reason: string }) => void;
}, _options = {}): NonNullable<import('../tool-executor-types.js').CreateToolExecutorOptions['confirmations']> {
  const committed = () => {
    if (db.isTransaction) throw new Error('Confirmation storage needs an independent commit.');
  };
  committed();
  db.exec(`CREATE TABLE IF NOT EXISTS jini_confirmation_waits (
    owner TEXT NOT NULL, execution_id TEXT NOT NULL, run_id TEXT NOT NULL,
    principal_id TEXT NOT NULL, tool_id TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner, execution_id))`);
  const save = db.prepare(`INSERT INTO jini_confirmation_waits
    (owner, execution_id, run_id, principal_id, tool_id) VALUES (?, ?, ?, ?, ?)`);
  const remove = db.prepare('DELETE FROM jini_confirmation_waits WHERE owner = ? AND execution_id = ? AND closed = ?');
  const retire = db.prepare('UPDATE jini_confirmation_waits SET closed = 1 WHERE owner = ?');
  const list = db.prepare(`SELECT execution_id, run_id, principal_id, tool_id FROM jini_confirmation_waits
    WHERE owner = ? AND closed = 1`);
  return {
    save({ executionId, runId, principalId, toolId }) {
      committed();
      save.run(owner, executionId, runId, principalId, toolId);
    },
    take({ executionId }) {
      committed();
      return remove.run(owner, executionId, 0).changes === 1;
    },
    closePending({ reason }) {
      committed();
      retire.run(owner);
      for (const row of list.all(owner)) {
        const executionId = String(row.execution_id);
        closeCard({ executionId, runId: String(row.run_id), principalId: String(row.principal_id), toolId: String(row.tool_id), reason });
        remove.run(owner, executionId, 1);
      }
    },
  };
}
