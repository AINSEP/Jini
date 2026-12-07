import {
  defineLivenessRoute, defineReadinessRoute, defineVersionRoute, jsonErrorResponse, jsonResponse,
  type HealthHttpDeps, type JsonRouteSpec, type ServerRoute,
} from '@jini-ai/core/contracts/server';

export type {
  HealthHttpDeps, HealthReadinessResult, LivenessResponse, ReadinessResponse, VersionResponse,
} from '@jini-ai/core/contracts/server';

interface ProbeArgs { readonly deps: HealthHttpDeps }
interface ProbeOptions { readonly path?: string }

function plainProbe<Output>({ spec, deps }: { spec: JsonRouteSpec<void, Output, HealthHttpDeps>; deps: HealthHttpDeps }): ServerRoute {
  return {
    method: 'GET',
    path: spec.path,
    // The raw host owns unexpected failures; this adapter only translates the typed probe result.
    async handler() {
      const result = await spec.handle({ input: undefined, deps });
      return result.ok ? jsonResponse({ status: 200, body: result.value }) : jsonErrorResponse({ error: result.error });
    },
  };
}

/** Always reports the running version, without asking dependencies whether they are ready. */
export function livenessRoute({ deps }: ProbeArgs, { path = '/health' }: ProbeOptions = {}): ServerRoute {
  return plainProbe({ spec: defineLivenessRoute({ path }), deps });
}

/** Reports host-owned dependency checks and returns 503 when a check declares it is not ready. */
export function readinessRoute({ deps }: ProbeArgs, { path = '/ready' }: ProbeOptions = {}): ServerRoute {
  return plainProbe({ spec: defineReadinessRoute({ path }), deps });
}

/** Reports the running version without the liveness fields. */
export function versionRoute({ deps }: ProbeArgs, { path = '/version' }: ProbeOptions = {}): ServerRoute {
  return plainProbe({ spec: defineVersionRoute({ path }), deps });
}
