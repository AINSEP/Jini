/** The portable probe specs keep raw and daemon hosts on the same wire contract. */
import {
  defineJsonRoute, err, jsonErrorResponse, jsonResponse, ok, type JsonRouteSpec, type ServerRoute,
} from '@jini-ai/core/contracts/server';

export interface HealthReadinessResult {
  readonly ok: boolean;
  readonly checks: Record<string, boolean>;
}

export interface HealthHttpDeps {
  /** Resolves the running build version synchronously or asynchronously. */
  readonly getVersion: () => Promise<string> | string;
  /** Host-owned readiness probe (e.g. "is the sqlite handle healthy and is the process not mid-shutdown"). Defaults to always-ready (`{ok: true, checks: {}}`) — a host with nothing worth checking gets a working route with no wiring required. */
  readonly checkReadiness?: () => Promise<HealthReadinessResult>;
}

async function defaultCheckReadiness(): Promise<HealthReadinessResult> {
  return { ok: true, checks: {} };
}

export interface LivenessResponse {
  readonly ok: true;
  /** The running build version. */
  readonly version: string;
}

export interface ReadinessResponse {
  readonly ok: true;
  /** True on a successful readiness check, alongside ok. */
  readonly ready: true;
  /** The running build version. */
  readonly version: string;
  readonly checks: Record<string, boolean>;
}

export interface VersionResponse {
  readonly version: string;
}

export function defineLivenessRoute(
  { path }: { path: string },
): JsonRouteSpec<void, LivenessResponse, HealthHttpDeps> {
  return defineJsonRoute<void, LivenessResponse, HealthHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: async ({ deps }) => ok({ value: { ok: true, version: await deps.getVersion() } }),
  });
}

export function defineReadinessRoute(
  { path }: { path: string },
): JsonRouteSpec<void, ReadinessResponse, HealthHttpDeps> {
  return defineJsonRoute<void, ReadinessResponse, HealthHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }), handle: async ({ deps }) => {
      const checkReadiness = deps.checkReadiness ?? defaultCheckReadiness;
      const [result, version] = await Promise.all([checkReadiness(), deps.getVersion()]);
      if (!result.ok) {
        return err({ error: { code: 'SERVICE_UNAVAILABLE', message: 'service not ready', details: { checks: result.checks } } });
      }
      return ok({ value: { ok: true, ready: true, version, checks: result.checks } });
    },
  });
}

export function defineVersionRoute(
  { path }: { path: string },
): JsonRouteSpec<void, VersionResponse, HealthHttpDeps> {
  return defineJsonRoute<void, VersionResponse, HealthHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: async ({ deps }) => ok({ value: { version: await deps.getVersion() } }),
  });
}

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
