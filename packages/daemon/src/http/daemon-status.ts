/**
 * @module daemon-status
 *
 * Generic daemon status + shutdown routes, ported from an origin daemon's
 * status/shutdown route pair — see `archived provenance ledger`'s routes-classification
 * table for the full origin file's MIXED verdict and exact provenance. Only
 * the product-neutral half of that file is here: the origin's plugin-count
 * field, a product-specific config-dir path, and a sandbox-mode flag were all
 * dropped rather than carried over, since none of those concepts exist in the
 * engine kernel. Everything a caller needs is injected via `DaemonStatusDeps`
 * rather than read from globals, so this module has no dependency on any
 * particular process/runtime wiring.
 */
import { orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { defineJsonRoute, ok } from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';

/**
 * Everything the two routes below need, supplied by the caller. `requestShutdown`
 * is a callback rather than this module calling `process.emit('SIGTERM')`
 * directly, because whether that actually terminates the process depends on a
 * listener the caller (not this package) is responsible for registering — see
 * the origin file's own comment on this being a best-effort signal, not a
 * guaranteed one.
 */
export interface DaemonStatusDeps {
  /** Resolves the running daemon's version string. May be sync or async. */
  getVersion: () => Promise<string> | string;
  /** The host the daemon is bound to, echoed back verbatim. */
  host: string;
  /** Returns the daemon's resolved listen port. */
  getPort: () => number;
  /** The daemon's data directory, echoed back verbatim. */
  dataDir: string;
  /** Returns whether a shutdown has already been requested. */
  isShuttingDown: () => boolean;
  /** Invoked (after the response is sent) when a shutdown is requested. */
  requestShutdown: () => void;
  /** Schedules shutdown after the acknowledgement. Node hosts default to setImmediate. */
  deferShutdown?: (required: { callback: () => void }) => void;
}

export interface DaemonStatusResponse {
  ok: true;
  version: string;
  host: string;
  port: number;
  dataDir: string;
  shuttingDown: boolean;
  pid: number;
}

export interface DaemonShutdownResponse {
  ok: true;
  scheduled: true;
}

/**
 * `GET /api/daemon/status` — an operator-detail endpoint callers can poll to read the daemon's
 * version/host/port/data-dir/shutdown state. **Not the liveness/readiness contract** — this route
 * has no dedicated always-open exemption in `api-security-middleware.ts`'s `OPEN_PROBE_PATHS` the
 * way `health.ts`'s six routes do, and was never *documented* as one even though nothing here
 * technically gated it same-origin either. A monitoring probe should poll `GET /health`/`GET
 * /ready` (`health.ts`) instead — those are purpose-built for that job (plain liveness vs. a real,
 * injectable readiness check) and are guaranteed reachable without a bearer token or an `Origin`
 * header. This route is still useful for a human/CLI wanting the richer operator detail below.
 */
export const daemonStatusRoute = defineJsonRoute<void, DaemonStatusResponse, DaemonStatusDeps>({
  method: 'get', path: '/api/daemon/status', parse: () => ok({ value: undefined }), handle: async ({ input: _input, deps }) => {
    const version = await deps.getVersion();
    return ok({
      value: {
        ok: true,
        version,
        host: deps.host,
        port: deps.getPort(),
        dataDir: deps.dataDir,
        shuttingDown: deps.isShuttingDown(),
        pid: process.pid,
      }
    });
  }
});

function deferShutdownOnNode({ callback }: { callback: () => void }): void {
  setImmediate(callback);
}

function scheduleShutdown(
  { deps, reporter }: { deps: DaemonStatusDeps; reporter: Pick<ErrorReporter, 'record'> | undefined },
  _optional: Record<string, never> = {},
): void {
  const defer = deps.deferShutdown ?? deferShutdownOnNode;
  const step = 'Shutdown daemon';
  defer({ callback: () => {
    // The callback owns the returned work after the HTTP acknowledgement has completed.
    void orFallback({ work: () => deps.requestShutdown(), fallback: undefined, step }, {
      observe: ({ error }) => { recordFailureReference({ error, step, operation: 'daemon.shutdown' }, { reporter }); },
    });
  } });
}

/**
 * `POST /api/daemon/shutdown` — schedules a graceful shutdown. Responds
 * immediately (matching the origin's behavior) and defers the actual
 * `requestShutdown()` call via `setImmediate` so the response has already been
 * written before whatever the caller's shutdown callback does takes effect.
 * Gated same-origin: this is a control-plane action, not a public read.
 */
export const daemonShutdownRoute = defineJsonRoute<void, DaemonShutdownResponse, DaemonStatusDeps>({
  method: 'post', path: '/api/daemon/shutdown', parse: () => ok({ value: undefined }), handle: ({ input: _input, deps }, optional) => {
    scheduleShutdown({ deps, reporter: optional?.reporter });
    return ok({ value: { ok: true, scheduled: true } });
  }
}, { requireSameOrigin: true });

/** Both daemon-status routes as data; the shutdown route sits behind the same-origin gate its spec declares. */
export function daemonStatusRoutes({ deps, host }: { readonly deps: DaemonStatusDeps; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  return [gatedJsonRoute({ spec: daemonStatusRoute, deps, host }), gatedJsonRoute({ spec: daemonShutdownRoute, deps, host })];
}
