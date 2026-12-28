import { AsyncLocalStorage } from 'node:async_hooks';
import { definePack, type Principal } from '@jini-ai/core';
import { delegatedToolRoutes, type DelegatedToolExecuteRequest, type RunStartHandler } from '@jini-ai/daemon/http';

import type { FeatureBuildContext, FeatureComposition } from './feature.js';
import { mountRoutes } from './mount-routes.js';

/** The bridge owns write failures for every built-in, including streamed replies. */
export function mountBuiltinRoutes(
  { app, routes, context }: Parameters<typeof mountRoutes>[0] & { context: FeatureBuildContext },
  _optional: Record<string, never> = {},
): void {
  const reporter = context.routeHost.context.errors?.reporter;
  mountRoutes({ app, routes }, reporter ? { reporter } : {});
}

/** Thrown when a feature is activated without the host-supplied options it cannot default. */
export function requireOptions<T>(value: T | undefined, featureId: string, optionPath: string): T {
  if (value === undefined) {
    throw new Error(
      `jini: feature "${featureId}" is active but "${optionPath}" was not supplied — ` +
        `this feature has no zero-config default. Supply it, or disable "${featureId}".`,
    );
  }
  return value;
}

/** Keep route creation in the HTTP phase; composition-time option checks remain at each feature. */
export function httpRoutePack({ name, context, routes }: {
  name: string;
  context: FeatureBuildContext;
  routes: (context: FeatureBuildContext) => Parameters<typeof mountRoutes>[0]['routes'];
}, _optional: Record<string, never> = {}): FeatureComposition['pack'] {
  return definePack({ name, deps: [], services: () => ({ context }) }, {
    http: ({ app, services }) => mountBuiltinRoutes({ app, routes: routes(services.context), context: services.context }),
  });
}

/** Resolves a delegated caller through the host's identity owner, refusing absent resolution.
 * @throws Error when the host supplies no resolver. O(1) plus the host resolver's work. */
export function resolveDelegatedToolPrincipal({ request, resolvePrincipal }: {
  request: DelegatedToolExecuteRequest;
  resolvePrincipal: ((request: DelegatedToolExecuteRequest) => Principal | Promise<Principal>) | undefined;
}, _options = {}): Principal | Promise<Principal> {
  if (!resolvePrincipal) throw new Error('Delegated tool calls require a host principal resolver');
  return resolvePrincipal(request);
}

export function delegatedFeatureRoutes(
  { context, resolvePrincipal }: {
    context: FeatureBuildContext;
    resolvePrincipal: ((request: DelegatedToolExecuteRequest) => Principal | Promise<Principal>) | undefined;
  },
  _optional: Record<string, never> = {},
): ReturnType<typeof delegatedToolRoutes> {
  // The older route projects a new API error after consulting its trusted executor receipt.
  // Carry that receipt only for this invocation, before the generic JSON adapter sees the error.
  const receipt = new AsyncLocalStorage<{ errorId?: string }>();
  const host = {
    ...context.routeHost,
    context: {
      ...context.routeHost.context,
      ownsReturnedIncident: ({ error }: { error: { requestId?: string } }) => {
        const proof = receipt.getStore()?.errorId;
        return proof !== undefined && proof === error.requestId;
      },
    },
  };
  const routes = delegatedToolRoutes({
    host,
    deps: {
      lifecycle: context.kernel.lifecycle,
      toolExecutor: context.kernel.toolExecutor,
      // The same registry `toolExecutor` was built over, so a `requireReadOnly` call (the
      // daemon-side half of `@jini-ai/mcp`'s `execute_readonly_delegated_tool`) is checked
      // against the descriptor that will actually run. Omitting it would not weaken the
      // gate — an unverifiable constraint is refused, never waived — it would just make the
      // read-only gateway refuse everything, so a kernel host gets it wired by default.
      toolRegistry: context.kernel.registry,
      resolvePrincipal: ({ request }) => resolveDelegatedToolPrincipal({ request, resolvePrincipal }),
      describeInternalError: ({ errorId }) => {
        const current = receipt.getStore();
        if (current && errorId !== undefined) current.errorId = errorId;
        return undefined;
      },
    },
  });
  return routes.map(route => ({
    ...route,
    handler: (input, optional) => receipt.run({}, () => route.handler(input, optional)),
  }));
}

/**
 * The runs route pack's optional deps, each only when set. The lifecycle logs references to the
 * tool-result media store's objects; the runs route serves them back from the same store.
 */
export function optionalRunRouteDeps({ onStarted, kernel }: {
  readonly onStarted: RunStartHandler | undefined;
  readonly kernel: Pick<FeatureBuildContext['kernel'], 'toolResultMedia'>;
}) {
  return {
    ...(onStarted === undefined ? {} : { onStarted }),
    ...(kernel.toolResultMedia === undefined ? {} : { toolResultMedia: kernel.toolResultMedia }),
  };
}
