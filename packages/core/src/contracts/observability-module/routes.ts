/** @file How the module's HTTP handlers reach a host's server. Draft, see `./index.ts`. */
import type { ServerRoute } from '../server.js';

/** What the host must check before a handler runs. `'read'` shows recorded data, `'write'` clears
 * it or changes settings, `'ingest'` accepts measurements from the app's own pages. */
export type ObservabilityRouteAccess = 'read' | 'write' | 'ingest';

/** One route. `path` is relative, such as `/timings`; the host adds its own prefix. */
export interface ObservabilityRoute extends ServerRoute {
  /** Stable, so a host can leave a route out or give it an older path. */
  readonly id: string;
  readonly access: ObservabilityRouteAccess;
}

/** Implemented by the host. The route mounter checks authorization before running a handler. */
export interface ObservabilityRouteHost {
  mount(route: ObservabilityRoute): void;
}
