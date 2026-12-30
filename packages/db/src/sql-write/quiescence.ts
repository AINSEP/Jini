import { AsyncLocalStorage } from 'node:async_hooks';
import type { TurnLock } from '../kernel/turn-lock.js';

export interface DatabaseConnectionLifecycle {
  close(): void | Promise<void>;
  reopen(): void | Promise<void>;
}

export interface DatabaseQuiescence {
  runWithDatabase<T>(work: () => T | Promise<T>): Promise<T>;
  withDatabaseQuiesced<T>(work: () => Promise<T>): Promise<T>;
}

type TurnKind = 'shared' | 'exclusive';

/**
 * Coordinates one file's host-owned connections. Supply every independent connection or pool
 * and wrap each unit of host database work (including lazy opens) in `runWithDatabase`. Use
 * fresh handles from `reopen` after every restore. Await all database work before returning.
 * @complexity O(connections) per restore, plus time spent waiting for existing work to drain.
 */
export function createDatabaseQuiescence(
  { connections }: { connections: readonly DatabaseConnectionLifecycle[] },
  _optional: Record<string, never> = {},
): DatabaseQuiescence {
  const participants = [...connections];
  let turnLock: Promise<TurnLock> | undefined;
  const scope = new AsyncLocalStorage<{ kind: TurnKind; active: boolean }>();
  let unavailable: AggregateError | undefined;

  async function takeTurn<T>(kind: TurnKind, work: () => T | Promise<T>): Promise<T> {
    const current = scope.getStore();
    if (current?.active) {
      if (kind === 'exclusive') throw new Error('Cannot quiesce from inside active database work.');
      if (current.kind === 'exclusive') throw new Error('Cannot use host database connections while restoring.');
      // A nested read belongs to the outer operation, even if restore is already waiting.
      return work();
    }
    // Load the shared lock when this coordinator takes its first turn. Importing the
    // SQL write entry or constructing commands does not need the database kernel.
    turnLock ??= import('../kernel/turn-lock.js').then(({ TurnLock }) => new TurnLock());
    const lock = await turnLock;
    await lock.acquire(kind);
    const turn = { kind, active: true };
    try {
      if (unavailable) throw new Error('Database connections need recovery.', { cause: unavailable });
      return await scope.run(turn, work);
    } finally {
      turn.active = false;
      lock.release(kind);
    }
  }

  async function restore<T>(work: () => Promise<T>): Promise<T> {
    const closed = await Promise.allSettled(participants.map(async connection => connection.close()));
    const closedConnections = participants.filter((_connection, index) => closed[index]?.status === 'fulfilled');
    const closeFailure = lifecycleFailure('Could not close all database connections.', closed);
    const result = await captureRestore(work, closeFailure);
    // Reopen every connection that closed, even if a peer failed or the restore threw.
    const reopened = await Promise.allSettled(closedConnections.map(async connection => connection.reopen()));
    const reopenFailure = lifecycleFailure('Could not reopen all database connections.', reopened);
    unavailable = reopenFailure ?? closeFailure;
    return restoreResult(result, reopenFailure);
  }

  return {
    runWithDatabase: work => takeTurn('shared', work),
    withDatabaseQuiesced: work => takeTurn('exclusive', () => restore(work)),
  };
}

function lifecycleFailure(message: string, results: PromiseSettledResult<void>[]): AggregateError | undefined {
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  return errors.length > 0 ? new AggregateError(errors, message) : undefined;
}

async function captureRestore<T>(work: () => Promise<T>, closeFailure: AggregateError | undefined): Promise<PromiseSettledResult<T>> {
  if (closeFailure) return { status: 'rejected', reason: closeFailure };
  try {
    return { status: 'fulfilled', value: await work() };
  } catch (reason) {
    return { status: 'rejected', reason };
  }
}

function restoreResult<T>(result: PromiseSettledResult<T>, reopenFailure: AggregateError | undefined): T {
  if (result.status === 'rejected') {
    if (reopenFailure) throw new AggregateError([result.reason, reopenFailure], 'Restoring and reopening the database failed.');
    throw result.reason;
  }
  if (reopenFailure) throw reopenFailure;
  return result.value;
}
