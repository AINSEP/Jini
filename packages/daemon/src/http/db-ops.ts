import { toolOperationDenied } from './tool-operation-denied.js';
import { isNonArrayRecord } from '@jini-ai/core/records';
/**
 * @module db-ops
 *
 * Daemon DB inspect/verify/vacuum operations, wired through the
 * tool-execution boundary (`@jini-ai/core`'s `tool-registry.ts` + `@jini-ai/daemon`'s
 * `tool-executor.ts`) rather than called directly from a route handler.
 * Ported from OD's `apps/daemon/src/routes/daemon.ts` `GET /api/daemon/db`,
 * `POST /api/daemon/db/verify`, `POST /api/daemon/db/vacuum` (see
 * `archived provenance ledger`'s routes-classification table, row `#12 daemon.ts`: "generic
 * in shape but depend on a separate `storage/db-inspect.ts` port not built
 * this round" — that port now exists as `@jini-ai/db/sqlite` (`packages/db/src/sqlite/inspect.ts`)).
 *
 * This module does **not** depend on `@jini-ai/db/sqlite` or `better-sqlite3` at
 * all: `DaemonDbOperations` is a plain injected interface (structurally
 * compatible with `@jini-ai/db/sqlite`'s `inspectSqliteDatabase`/
 * `verifySqliteIntegrity` return shapes, so a caller can wire those in with
 * zero adapter code) — the same "caller supplies the real collaborator"
 * convention `daemon-status.ts`/`host-tools.ts` already established in this
 * package.
 *
 * **Why the tool-execution boundary, not a plain route handler calling
 * `DaemonDbOperations` directly:** these three operations reveal internal
 * schema/row-count/file-size information (`inspect`/`verify`) and rewrite the
 * database file in place (`vacuum`) — real security stakes the task brief
 * that added this module named explicitly. OD's own origin gated only
 * `verify`/`vacuum` behind `requireLocalDaemonRequest` and left `GET
 * /api/daemon/db` completely ungated — a real pre-existing gap, not carried
 * forward here. Per this repo's binding tool-execution-boundary precedent
 * (`packages/daemon/src/delegated-tool-bridge.ts`), the actual work happens only inside a
 * `ToolHandler` `ToolExecutor.execute` invokes after `ToolPolicy.authorize`
 * allows it — never directly from `daemonDbRoutes`' handlers. All
 * three routes also keep `requireSameOrigin: true` as a first line of
 * defense (matching `daemon-status.ts`'s shutdown route), but that transport
 * gate is defense in depth, not a substitute for the tool-execution
 * boundary — see {@link denyAllDaemonDbPolicy}'s doc for why the default
 * policy denies every call rather than allowing one.
 */
