import type { DelegatedResultCorrelation } from '../delegated-result-correlation.js';
import type { Principal } from '@jini-ai/core';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { delegatedToolRoutes } from '../http/delegated-tools.js';
import { toolCatalogRoutes, type ToolCatalogQuery } from '../http/tool-catalog.js';
import { componentCatalogRoutes, type ComponentCatalogQuery } from '../http/component-catalog.js';
import { getActiveRoute } from '../http/active-context.js';
import { messageRelayRoutes, type MessageRelayHttpDeps } from '../http/message-relay.js';
import type { RunActiveContextAnswer } from '../http/run-active-context.js';
import type { DaemonRouteHost } from '../http/route-host.js';
import { gatedJsonRoute } from '../http/route-table.js';
import { authorizeRunBearer, type RunScopedCredentials } from '../run-credentials.js';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { DaemonRunServices } from '../run-services.js';
import { ClientFacingError, defineJsonRoute, ok, withRouteMiddleware, type ServerRoute } from '@jini-ai/core/contracts/server';
import type { RunToolViews } from './run-tools.js';
import { assistantHostError, type AssistantBridgeAppPort, type Pad } from './ports.js';

type PreparedApp = Awaited<ReturnType<AssistantBridgeAppPort['prepare']>>;
export type ListenerLease = Awaited<ReturnType<PreparedApp['listen']>>;
type BridgeAuthenticate = Parameters<AssistantBridgeAppPort['prepare']>[0]['authenticate'];
export interface BridgeHelpers {
  readonly agentExecutor: MessageRelayHttpDeps['agentExecutor'] | undefined;
  readonly readActiveContext: ((required: { runId: string }) => RunActiveContextAnswer | Promise<RunActiveContextAnswer>) | undefined;
}

function scopedActiveContextRoutes({ read, host, authenticate }: {
  read: BridgeHelpers['readActiveContext']; host: DaemonRouteHost; authenticate: BridgeAuthenticate;
}, _optional: Pad = {}): readonly ServerRoute[] {
  if (read === undefined) return [];
  // Keep wire compatibility with the generic read, but use the bearer instead of a shared focus pointer.
  const spec = defineJsonRoute<void, RunActiveContextAnswer, NonNullable<BridgeHelpers['readActiveContext']>, string>({
    method: 'get', path: getActiveRoute.path, parse: () => ok({ value: undefined }),
    handle: async ({ deps, context }) => ok({ value: context === undefined ? { active: false } : await deps({ runId: context }) }),
  }, { requireSameOrigin: true, ports: {
    authenticate: ({ request }) => requireBridgeCaller({ request, authenticate }).runId,
  } });
  return [gatedJsonRoute({ spec, deps: read, host })];
}

function requireBridgeCaller({ request, authenticate }: { request: Request; authenticate: BridgeAuthenticate }, _optional: Pad = {}) {
  const decision = authenticate({ authorization: request.headers.get('authorization') ?? undefined });
  if (!decision.allowed) throw new ClientFacingError({ apiError: { code: 'UNAUTHORIZED', message: decision.error } });
  return decision.caller;
}

/** Reuse the live-run bearer gate even when an adapter dispatches routes directly. */
function componentRoutes({ catalog, host, authenticate }: {
  catalog: ComponentCatalogQuery | undefined; host: DaemonRouteHost; authenticate: BridgeAuthenticate;
}) {
  if (catalog === undefined) return [];
  return componentCatalogRoutes({ deps: { catalog }, host }).map(route => withRouteMiddleware({ route,
    middleware: [({ request, next }) => {
      const decision = authenticate({ authorization: request.headers.get('authorization') ?? undefined });
      return decision.allowed ? next() : Response.json({ error: decision.error }, { status: decision.status });
    }],
  }));
}

export async function listenForBridge(
  { app, reporter, principal, lifecycle, services, credentials, catalogFor, toolViews, correlation, componentCatalog, helpers }: {
    app: AssistantBridgeAppPort;
    reporter: ErrorReporter;
    principal: Principal;
    lifecycle: RunLifecycle;
    services: DaemonRunServices;
    credentials: RunScopedCredentials;
    catalogFor: (required: { runId: string }) => ToolCatalogQuery;
    toolViews: Pick<RunToolViews<unknown>, 'get'>;
    correlation: DelegatedResultCorrelation | undefined;
    componentCatalog?: ComponentCatalogQuery;
    helpers?: BridgeHelpers;
  },
  _optional: Pad = {},
): Promise<ListenerLease> {
  const authenticate: BridgeAuthenticate = ({ authorization }, _optional = {}) => authorizeRunBearer({ authorization, runScopedCallers: credentials });
  const prepared = await app.prepare({ reporter, authenticate });
  const host = prepared.routeHost;
  const { registry, toolExecutor } = services;
  prepared.mount({ routes: [
    ...componentRoutes({ catalog: componentCatalog, host, authenticate }),
    ...toolCatalogRoutes({ deps: { catalogFor: ({ request }) => {
      return catalogFor({ runId: requireBridgeCaller({ request, authenticate }).runId });
    } }, host }),
    ...delegatedToolRoutes({ deps: {
      lifecycle, toolExecutor, toolRegistry: registry, resolvePrincipal: () => principal,
      ...(correlation === undefined ? {} : { delegatedResultCorrelation: correlation }),
    }, host }, { runScopedCallers: credentials, toolsForRun: ({ runId }) => {
      const view = toolViews.get({ runId });
      if (!view) throw new ClientFacingError({ apiError: { code: 'NOT_FOUND', message: 'run tool view is unavailable' } });
      return view;
    } }),
    ...scopedActiveContextRoutes({ read: helpers?.readActiveContext, host, authenticate }),
    ...(helpers?.agentExecutor ? messageRelayRoutes({ agentExecutor: helpers.agentExecutor, runScopedCallers: credentials }) : []),
  ] });
  return prepared.listen({ host: '127.0.0.1', port: 0 });
}

/** The adapter returns a bare HTTP origin, never a hostname alias, credentials or a URL path. */
export function validateBridgeUrl({ url }: Pick<ListenerLease, 'url'>, _optional: Pad = {}): string {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(url);
  if (!match || Number(match[1]) > 65_535 || match[0] !== url) {
    throw assistantHostError({ message: 'Assistant bridge must return an HTTP IPv4 loopback origin with a nonzero port.' });
  }
  return url.endsWith('/') ? url.slice(0, -1) : url;
}
