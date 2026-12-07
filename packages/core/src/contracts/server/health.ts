/** The portable probe specs keep raw and daemon hosts on the same wire contract. */
import { defineJsonRoute, type JsonRouteSpec } from './json-route.js';
import { err, ok } from './result.js';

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
  _optional: Record<string, never> = {},
): JsonRouteSpec<void, LivenessResponse, HealthHttpDeps> {
  return defineJsonRoute<void, LivenessResponse, HealthHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: async ({ deps }) => ok({ value: { ok: true, version: await deps.getVersion() } }),
  });
}

export function defineReadinessRoute(
  { path }: { path: string },
  _optional: Record<string, never> = {},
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
  _optional: Record<string, never> = {},
): JsonRouteSpec<void, VersionResponse, HealthHttpDeps> {
  return defineJsonRoute<void, VersionResponse, HealthHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: async ({ deps }) => ok({ value: { version: await deps.getVersion() } }),
  });
}
