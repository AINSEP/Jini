import { Kysely, PostgresDialect, type PostgresPool } from "kysely";

import type { PgPool } from "../../core/pg-types.js";
import { buildKernel } from "../kernel-core.js";
import type { KyselyKernel } from "../port.js";
import { postgresLockKey } from "../postgres-lock.js";

/** Pool configuration and error listeners stay with each transport's opener. */
export function nodePostgresKernel<DB>(
  { pool, transport, oneConnection }: { pool: PgPool; transport: "node-postgres" | "pglite-socket"; oneConnection: boolean },
  optional: { poolMax?: number } = {}
): KyselyKernel<DB> {
  // Kysely only ends a pool once its lazy driver has initialized. Both paths share the same end.
  let ended: Promise<void> | undefined;
  const endPool = () => ended ??= Promise.resolve().then(() => pool.end());
  const { Client } = pool as PostgresPool;
  const adapter: PostgresPool = {
    connect: () => pool.connect(),
    end: endPool,
    options: pool.options,
    ...(Client ? { Client } : {}),
  };
  const base = new Kysely<DB>({ dialect: new PostgresDialect({ pool: adapter }) });
  let closing: Promise<void> | undefined;
  return buildKernel<DB>({ driver: {
    dialect: "postgres",
    transport,
    capabilities: { interactiveTransactions: true, atomicBatch: true, transactionalDdl: true, backup: false },
    ready: Promise.resolve(),
    base,
    oneConnection,
    ...optional,
    begin: (body) => base.transaction().execute((tx) => body(tx)),
    lockKey: postgresLockKey,
    close: () => closing ??= base.destroy().finally(endPool),
  } });
}
