import type { DeploymentEnvVarStatus, DeploymentOverviewSnapshot } from "@jini-ai/core/contracts/site/cms-system-deploy";

export interface AdminDeploymentEnvVarStatus extends Omit<DeploymentEnvVarStatus, "source"> {
  source?: "env" | "file" | "none";
}

export interface AdminDeploymentOverview extends Omit<DeploymentOverviewSnapshot, "envVars"> {
  envVars: AdminDeploymentEnvVarStatus[];
}

/** Mirrors `DockerfileSourceSnapshot` in the host's route. */
/**
 * A content-derived optimistic-concurrency token, read from the response's own `ETag` header —
 * NOT a field the server's JSON body carries (see the server dockerfile route's header for
 * why the etag travels only via the header). `getDockerfileSource`/`setDockerfileSource` below
 * both merge it in from the raw `Response` before resolving.
 *
 * Pass this back as `ifMatch` to `setDockerfileSource` (sent as the `If-Match` request header) to
 * prove a write is based on the CURRENT contents. A stale or missing value is refused — `412`
 * (with the real current contents in the error body to reconcile against) or `400` respectively —
 * rather than silently overwriting a concurrent edit (Terra audit finding C5, 2026-08-15: a human
 * in this admin tab and the AI assistant's `deployment_set_dockerfile` tool can both write the
 * same file).
 */
export type { DockerfileSourceSnapshot as AdminDockerfileSource } from "@jini-ai/core/contracts/site/deployment-admin";

export type {
  AdminStaticPublishTargetId,
  AdminDescriptorI18n,
  AdminPublishTargetField,
  AdminPublishTargetCredentialSpec,
  AdminPublishTargetDescriptor,
  AdminStaticPublishConfig,
  AdminStaticPublishOutcome,
  AdminPublishRunStatus,
  AdminPublishRunSnapshot,
  AdminStaticPublishPreview,
} from "@jini-ai/core/contracts/site/deployment-admin";
