import { randomUUID } from 'node:crypto';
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

/** Host-owned, JSON-safe tool arguments. Never include credentials or card answers. */
export interface WaitingSurfaceOperation {
  readonly runId: string;
  readonly executionId: string;
  readonly input: JsonObject;
}

interface RecoverableStore extends DetachedSurfaceExchangeStore {
  present(input: Omit<DetachedSurfaceExchange, 'exchangeId'> & { operation?: WaitingSurfaceOperation }): DetachedSurfaceExchange;
  listApproved(input: { binding: Binding }): string[];
  /** Use this for both live and restored dispatch. Recheck current grants inside resume.
   * The committed claim precedes the effect, so interruption can lose a dispatch but never replay it. */
  resumeApproved(input: {
    exchangeId: string; binding: Binding; resume(operation: WaitingSurfaceOperation): Promise<void>;
  }): Promise<boolean>;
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

function writeExchange<Result>(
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
      CREATE TABLE IF NOT EXISTS jini_waiting_surface_operations (
        exchange_id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL,
        execution_id TEXT NOT NULL,
        arguments TEXT NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0,
        UNIQUE (run_id, execution_id)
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
): RecoverableStore {
  const db = openDatabase(path);
  const saveOperation = db.prepare(`INSERT INTO jini_waiting_surface_operations
    (exchange_id, run_id, execution_id, arguments) VALUES (?, ?, ?, ?)`);
  const approved = `SELECT id FROM jini_detached_surface_exchanges
    WHERE ${bindingFilter} AND revoked = 0 AND expires_at > ? AND json_extract(answer, '$.decision') = 'confirm'`;
  const ready = db.prepare(`SELECT exchange_id FROM jini_waiting_surface_operations
    WHERE claimed = 0 AND exchange_id IN (${approved})`);
  const claim = db.prepare(`UPDATE jini_waiting_surface_operations SET claimed = 1
    WHERE exchange_id = ? AND claimed = 0 AND exchange_id IN (${approved})
    RETURNING run_id, execution_id, arguments`);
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
  return {
    listApproved({ binding }) {
      return ready.all(...bindingValues(binding), clock.nowMs()).map(row => String(row.exchange_id));
    },
    async resumeApproved({ exchangeId, binding, resume }) {
      if (db.isTransaction) return false;
      const row = writeExchange(db, () => claim.get(exchangeId, ...bindingValues(binding), clock.nowMs()));
      if (!row) return false;
      await resume({ runId: String(row.run_id), executionId: String(row.execution_id), input: JSON.parse(String(row.arguments)) as JsonObject });
      return true;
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
        if (operation) saveOperation.run(exchangeId, operation.runId, operation.executionId, JSON.stringify(operation.input));
        insert.run(exchangeId, ...bindingValues(binding), encoded, expiresAtMs);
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