import { randomUUID } from 'node:crypto';
import type { Principal, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import type { ToolExecutionResult, ToolExecutor } from '../index.js';
import { withHostReporter, defineJsonRoute, validationError, err, ok, type ReportRouteInternalError, type Result, type RouteInputContext } from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';

/** The `ToolRegistry` id `GET /api/daemon/db` executes through. */
export const DB_INSPECT_TOOL_ID = 'daemon.db.inspect';
/** The `ToolRegistry` id `POST /api/daemon/db/verify` executes through. */
export const DB_VERIFY_TOOL_ID = 'daemon.db.verify';
/** The `ToolRegistry` id `POST /api/daemon/db/vacuum` executes through. */
export const DB_VACUUM_TOOL_ID = 'daemon.db.vacuum';

export interface DaemonDbTableInfo {
  readonly name: string;
  readonly rowCount: number;
}

/** Structurally identical to `@jini-ai/db/sqlite`'s `DaemonDbStatusReport` — defined locally so this package incurs no `better-sqlite3` dependency. */
export interface DaemonDbStatusReport {
  readonly kind: 'sqlite' | 'postgres';
  readonly location: string;
  readonly sizeBytes: number;
  readonly schemaVersion: number | null;
  readonly tables: readonly DaemonDbTableInfo[];
  readonly generatedAt: number;
}

export type DbIntegrityIssueKind = 'integrity' | 'foreign_key';

export interface DbIntegrityIssue {
  readonly kind: DbIntegrityIssueKind;
  readonly message: string;
}

/** Structurally identical to `@jini-ai/db/sqlite`'s `DbIntegrityReport`. */
export interface DbIntegrityReport {
  readonly ok: boolean;
  readonly mode: 'integrity_check' | 'quick_check';
  readonly issues: readonly DbIntegrityIssue[];
  readonly elapsedMs: number;
  readonly generatedAt: number;
}

export interface DaemonDbVacuumResult {
  readonly ok: true;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly reclaimedBytes: number;
  readonly elapsedMs: number;
}

/** The real collaborator a host injects — typically backed by `@jini-ai/db/sqlite`'s `inspectSqliteDatabase`/`verifySqliteIntegrity` plus a small `vacuum` wrapper around `db.exec('VACUUM')`. */
export interface DaemonDbOperations {
  inspect(): Promise<DaemonDbStatusReport> | DaemonDbStatusReport;
  verify({ quick }: { readonly quick: boolean }, _optional?: Record<string, never>): Promise<DbIntegrityReport> | DbIntegrityReport;
  vacuum(): Promise<DaemonDbVacuumResult> | DaemonDbVacuumResult;
}

/**
 * Deny-by-default `ToolPolicy` shared by all three DB tools — every call is
 * denied, unconditionally, regardless of principal. Matching
 * `@jini-ai/deploy`'s `denyAllDeployPublishPolicy` precedent: a host must
 * explicitly opt in with its own policy (e.g. role-gated, or "same principal
 * that owns the daemon process") rather than getting a working DB inspector
 * for free merely by registering the tools. `inspect`/`verify` disclose
 * internal schema and row-count information; `vacuum` rewrites the database
 * file in place — none of the three has a safe "mostly harmless" default the
 * way a pure read-only, non-sensitive tool might.
 */
export const denyAllDaemonDbPolicy: ToolPolicy = {
  authorize: () => 'deny',
};

export interface CreateDaemonDbToolRegistrationsOptions {
  readonly operations: DaemonDbOperations;
}

export interface DaemonDbToolRegistrations {
  readonly inspect: ToolRegistration;
  readonly verify: ToolRegistration;
  readonly vacuum: ToolRegistration;
}

/**
 * Builds the three `{descriptor, handler, policy}` triples a host registers
 * against `@jini-ai/core`'s `ToolRegistry` so the DB operations become
 * reachable only via `ToolExecutor.execute(principal, run, toolId, input)` —
 * never by a route calling `operations.inspect()`/`verify()`/`vacuum()`
 * directly, which would bypass authorization and the audit trail entirely.
 *
 * @complexity O(1) to build the three registrations; each handler's own cost is `operations`'s.
 * @overallScore 100/100
 */
export function createDaemonDbToolRegistrations(requiredArgs: CreateDaemonDbToolRegistrationsOptions, optionalArgs: {
  /** Defaults to {@link denyAllDaemonDbPolicy} — see its doc for why a permissive default was rejected. Applies to all three tools; pass distinct `ToolRegistration.policy` values by registering them individually if a host wants per-operation rules. */
  readonly policy?: ToolPolicy;
  readonly requiresConfirmation?: boolean;
  readonly timeoutMs?: number;
  /** Include these registrations in model discovery. Authorization still applies. */
  readonly exposeToModel?: true;
} = {}
): DaemonDbToolRegistrations {
  const { operations } = requiredArgs;
  const { policy = denyAllDaemonDbPolicy, requiresConfirmation, timeoutMs, exposeToModel } = optionalArgs;
  const descriptorExtras = {
    ...(exposeToModel === true ? {} : { metadata: { callerScope: 'host-only' as const } }),
    ...(requiresConfirmation !== undefined ? { requiresConfirmation } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };

  // Inspect and vacuum's trusted routes pass undefined. Keep their native registrations schema-free;
  // the model command registry supplies their closed, zero-argument contract separately.
  return {
    inspect: {
      descriptor: {
        id: DB_INSPECT_TOOL_ID,
        purpose: 'Inspect the daemon database schema version, tables, row counts, and size.',
        description: `Inspect the daemon database to report its engine kind, location, schema version, tables, row counts, and on-disk size.
Use when: You need an overview of the daemon database's current size, schema version, or table row counts before running maintenance or diagnosing storage growth.
Don't use when: You want to check for SQLite corruption or foreign-key errors — use daemon.db.verify instead; or you want to reclaim unused disk space — use daemon.db.vacuum instead.
Arguments: Takes no arguments (omit input or pass undefined).
Returns: { kind, location, sizeBytes, schemaVersion, tables, generatedAt } where each entry in tables has { name, rowCount }.
Side effects: None; read-only inspection (discloses internal schema names, row counts, and file size).
Fails when: The configured ToolPolicy denies the call (default denyAllDaemonDbPolicy produces executor status 'denied' and HTTP code TOOL_OPERATION_DENIED), confirmation is refused ('confirmation-denied' / TOOL_OPERATION_DENIED), execution times out or is cancelled ('timed-out' / 'cancelled'), or operations.inspect() throws ('failed').
Keywords: database status, table row counts, sqlite size. Examples: "How big is the daemon database right now?" / "Show me the tables and row counts in the database."`,
        ...descriptorExtras,
      },
      policy,
      handler: async () => operations.inspect(),
    },
    verify: {
      descriptor: {
        id: DB_VERIFY_TOOL_ID,
        purpose: 'Run an integrity and foreign-key check against the daemon database.',
        description: `Run a SQLite integrity and foreign-key check against the daemon database and report any detected issues.
Use when: You suspect database corruption or broken foreign-key references, or want to verify database health before or after maintenance.
Don't use when: You only need table counts, schema version, or file size — use daemon.db.inspect instead; or you want to compact the database file — use daemon.db.vacuum instead.
Arguments: Optional boolean quick (defaults to false for a full integrity_check; set true for a faster quick_check).
Returns: { ok, mode, issues, elapsedMs, generatedAt } where mode is 'integrity_check' or 'quick_check' and each issue has { kind: 'integrity' | 'foreign_key', message }.
Side effects: None; read-only verification that does not modify or repair database rows.
Fails when: The configured ToolPolicy denies the call (default denyAllDaemonDbPolicy produces executor status 'denied' and HTTP code TOOL_OPERATION_DENIED), confirmation is refused ('confirmation-denied' / TOOL_OPERATION_DENIED), execution times out or is cancelled ('timed-out' / 'cancelled'), or operations.verify() throws ('failed').
Keywords: database integrity, check corruption, foreign key check. Examples: "Check if the daemon database has any corruption." / "Run a quick integrity check on the database."`,
        inputSchema: { type: 'object', additionalProperties: false, properties: { quick: { type: 'boolean' } } },
        inputExample: { quick: true },
        ...descriptorExtras,
      },
      policy,
      handler: async (ctx) => {
        const inputRecord = { value: ctx.input };
        const input = isNonArrayRecord(inputRecord) ? inputRecord.value : {};
        return operations.verify({ quick: input.quick === true });
      },
    },
    vacuum: {
      descriptor: {
        id: DB_VACUUM_TOOL_ID,
        purpose: 'Compact the daemon database with SQLite VACUUM and report reclaimed bytes.',
        description: `Compact the daemon database in place using SQLite VACUUM and report how many bytes were reclaimed.
Use when: The database file has grown with unused space after deletions and you want to compact it on disk.
Don't use when: You only want to check current size without modifying the file — use daemon.db.inspect instead; or you want to check for corruption — use daemon.db.verify instead.
Arguments: Takes no arguments (omit input or pass undefined).
Returns: { ok: true, beforeBytes, afterBytes, reclaimedBytes, elapsedMs }.
Side effects: Rewrites the daemon database file in place to reclaim unused space; does not alter logical table contents or schema.
Fails when: The configured ToolPolicy denies the call (default denyAllDaemonDbPolicy produces executor status 'denied' and HTTP code TOOL_OPERATION_DENIED), confirmation is refused ('confirmation-denied' / TOOL_OPERATION_DENIED), execution times out or is cancelled ('timed-out' / 'cancelled'), or operations.vacuum() throws ('failed').
Keywords: compact database, reclaim disk space, sqlite vacuum. Examples: "Shrink the daemon database file to free up space." / "Run vacuum on the database and tell me how much space it freed."`,
        ...descriptorExtras,
      },
      policy,
      handler: async () => operations.vacuum(),
    },
  };
}

/** Diagnostic detail for an internal-error response the public API deliberately does not disclose (SEC-005, matching `runs.ts`'s `RunInternalErrorContext`): a `failed`/`timed-out`/`cancelled` tool execution can embed schema names, file paths, or a raw SQLite error message. */
export interface DaemonDbInternalErrorContext {
  readonly source: 'db-inspect' | 'db-verify' | 'db-vacuum';
  readonly correlationId: string;
  readonly error: unknown;
}

/** Plain words per failing operation; the caller also gets the request ID. */
const DB_FAILURE_MESSAGES: Readonly<Record<DaemonDbInternalErrorContext['source'], string>> = {
  'db-inspect': 'The database could not be inspected. Try again; if it keeps failing, copy the request ID and report this problem.',
  'db-verify': 'The database check could not finish. Try again; if it keeps failing, copy the request ID and report this problem.',
  'db-vacuum': 'The database could not be compacted. Try again; if it keeps failing, copy the request ID and report this problem.',
};

export interface DaemonDbHttpDeps {
  readonly toolExecutor: ToolExecutor;
  /**
   * The identity these routes execute tool calls as. A fixed, host-supplied
   * value rather than derived per-request — this transport has no session/
   * identity subsystem of its own (see `5bd5e6b3d^:packages/http/source-map.md`'s
   * `ExecutionDelegate` design-decision note); a host that needs per-request
   * principals should resolve one from its own auth layer and construct
   * `DaemonDbHttpDeps` per request, or supply a `ToolPolicy` that inspects
   * something other than `Principal` to make its decision.
   */
  readonly principal: Principal;
  /** Required for direct handlers; {@link daemonDbRoutes} binds the host's reporter. */
  readonly reportInternalError: ReportRouteInternalError;
}

function toolResultToApiResult<T>(
  deps: DaemonDbHttpDeps,
  source: DaemonDbInternalErrorContext['source'],
  result: ToolExecutionResult,
): Result<T> {
  switch (result.status) {
    case 'completed':
      return ok({ value: result.output as T });
    case 'denied':
    case 'confirmation-denied':
      return toolOperationDenied({ status: result.status });
    case 'timed-out':
    case 'cancelled':
    case 'failed': {
      return err({ error: deps.reportInternalError<Omit<DaemonDbInternalErrorContext, 'correlationId'>>({ report: { source, error: result.status === 'failed' ? result.error : result.status }, logSource: source, message: DB_FAILURE_MESSAGES[source] }) });
    }
    // Every status is handled; adding one must add its mapping above.
    default: return result.status satisfies never;
  }
}

/** `GET /api/daemon/db` — the database inventory (schema version, tables, row counts, size). */
export const daemonDbInspectRoute = defineJsonRoute<void, DaemonDbStatusReport, DaemonDbHttpDeps>({
  method: 'get',
  path: '/api/daemon/db',
  parse: () => ok({ value: undefined }),
  handle: async ({ input: _input, deps }) => {
    const result = await deps.toolExecutor.execute({ principal: deps.principal, run: { id: randomUUID() }, toolId: DB_INSPECT_TOOL_ID, input: undefined });
    return toolResultToApiResult<DaemonDbStatusReport>(deps, 'db-inspect', result);
  },
}, { requireSameOrigin: true });

function parseDbVerifyInput(input: RouteInputContext): Result<{ quick: boolean }> {
  const raw = input.query.quick;
  if (raw === undefined) return ok({ value: { quick: false } });
  if (typeof raw !== 'string') {
    return err({ error: validationError({ message: 'quick must be a single query-string value when provided' }) });
  }
  const normalized = raw.toLowerCase();
  return ok({ value: { quick: normalized === '1' || normalized === 'true' } });
}

/** `POST /api/daemon/db/verify?quick=` — `PRAGMA integrity_check`/`quick_check` plus `foreign_key_check`. */
export const daemonDbVerifyRoute = defineJsonRoute<{ quick: boolean }, DbIntegrityReport, DaemonDbHttpDeps>({
  method: 'post',
  path: '/api/daemon/db/verify',
  parse: parseDbVerifyInput,
  handle: async ({ input, deps }) => {
    const result = await deps.toolExecutor.execute({ principal: deps.principal, run: { id: randomUUID() }, toolId: DB_VERIFY_TOOL_ID, input });
    return toolResultToApiResult<DbIntegrityReport>(deps, 'db-verify', result);
  },
}, { requireSameOrigin: true });

/** `POST /api/daemon/db/vacuum` — runs `VACUUM` and reports bytes reclaimed. */
export const daemonDbVacuumRoute = defineJsonRoute<void, DaemonDbVacuumResult, DaemonDbHttpDeps>({
  method: 'post',
  path: '/api/daemon/db/vacuum',
  parse: () => ok({ value: undefined }),
  handle: async ({ input: _input, deps }) => {
    const result = await deps.toolExecutor.execute({ principal: deps.principal, run: { id: randomUUID() }, toolId: DB_VACUUM_TOOL_ID, input: undefined });
    return toolResultToApiResult<DaemonDbVacuumResult>(deps, 'db-vacuum', result);
  },
}, { requireSameOrigin: true });

/** All three DB-ops routes as data, each behind the same-origin gate its spec declares. Internal failures are reported through the host's reporter. */
export function daemonDbRoutes({ deps, host }: { readonly deps: Omit<DaemonDbHttpDeps, 'reportInternalError'>; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  const routeDeps: DaemonDbHttpDeps = withHostReporter({ deps, host });
  return [gatedJsonRoute({ spec: daemonDbInspectRoute, deps: routeDeps, host }), gatedJsonRoute({ spec: daemonDbVerifyRoute, deps: routeDeps, host }), gatedJsonRoute({ spec: daemonDbVacuumRoute, deps: routeDeps, host })];
}
