/**
 * @file A daemon route together with the names of the gates in front of it. A route is a method,
 * a path and a handler; once a gate is wrapped around the handler it can no longer be seen from
 * outside. Building every gated route through {@link gated} keeps the gate names beside the route,
 * so a test can read "which gates, in which order" from the route list without sending a request.
 */
import { hostedJsonRoute, withRouteMiddleware, type JsonRouteSpec, type ServerMiddleware, type ServerRoute } from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from './route-host.js';
export { withHostReporter } from '@jini-ai/core/contracts/server';

/** The gates a daemon route can sit behind. */
export type DaemonGateName = 'require-auth' | 'same-origin' | 'tool-exec-caller' | 'frontend-session-owner' | 'remote-bridge-token';

/** A daemon route plus the names of its gates, in run order. Usable wherever a `ServerRoute` is. */
export interface DaemonRoute extends ServerRoute {
  readonly gates: readonly DaemonGateName[];
}

/**
 * One gate of a route. `middleware` is left out for a gate the route's own handler runs
 * (`same-origin` on a JSON route is checked by the JSON route itself): the name is still recorded.
 */
export interface DaemonGate {
  readonly name: DaemonGateName;
  readonly middleware?: ServerMiddleware;
}

/** `route` behind `gates`, first gate outermost. A gate that refuses answers itself and the handler is not called. */
export function gated({ route, gates }: { readonly route: ServerRoute; readonly gates: readonly DaemonGate[] }, _optional: Record<string, never> = {}): DaemonRoute {
  const middleware = gates.flatMap((gate) => (gate.middleware ? [gate.middleware] : []));
  const guarded = middleware.length > 0 ? withRouteMiddleware({ route, middleware }) : route;
  return { ...guarded, gates: gates.map((gate) => gate.name) };
}

function gateNames(route: ServerRoute): readonly string[] {
  const { gates } = route as Partial<DaemonRoute>;
  return Array.isArray(gates) ? [...gates] : [];
}

/** Method, path and gate names of each route, in list order. A route built without {@link gated} has no gates. For tests. */
export function describeRoutes({ routes }: { readonly routes: readonly ServerRoute[] }, _optional: Record<string, never> = {}): { method: string; path: string; gates: readonly string[] }[] {
  return routes.map((route) => ({ method: route.method, path: route.path, gates: gateNames(route) }));
}

/**
 * One JSON route spec as a daemon route: the host's incident reporter applied, the body limit the
 * tighter of the spec's and the host's, and a
 * `same-origin` gate named when the spec asks for it (the JSON route itself runs that check).
 * @param required.spec - The route's declaration.
 * @param required.deps - What the route's `handle` is given.
 * @param required.host - The host the route list was built for.
 */
export function gatedJsonRoute<Input, Output, Deps, Context = undefined>(
  { spec, deps, host }: { readonly spec: JsonRouteSpec<Input, Output, Deps, Context>; readonly deps: Deps; readonly host: DaemonRouteHost },
  _optional: Record<string, never> = {},
): DaemonRoute {
  return gated({
    route: hostedJsonRoute({ spec, deps, host }),
    gates: spec.requireSameOrigin ? [{ name: 'same-origin' }] : [],
  });
}
