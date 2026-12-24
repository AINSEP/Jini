import { registerKernelSessionDatabase } from "./session-lock.js";
import { AsyncLocalStorage } from "node:async_hooks";

import type { Kysely } from "kysely";

import {
  type KyselyKernel,
} from "./port.js";
import {
  type StorageCapabilities,
  type StorageDialect,
  type StorageTransport,
  UnsupportedCapabilityError,
} from "@jini-ai/core/contracts/storage";
import type { DbTransport } from "./port.js";
import { TurnLock } from "./turn-lock.js";
import { registerKernelControls } from "./owned-transaction.js";
import type { IdleTurnControl } from "./idle-turn.js";

/** An owned transaction's hook that runs before its turn is released. */
interface OwnedTurn { onSettled?: () => void }

/**
 * @file The transaction rules every driver shares, so they cannot differ by dialect: a test that
 * passes on PGlite passes on SQLite for the same reason.
 *
 * The caller's async context (AsyncLocalStorage) records whether it is inside a `run()` body or a
 * transaction, and which executor that is. Nested `transaction()` joins; nested `run()` reuses the
 * executor; `transaction()` inside `run()` throws (it would wait on the caller's own turn).
 */

/** What a driver supplies. Everything else about a kernel is built here. */
export interface KernelDriver<DB> {
  dialect: StorageDialect;
  transport: DbTransport;
  capabilities: StorageCapabilities;
  ready: Promise<void>;
  base: Kysely<DB>;
  /** One real transaction; `body` gets its executor. Commit on resolve, roll back on throw. */
  begin<T>(body: (tx: Kysely<DB>) => Promise<T>): Promise<T>;
  /** `StorageKernel.lockKey` on the open transaction's executor. */
  lockKey(tx: Kysely<DB>, key: string): Promise<void>;
  /** Share one connection between all callers: take turns (see `turn-lock.ts`). */
  oneConnection: boolean;
  /** Native pooled drivers advertise capacity so session owners cannot consume the only connection. */
  poolMax?: number;
  /**
   * The turn lock to take turns on, when several connections in this process open the SAME
   * database (two better-sqlite3 handles on one file): they must take turns as one, or one
   * connection's `BEGIN IMMEDIATE` busy-waits, thread blocked, on a transaction that can then never
   * commit. Omitted: a lock of this kernel's own.
   */
  turnLock?: TurnLock | undefined;
  /**
   * A transaction on the connection that this kernel did not open (a legacy `BEGIN IMMEDIATE` site
   * not converted yet). While one is open, kernel calls join it — the same pass-through the legacy
   * runners use — instead of failing on a nested `BEGIN`. Removed once no legacy site remains.
   */
  foreignTransactionOpen?(): boolean;
  /** `StorageKernel.backupTo`; required when `capabilities.backup` is true. */
  backup?(destPath: string): Promise<void>;
  close(): Promise<void>;
}

type Scope<DB> = { kind: "run" | "transaction"; db: Kysely<DB> };

/** The turn locks the caller's async context holds, across every kernel in the process. */
const heldLocks = new AsyncLocalStorage<ReadonlySet<TurnLock>>();

/**
 * Takes `lock` for `body`, unless this call chain already holds it through ANOTHER kernel (a second
 * connection to the same database): that would wait on its own turn forever, so it throws.
 */
async function takingTurn<T>(lock: TurnLock | undefined, kind: "shared" | "exclusive", body: () => Promise<T>): Promise<T> {
  if (lock === undefined) return body();
  const held = heldLocks.getStore();
  if (held?.has(lock)) {
    throw new Error(
      "this call chain already holds another connection to the same database file; use one connection (one kernel) for the whole unit of work"
    );
  }
  await lock.acquire(kind);
  try {
    return await heldLocks.run(new Set([...(held ?? []), lock]), body);
  } finally {
    lock.release(kind);
  }
}

/** The mutable state one kernel's operations share: its driver, async scope, turn lock and own-transaction count. */
interface KernelRuntime<DB> {
  driver: KernelDriver<DB>;
  scope: AsyncLocalStorage<Scope<DB>>;
  lock: TurnLock | undefined;
  own: { transactions: number };
}

