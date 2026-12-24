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

/** Implemented by the host.
 *
 * @agent-note The module's handlers do no sign-in check of their own. An implementation must run the
 * host's check for `route.access` before `route.handler`, and refuse an access value it does not
 * know. Mounting a handler without one publishes the app's recorded data. */
export interface ObservabilityRouteHost {
  mount(route: ObservabilityRoute): void;
}
