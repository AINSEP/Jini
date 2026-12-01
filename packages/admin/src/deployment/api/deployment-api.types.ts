import type { DeploymentEnvVarStatus, DeploymentOverviewSnapshot } from "@jini-ai/core/contracts/site/cms-system-deploy";

export interface AdminDeploymentEnvVarStatus extends Omit<DeploymentEnvVarStatus, "source"> {
  source?: "env" | "file" | "none";
}

export interface AdminDeploymentOverview extends Omit<DeploymentOverviewSnapshot, "envVars"> {
  envVars: AdminDeploymentEnvVarStatus[];
}

/** Mirrors `DockerfileSourceSnapshot` in the host's route. */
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