function joinsForeign<DB>({ rt }: { rt: KernelRuntime<DB> }): boolean {
  return rt.own.transactions === 0 && rt.driver.foreignTransactionOpen?.() === true;
}

function requireCapability<DB>({ rt, capability }: { rt: KernelRuntime<DB>; capability: keyof StorageCapabilities }): void {
  if (!rt.driver.capabilities[capability]) throw new UnsupportedCapabilityError(capability, rt.driver.transport);
}

function assertOwnedAvailable<DB>({ rt }: { rt: KernelRuntime<DB> }): void {
  if (rt.scope.getStore() !== undefined || joinsForeign({ rt })) {
    throw new Error("an owned transaction cannot join an existing run or foreign transaction");
  }
}

async function kernelRun<DB, T>({ rt, fn }: { rt: KernelRuntime<DB>; fn: (db: Kysely<DB>) => T | Promise<T> }): Promise<T> {
  const { driver, scope, lock } = rt;
  await driver.ready;
  const current = scope.getStore();
  if (current !== undefined) return fn(current.db);
  if (joinsForeign({ rt })) return fn(driver.base);
  return takingTurn(lock, "shared", async () => scope.run({ kind: "run", db: driver.base }, () => fn(driver.base)));
}

async function kernelTransaction<DB, T>(
  { rt, fn, owned }: { rt: KernelRuntime<DB>; fn: () => Promise<T>; owned?: OwnedTurn | undefined },
): Promise<T> {
  const { driver, scope, lock } = rt;
  requireCapability({ rt, capability: "interactiveTransactions" });
  await driver.ready;
  if (owned !== undefined) assertOwnedAvailable({ rt });
  const current = scope.getStore();
  if (current?.kind === "transaction") return fn();
  if (current?.kind === "run") {
    throw new Error(
      "transaction() was called inside a run() body; start the transaction first and call run() inside it"
    );
  }
  if (joinsForeign({ rt })) return scope.run({ kind: "transaction", db: driver.base }, fn);
  return takingTurn(lock, "exclusive", async () => {
    if (owned !== undefined) assertOwnedAvailable({ rt });
    rt.own.transactions += 1;
    try {
      return await driver.begin((tx) => scope.run({ kind: "transaction", db: tx }, fn));
    } finally {
      rt.own.transactions -= 1;
      // Still inside the turn: the next queued caller must not see this owner's state.
      owned?.onSettled?.();
    }
  });
}

async function kernelLockKey<DB>({ rt, key }: { rt: KernelRuntime<DB>; key: string }): Promise<void> {
  const current = rt.scope.getStore();
  // A joined legacy transaction counts: it is the same `BEGIN IMMEDIATE` on SQLite.
  if (current?.kind !== "transaction" && !joinsForeign({ rt })) {
    throw new Error("lockKey() must be called inside transaction()");
  }
  await rt.driver.lockKey(current?.db ?? rt.driver.base, key);
}

async function kernelBackup<DB>({ rt, destPath }: { rt: KernelRuntime<DB>; destPath: string }): Promise<void> {
  const { driver, scope, lock } = rt;
  requireCapability({ rt, capability: "backup" });
  if (driver.backup === undefined) throw new UnsupportedCapabilityError("backup", driver.transport);
  if (scope.getStore()?.kind === "transaction") throw new Error("backupTo() must be called outside a transaction");
  await driver.ready;
  // A copy must wait for unrelated work to commit or roll back on the shared connection.
  await takingTurn(lock, "exclusive", () => driver.backup!(destPath));
}

/** Drain admitted work even if it has not reached the driver's connection pool yet. */
function createKernelLifetime({ close: closeDriver }: { close: () => Promise<void> }) {
  const pending = new Set<Promise<unknown>>();
  const admission = new AsyncLocalStorage<{ active: boolean }>();
  let closing: Promise<void> | undefined;

  function admit<T>(work: () => Promise<T>): Promise<T> {
    // A submitted transaction still needs its nested calls to finish after shutdown begins.
    if (closing && !admission.getStore()?.active) return Promise.reject(new Error("The database is closing."));
    const turn = { active: true };
    const operation = admission.run(turn, () => Promise.resolve().then(work));
    pending.add(operation);
    const settle = () => {
      turn.active = false;
      pending.delete(operation);
    };
    void operation.then(settle, settle);
    return operation;
  }

  async function drain(): Promise<void> {
    // Nested work may be admitted while earlier operations are draining.
    while (pending.size > 0) await Promise.allSettled(pending);
    await closeDriver();
  }

  function close(): Promise<void> {
    if (admission.getStore()?.active) return Promise.reject(new Error("The database cannot close inside an active operation."));
    return closing ??= Promise.resolve().then(drain);
  }

  return { admit, close };
}

