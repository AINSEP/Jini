import type { DeploymentOverviewSnapshot } from "@jini-ai/core/contracts/site/cms-system-deploy";

/** The owner lookup this route makes (structurally the user-management repo's `findByPrincipalId`). */
export type DeploymentOwnerLookupFn = (required: { workspaceId: string; principalId: string }) => Promise<{ passwordHash: string } | null>;
/** The host's live process-state read, given the one field this spec computed. */
export type DeploymentOverviewSnapshotFn = (required: { defaultOwnerPasswordUnsafe: boolean }) => DeploymentOverviewSnapshot;

/** The deps the deployment snapshot reads. */
export interface DeploymentOverviewSnapshotDeps {
  workspaceId: string;
  identityReady: Promise<unknown>;
  ownerPrincipalId: Promise<string>;
  userRepo: { findByPrincipalId: DeploymentOwnerLookupFn };
  passwordHasher: { verify: (required: { hash: string; password: string }) => Promise<boolean> };
  /** The host's publicly-documented seeded-owner password (host product constant). */
  defaultOwnerPassword: string;
  buildSnapshot: DeploymentOverviewSnapshotFn;
}

/**
 * Whether the seeded owner's stored password still verifies against the default.
 *
 * Read from the database because the env var only says what a FIRST boot would seed: seeding never
 * rotates an existing owner, so the env var and the stored credential drift apart the moment either
 * changes (a host that spawns with a random password still reports a site created earlier on the
 * default; an owner who changed their password in the admin UI with the env var unset is no longer
 * reported as "still the default" forever).
 *
 * @returns `false` when there is no owner user row to check (nothing can sign in with the default).
 * @complexity O(1) — one user lookup and one password verify (tens of ms, by design of the hash).
 */
async function isOwnerOnDefaultPassword({ deps }: { deps: DeploymentOverviewSnapshotDeps }, _optional: Record<string, never> = {}): Promise<boolean> {
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const owner = await deps.userRepo.findByPrincipalId({ workspaceId: deps.workspaceId, principalId });
  if (!owner) return false;
  return deps.passwordHasher.verify({ hash: owner.passwordHash, password: deps.defaultOwnerPassword });
}

/** Reads deployment status; only a boolean leaves the owner password check. */
export async function readDeploymentOverview({ deps }: { deps: DeploymentOverviewSnapshotDeps }, _optional = {}): Promise<DeploymentOverviewSnapshot> {
  return deps.buildSnapshot({ defaultOwnerPasswordUnsafe: await isOwnerOnDefaultPassword({ deps }) });
}
