import { defineJsonRoute, ok, type JsonRouteAuthorize } from '@jini-ai/core/contracts/server';
import { readDeploymentOverview, type DeploymentOverviewSnapshotDeps } from '../../../system-status/deployment-overview.js';
import type { DeploymentOverviewSnapshot } from '@jini-ai/core/contracts/site/cms-system-deploy';

/**
 * @file Admin Deployment panel → Overview tab backend.
 *
 * `GET /api/admin/v1/workspaces/:workspaceId/system/deployment-overview` — a read-only snapshot of
 * how THIS instance is currently running, for the self-hosted-developer audience the Deployment
 * panel targets. Every field is a direct read of a value the host process already computed at boot
 * or can compute for free; nothing is measured, inferred, or fabricated.
 *
 * Mirrors `module-status.ts`'s shape (workspace 404 → `system.read` authorize → 403 on denial, the
 * 404 and 403 being the host ports'), reusing the same permission — this is one more system-status
 * read, not a new kind of capability. `entityType: "deployment-status"` is a route-specific
 * descriptive string rather than a shared literal across unrelated resources.
 *
 * The spec owns the one rule that needs the database — whether the seeded owner is still on the
 * publicly-documented default password — and the host owns every process-state read (runtime mode,
 * env presence, the site-key resolution, storage paths), injected as `buildSnapshot`.
 */

export type { DeploymentOwnerLookupFn, DeploymentOverviewSnapshotFn } from '../../../system-status/deployment-overview.js';

/** The deps this route reads. */
export interface DeploymentOverviewRouteDeps extends DeploymentOverviewSnapshotDeps {}

/** The fields of the authenticated principal this route's host ports read. */
export interface DeploymentOverviewPrincipal { id: string }

/** `GET .../system/deployment-overview`: the live deployment snapshot.
 * @complexity O(1) plus the injected reads.
 */
export const deploymentOverviewRoute = defineJsonRoute<Record<string, never>, DeploymentOverviewSnapshot, DeploymentOverviewRouteDeps, DeploymentOverviewPrincipal>({
  method: 'get',
  path: '/api/admin/v1/workspaces/:workspaceId/system/deployment-overview',
  parse: () => ok({ value: {} }),
  handle: async ({ deps, authorize }) => {
    await requireAuthorize({ authorize })({ permission: 'system.read', entityType: 'deployment-status' });
    return ok({ value: await readDeploymentOverview({ deps }) });
  },
});

/** The handler's own authorizer; a spec mounted without one is a wiring bug and fails closed. */
function requireAuthorize({ authorize }: { authorize: JsonRouteAuthorize | undefined }, _optional: Record<string, never> = {}): JsonRouteAuthorize {
  if (!authorize) throw new Error('deployment-overview route has no authorizer');
  return authorize;
}
