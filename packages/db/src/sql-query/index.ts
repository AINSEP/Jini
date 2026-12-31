import { captureTraceContext, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { runInTracker, settleTracker, startTrackedLifecycle } from "@jini-ai/core/errors/idioms";
import { resolve } from "node:path";
import { requireSqliteAuthorizer } from "../sqlite/node-sqlite.js";
import { runSqliteProcess } from "./process.js";
import type { SqliteReadRequest } from "./read-child.js";
import { validateSqlInput } from "./statement.js";

export interface SqliteReadableTable {
  readonly table: string;
  readonly columns: readonly string[];
}

export interface SqliteReadQueryOptions {
  readonly observability?: Pick<ObservabilityPort, "trackDbQuery" | "activeTraceparent" | "recordFinished">;
  readonly filePath: string;
  readonly readable: readonly SqliteReadableTable[];
  readonly timeoutMs?: number;
  readonly maxRows?: number;
  readonly maxBytes?: number;
  /** Additional literal secrets for the shared redactor. */
  readonly exactSecrets?: readonly string[];
}

export interface SqliteReadQueryResult {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly (string | number | null)[])[];
  readonly truncated: "rows" | "bytes" | null;
}

export interface SqliteReadQuery {
  list(signal?: AbortSignal): Promise<readonly SqliteReadableTable[]>;
  query(sql: string, signal?: AbortSignal): Promise<SqliteReadQueryResult>;
}

function limit(name: string, value: number, min: number, max = 0x7fff_ffff): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

/** An explicit mount over a regular SQLite file, using a fresh read-only connection per call. */
export function createSqliteReadQuery(options: SqliteReadQueryOptions): SqliteReadQuery {
  requireSqliteAuthorizer();
  if (!options.filePath || options.filePath === ":memory:") throw new Error("A file-backed SQLite database is required.");
  const timeoutMs = limit("timeoutMs", options.timeoutMs ?? 2_000, 1);
  const request: SqliteReadRequest = {
    filePath: resolve(options.filePath),
    readable: structuredClone(options.readable),
    maxRows: limit("maxRows", options.maxRows ?? 100, 1),
    maxBytes: limit("maxBytes", options.maxBytes ?? 128 * 1024, 64),
    exactSecrets: [...(options.exactSecrets ?? [])],
  };
  async function read<T>(input: SqliteReadRequest, signal?: AbortSignal): Promise<T> {
    const { observability } = options;
    if (!observability) return runSqliteProcess("read-child", input, timeoutMs, signal);
    const tracker = startTrackedLifecycle({ start: () => observability.trackDbQuery({ system: "sqlite" }) });
    const operation = input.sql === undefined ? "list" : "select";
    let failed = true;
    try {
      const result = await runInTracker({ tracker, work: () => {
        const context = captureTraceContext({ observability });
        return runSqliteProcess<T>("read-child", { ...input, ...context }, timeoutMs, signal, measuredRead(observability, context));
      } });
      failed = false;
      return result;
    } finally {
      settleTracker({ end: () => tracker?.end({ operation, ...(failed ? { error: new Error("SQLite read failed.") } : {}) }) });
    }
  }
  return {
    list: (signal) => read<readonly SqliteReadableTable[]>(request, signal),
    async query(sql, signal) {
      validateSqlInput(sql, 64 * 1024);
      return read<SqliteReadQueryResult>({ ...request, sql }, signal);
    },
  };
}

function measuredRead(observability: NonNullable<SqliteReadQueryOptions["observability"]>, context: { traceparent?: string }):
  NonNullable<Parameters<typeof runSqliteProcess>[4]> {
  return timing => {
    if (!context.traceparent || timing.traceparent !== context.traceparent) return;
    settleTracker({ end: () => observability.recordFinished?.({
      kind: "operation", name: "sqlite.read", startedAt: timing.startedAt, durationMs: timing.durationMs,
      traceparent: timing.traceparent, failed: timing.failed, outcome: timing.failed ? "failed" : "completed",
    }) });
  };
}
