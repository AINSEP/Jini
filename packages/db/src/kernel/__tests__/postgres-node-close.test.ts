import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import type { PgCursor, PgPool, PgPoolClient, PgQueryResult } from "../../core/pg-types.js";
import { nodePostgresKernel } from "../postgres/node-kernel.js";

function query<Row>(sql: string, parameters: ReadonlyArray<unknown>): Promise<PgQueryResult<Row>>;
function query<Row>(cursor: PgCursor<Row>): PgCursor<Row>;
function query<Row>(input: string | PgCursor<Row>): Promise<PgQueryResult<Row>> | PgCursor<Row> {
  if (typeof input !== "string") return input;
  return Promise.resolve({ command: "SELECT", rowCount: 0, rows: [] });
}

it.each([false, true])("waits for the injected pool once when close is called twice (queried: %s)", async (queried) => {
  let finish!: () => void;
  let start!: () => void;
  const ended = new Promise<void>((resolve) => { finish = resolve; });
  const ending = new Promise<void>((resolve) => { start = resolve; });
  const end = vi.fn(() => { start(); return ended; });
  const client: PgPoolClient = { query, release() {} };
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

it("drains submitted queries and nested transaction work before ending the pool", async () => {
  const events: string[] = [];
  const client: PgPoolClient = { query, release() { events.push("released"); } };
  const end = vi.fn(async () => { events.push("ended"); });
  const kernel = nodePostgresKernel({
    pool: { options: {}, end, connect: async () => { events.push("connected"); return client; }, on() {} },
    transport: "node-postgres",
    oneConnection: false,
  });
  const submitted = kernel.execute(sql`select 1`);
  const transaction = kernel.transaction(async () => {
    await kernel.execute(sql`select 2`);
    events.push("nested query completed");
  });
  const closing = kernel.close();
  const again = kernel.close();
  const rejected = expect(kernel.execute(sql`select 3`)).rejects.toThrow("The database is closing.");
  await Promise.all([submitted, transaction, closing, again, rejected]);
  expect(events[0]).toBe("connected");
  expect(events.indexOf("nested query completed")).toBeLessThan(events.indexOf("ended"));
  expect(events.at(-1)).toBe("ended");
  expect(end).toHaveBeenCalledOnce();
});
