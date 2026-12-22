/**
 * Serves the identity of the build the server is running, so a browser tab that loaded an older
 * build can find out (`@jini-ai/ui/build-identity` is the matching client).
 */
import { jsonResponse, ok, type ServerRoute } from '@jini-ai/core/contracts/server';
import { defineJsonRoute } from './adapter.js';
import type { JsonRouteSpec } from './types.js';

export interface BuildIdentityHttpDeps {
  /** An opaque string the host chooses (commit, release, artifact hash). Only equality is compared. */
  readonly getBuildIdentity: () => Promise<string> | string;
}

export interface BuildIdentityResponse {
  readonly buildIdentity: string;
}

// A cached answer would keep reporting the old build, which is the one thing this route must not do.
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** The spec for Express hosts that mount with `mountJsonRoute`. */
export function defineBuildIdentityRoute(
  { path }: { path: string },
): JsonRouteSpec<void, BuildIdentityResponse, BuildIdentityHttpDeps> {
  return defineJsonRoute<void, BuildIdentityResponse, BuildIdentityHttpDeps>({
    method: 'get', path, parse: () => ok({ value: undefined }),
    handle: async ({ deps }) => ok({ value: { buildIdentity: await deps.getBuildIdentity() } }),
  }, { responseHeaders: NO_STORE });
}

/** The same answer as a framework-neutral `ServerRoute`, for raw hosts. */
export function buildIdentityRoute(
  { deps }: { readonly deps: BuildIdentityHttpDeps },
  { path = '/build-identity' }: { readonly path?: string } = {},
): ServerRoute {
  return {
    method: 'GET',
    path,
    async handler() {
      const body: BuildIdentityResponse = { buildIdentity: await deps.getBuildIdentity() };
      return jsonResponse({ status: 200, body }, { headers: NO_STORE });
    },
  };
}
