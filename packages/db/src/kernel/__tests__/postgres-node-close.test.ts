import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import type { PgPool, PgPoolClient } from "../../core/pg-types.js";
import { nodePostgresKernel } from "../postgres/node-kernel.js";

it.each([false, true])("waits for the injected pool once when close is called twice (queried: %s)", async (queried) => {
  const { promise: ended, resolve: finish } = Promise.withResolvers<void>();
  const { promise: ending, resolve: start } = Promise.withResolvers<void>();
  const end = vi.fn(() => { start(); return ended; });
  const client = { query: async () => ({ command: "SELECT", rowCount: 0, rows: [] }), release() {} } as PgPoolClient;
  const pool: PgPool = { options: {}, end, connect: async () => client, on() {} };
  const kernel = nodePostgresKernel({ pool, transport: "node-postgres", oneConnection: false });
  if (queried) await kernel.execute(sql`select 1`);
  const onClosed = vi.fn();
  const first = kernel.close().then(onClosed);
  const second = kernel.close().then(onClosed);
  await Promise.race([ending, first, second]);
  expect(onClosed).not.toHaveBeenCalled();
  expect(end).toHaveBeenCalledOnce();
  finish();
  await Promise.all([first, second]);
  expect(onClosed).toHaveBeenCalledTimes(2);
  await kernel.close();
  expect(end).toHaveBeenCalledOnce();
});
