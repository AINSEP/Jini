/**
 * @file Shared data shapes for the deployment overview and Dockerfile endpoints.
 */

/** One required-for-production env var's presence, never its value. */
export interface DeploymentEnvVarStatus {
  name: string;
  set: boolean;
  /** site key row only: where the keyring's material came from. */
  source?: string;
  /** site key row only, present iff material was found but the keyring would reject it. */
  invalid?: true;
}

/** The Overview tab's wire body; the host builds every field but `defaultOwnerPasswordUnsafe`'s input. */
export interface DeploymentOverviewSnapshot {
  /** The host's own two-value runtime mode, echoed in its exact vocabulary rather than translated. */
  mode: 'production' | 'local';
  /** In production a failing readiness gate exits before listening, so reaching this route proves it passed;
   *  `applicable: false` in local mode is the honest "this check does not run here" state, not a hidden pass. */
  productionReadinessGate: { applicable: boolean; passed: boolean };
  /** Whether the owner's STORED hash still verifies against the default password.
   *  Computed unconditionally (not gated on production mode) since it is a real, useful warning in local mode too. */
  defaultOwnerPasswordUnsafe: boolean;
  /** A negative signal only: "not known-failed" can also mean "never spawned", never "confirmed alive". */
  daemonKnownFailed: boolean;
  dbPath: string;
  uploadsDir: string;
  /** Presence only, per required env var — never a value. */
  envVars: DeploymentEnvVarStatus[];
}

/** A Dockerfile read or successful write. The HTTP body holds the file state. */
export interface DockerfileSourceSnapshot {
  exists: boolean;
  /** Null when the Dockerfile is missing. An empty file has empty string contents. */
  contents: string | null;
  /** The content-derived validator travels in the ETag header. Pass it back in If-Match on
   * the next write. A stale validator returns 412 with the current file state. */
  etag: string;
}