function kernelDriverLifetime<DB>(driver: KernelDriver<DB>, { drainBeforeClose = false }: { drainBeforeClose?: boolean }) {
  const close = () => driver.close();
  return drainBeforeClose ? createKernelLifetime({ close }) : { admit: <T>(work: () => Promise<T>) => work(), close };
}

export function buildKernel<DB>({ driver }: { driver: KernelDriver<DB> }, optional: { drainBeforeClose?: boolean } = {}): KyselyKernel<DB> {
  const lock = driver.oneConnection ? (driver.turnLock ?? new TurnLock()) : undefined;
  const rt: KernelRuntime<DB> = { driver, scope: new AsyncLocalStorage<Scope<DB>>(), lock, own: { transactions: 0 } };
  const { admit, close } = kernelDriverLifetime(driver, optional);
  const require = (capability: keyof StorageCapabilities): void => requireCapability({ rt, capability });
  const run = <T>(fn: (db: Kysely<DB>) => T | Promise<T>): Promise<T> => admit(() => kernelRun({ rt, fn }));
  const transaction = <T>(fn: () => Promise<T>, owned?: OwnedTurn): Promise<T> => admit(() => kernelTransaction({ rt, fn, owned }));

  const kernel: KyselyKernel<DB> = {
    dialect: driver.dialect,
    transport: driver.transport,
    capabilities: driver.capabilities,
    ready: driver.ready,
    run,
    transaction,
    lockKey: (key) => kernelLockKey({ rt, key }),
    query: async (statement) => (await run((db) => statement.execute(db))).rows,
    execute: async (statement) => {
      await run((db) => statement.execute(db));
    },
    inTransaction: () => rt.scope.getStore()?.kind === "transaction",
    require,
    backupTo: (destPath) => admit(() => kernelBackup({ rt, destPath })),
    close,
  };
  registerKernelControls({ kernel: kernel as KyselyKernel<unknown>, ownedTransaction: {
    assertAvailable: () => assertOwnedAvailable({ rt }),
    transaction: (work, optional = {}) => transaction(work, optional),
  }, idleTurn: idleTurnControl({ rt }) });
  registerKernelSessionDatabase({ kernel: kernel as KyselyKernel<unknown>, database: driver.base as Kysely<unknown>, ...(driver.poolMax === undefined ? {} : { poolMax: driver.poolMax }) });
  return kernel;
}

/**
 * Admission for `withIdleTurn`. The turn lock is checked BEFORE the transaction state: an owned
 * transaction holds the lock, so it is ordinary kernel work that clears by itself and answers
 * "busy" (invariant I2). "transaction-open" is left for a transaction the kernel does not own —
 * a raw `BEGIN` on the shared handle — which only the connection itself can reveal. A refusal
 * after the lock was taken releases it before returning.
 */
function idleTurnControl<DB>({ rt }: { rt: KernelRuntime<DB> }): IdleTurnControl {
  return {
    tryTake() {
      const { lock, scope } = rt;
      if (lock === undefined) return { refusal: "unsupported" };
      if (scope.getStore() !== undefined || heldLocks.getStore()?.has(lock) === true) return { refusal: "in-scope" };
      if (!lock.tryAcquire("exclusive")) return { refusal: "busy" };
      if (rt.own.transactions > 0 || rt.driver.foreignTransactionOpen?.() === true) {
        lock.release("exclusive");
        return { refusal: "transaction-open" };
      }
      return { release: () => lock.release("exclusive") };
    },
    runHeld: (body) => heldLocks.run(new Set([...(heldLocks.getStore() ?? []), ...(rt.lock ? [rt.lock] : [])]), body),
  };
}
