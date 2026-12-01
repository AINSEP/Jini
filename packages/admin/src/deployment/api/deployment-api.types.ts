/** One required-for-production env var's presence — never its value. Mirrors
 *  `DeploymentEnvVarStatus` in the host's route. */
export interface AdminDeploymentEnvVarStatus {
  name: string;
  set: boolean;
  /** The site-key variable only: where the site key came from. There `set` means "a usable
   *  site key resolves" — a valid generated key file counts, malformed material does not. */
  source?: "env" | "file" | "none";
  /** The site-key variable only, present iff key material was found but is malformed. */
  invalid?: true;
}

/** Mirrors `DeploymentOverviewSnapshot` in the host's route
 *  — see that type's own doc comments for what each field does and does not prove. */
export interface AdminDeploymentOverview {
  mode: "production" | "local";
  productionReadinessGate: { applicable: boolean; passed: boolean };
  defaultOwnerPasswordUnsafe: boolean;
  daemonKnownFailed: boolean;
  dbPath: string;
  uploadsDir: string;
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
