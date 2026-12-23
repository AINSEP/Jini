/** @file HTTP handlers over a reader, for any server.
 *
 * @agent-note The handlers check no sign-in. `host.mount` must run the app's check for
 * `route.access` before `route.handler`; see `ObservabilityRouteHost`. */
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import type { OriginContext } from '@jini-ai/core/contracts/server';
import type { ObservabilityExportStatus, ObservabilityReader, ObservabilityRouteHost } from '@jini-ai/core/contracts/observability-module';
import { browserIngestRoute, type BrowserIngestOptions } from './browser-ingest.js';
import { InvalidValue, fields, finite, optional } from './check.js';
import { readRoutes } from './reads.js';
import { jsonBody, RouteRefusal, toRoute, type ObservabilityRouteFailure, type RouteDefinition } from './respond.js';

export type { BrowserIngestOptions } from './browser-ingest.js';
export type { BrowserErrorReceipt } from './browser-deliver.js';
export type { ObservabilityRouteFailure } from './respond.js';

export interface ObservabilityRoutesDependencies {
  readonly host: ObservabilityRouteHost;
  readonly reader: ObservabilityReader;
}

interface SharedRouteOptions {
  /** Absent mounts no clear route. */
  readonly clear?: ((request: TraceClearRequest) => Promise<TraceClearResult>) | undefined;
  /** Absent mounts no export status route. */
  readonly exportStatus?: (() => Promise<readonly ObservabilityExportStatus[]>) | undefined;
  readonly onError?: ObservabilityRouteFailure | undefined;
}

/** `ingest` mounts the route a page sends its measurements to; absent mounts none. `origin` refuses a
 * POST from another origin, and is required with `ingest`. Without it, a POST must still be sent as
 * JSON. */
export type ObservabilityRoutesOptions = SharedRouteOptions & (
  | { readonly ingest: BrowserIngestOptions; readonly origin: OriginContext }
  | { readonly ingest?: undefined; readonly origin?: OriginContext | undefined }
);

const clearRequest = fields<TraceClearRequest>({ before: optional(finite) });

/** A body that names a time clears only what is older; `{}` clears everything. */
function parseClear(body: unknown): TraceClearRequest {
  try {
    const request = clearRequest(body, 'body');
    // A misspelt `before` must not turn a partial clear into a full one.
    const unknown = Object.keys(body as object).find(key => key !== 'before');
    if (unknown !== undefined) throw new InvalidValue(`'body.${unknown.slice(0, 64)}' is not a field of a clear request`);
    return request;
  } catch (error) {
    if (!(error instanceof InvalidValue)) throw error;
    throw new RouteRefusal({ status: 400, code: 'observability_invalid_clear', message: error.message });
  }
}

function clearRoute(clear: NonNullable<ObservabilityRoutesOptions['clear']>): RouteDefinition {
  return {
    id: 'clear', path: '/clear', method: 'POST', access: 'write',
    answer: async request => clear(parseClear(await jsonBody({ request, maxBytes: 1024 }))),
  };
}

function exportStatusRoute(exportStatus: NonNullable<ObservabilityRoutesOptions['exportStatus']>): RouteDefinition {
  return {
    id: 'export_status', path: '/export/status', method: 'GET', access: 'read',
    answer: async () => ({ exporters: await exportStatus() }),
  };
}

/** Mounts a read route per read the reader has, plus clear, export status and browser measurements
 * when given. */
export function mountObservabilityRoutes(required: ObservabilityRoutesDependencies, options: ObservabilityRoutesOptions = {}): void {
  const { host, reader } = required;
  const { clear, exportStatus, ingest, onError, origin } = options;
  const definitions = [
    ...readRoutes(reader),
    ...(clear === undefined ? [] : [clearRoute(clear)]),
    ...(exportStatus === undefined ? [] : [exportStatusRoute(exportStatus)]),
    ...(ingest === undefined ? [] : [browserIngestRoute(ingest)]),
  ];
  for (const definition of definitions) host.mount(toRoute(definition, { onError, origin }));
}
