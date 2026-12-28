import type { ExportRunSnapshot, ExportWarning } from "./export-run.js";

/** One place this site was published or deployed to before, as `GET .../system/publish/destinations`
 *  lists it (`static-publish/publish-history.ts`'s `PublishDestination`), newest first. Labels and
 *  target ids are the server's; no secret is ever in a row (`credentialId` names a saved connection). */
export type StaticDeploymentDestination = {
      id: string;
      kind: "static";
      lastPublishedAt: string;
      label: string;
      url: string;
      target: string;
      projectName: string;
      credentialId?: string;
      configFields: Readonly<Record<string, string>>;
};

export type DeployRunDestination = {
      id: string;
      kind: "deploy";
      /** `started` = the host accepted the deploy but nothing confirmed it landed. */
      status: "started" | "confirmed";
      statusMessage?: string;
      target: string;
      label: string;
      url: string;
      lastPublishedAt: string;
      /** The saved peer at this deploy's address, when there is one: content publishes there. */
      linkedPeerId?: string;
};

export type DeploymentDestination<Peer extends { kind: string }> = StaticDeploymentDestination | DeployRunDestination | Peer;

/**
 * @file What `useStaticExport` needs from the outside world, as an interface rather than a direct
 * `lib/api` import — same shape as `deployment-overview-port.hooks.ts`/`dockerfile-source-port.hooks.ts`
 * in this directory.
 */
export interface StaticExportPort {
  /** Starts a new export run and resolves with the just-started `"running"` snapshot (or, if this
   *  is the actual write and the server refuses it outright — e.g. malformed options — a rejection).
   *  A `409` while a run is already in flight also surfaces as a rejection; see `use-static-export
   *  .hooks.ts`'s own handling of that case. */
  triggerSiteExport(required: {}, optional?: { options?: { clean?: boolean } }): Promise<ExportRunSnapshot>;
  /** The current/most recent run's status — polled while `status === "running"`. */
  getSiteExportStatus(): Promise<ExportRunSnapshot>;
}

/**
 * @file What `useStaticPublish` needs from the outside world, as an interface rather than a direct
 * `lib/api` import — same shape as `static-export-port.hooks.ts` in this directory.
 */
export interface StaticPublishPort<Target, Config extends object, Preview, Run> {
  /** The deploy targets the server's deploy registry lists, with their form field specs — the
   *  publish card's host tabs, fields and help all come from this. */
  listPublishTargets(): Promise<Target[]>;
  /** Pure read: validates `config`, reports the base path a real publish would use, and whether a
   *  credential is configured — never starts a run. */
  getPublishPreview(config: Config, optional?: {}): Promise<Preview>;
  /** Starts a new publish and resolves with the just-started `"running"` snapshot. A `409` while a
   *  run is already in flight surfaces as a rejection, same as `StaticExportPort.triggerSiteExport`.
   *
   *  `credentialId` is the saved connection the operator chose — see `api.ts`'s `triggerPublish` for
   *  why the server needs it named rather than resolving the current default itself. */
  triggerPublish(input: { config: Config; projectName: string; credentialId?: string }, optional?: {}): Promise<Run>;
  /** The current/most recent publish run's status — polled while `status === "running"`. */
  getPublishStatus(): Promise<Run>;
}

/** A deploy target's id — whatever the server's deploy registry (the `deploy` agent plugin's
 *  descriptors) lists. Never a closed union: the admin learns the set from
 *  {@link AdminPublishTargetDescriptor}, so a host the plugin adds needs no admin change. A saved
 *  credential is keyed by this same id. */
export type AdminStaticPublishTargetId = string;

/** A plugin descriptor's translations of its own text: locale, then the English string, then its
 *  translation. Mirrors the server's `DescriptorI18n`; the host's descriptor-i18n helper applies it. */
export type AdminDescriptorI18n = Record<string, Record<string, string>>;

/** One named string field a person fills in — mirrors the server's `DeployTargetFieldSpec`. */
export interface AdminPublishTargetField {
  name: string;
  label: string;
  required?: boolean;
  /** The agent's hint; the form shows {@link userHelp} when present. */
  help?: string;
  /** The person-facing help under the input. */
  userHelp?: string;
  /** Never echoed back once saved (credential fields only). */
  secret?: true;
}

/** A host's saved-credential form as `GET .../system/publish-targets` returns it (field specs and
 *  help only, never a value). `tokenField` names the field that is the token. */
export interface AdminPublishTargetCredentialSpec {
  /** The agent's guidance; the form shows {@link userHelp} when present. */
  help?: string;
  /** The same guidance written for the person. */
  userHelp?: string;
  /** The company whose console issues and revokes the token, when it differs from the host's own
   *  label (a host named for a place, not a vendor). */
  vendorLabel?: string;
  tokenField: string;
  /** Where the person creates a token for this host. */
  tokenPageUrl?: string;
  fields: AdminPublishTargetField[];
}

/** One publish target from the deploy registry: its display label, the per-publish config fields
 *  (a repository, a team), its credential form, and the per-host label/help for the publish's
 *  `projectName` (absent: the host takes no project name, so the admin hides that field). */
export interface AdminPublishTargetDescriptor {
  id: AdminStaticPublishTargetId;
  label: string;
  configFields: AdminPublishTargetField[];
  credential?: AdminPublishTargetCredentialSpec;
  projectName?: { label: string; help?: string };
  i18n?: AdminDescriptorI18n;
}

/** A publish's target plus its descriptor-declared config values (blank optional values already
 *  dropped). The server derives `basePath` itself; there is no field here to set one. */
export interface AdminStaticPublishConfig {
  target: AdminStaticPublishTargetId;
  fields: Readonly<Record<string, string>>;
}

/** Mirrors `StaticPublishOutcome` (same file) — the terminal result of one publish attempt, present
 *  on an {@link AdminPublishRunSnapshot} once `status` is `"completed"` or `"errored"`. */
type AdminAcceptedPublishFields = {
  targetId: AdminStaticPublishTargetId;
  url: string;
  status: string;
  deploymentId?: string;
  basePath?: string;
  consentWarning?: string;
  formsWarning?: { message: string };
  warnings?: readonly ExportWarning[];
};

export type AdminStaticPublishOutcome = { readonly notes?: readonly string[] } & (
  | (AdminAcceptedPublishFields & { ok: true })
  | (AdminAcceptedPublishFields & { ok: "partial"; message: string })
  | { ok: false; code: "INVALID_CONFIG" | "NO_CREDENTIALS_CONFIGURED" | "EXPORT_FAILED" | "PROVIDER_ERROR"; message: string });

/** Mirrors `PublishRunStatus` in the host's route. */
export type AdminPublishRunStatus = "idle" | "running" | "completed" | "errored";

/** Mirrors `PublishRunSnapshot` (same file) — the trigger+poll run slot for a publish to a
 *  static host, independent of {@link AdminExportRunSnapshot}'s own run slot (a plain export and a
 *  publish are different server-side operations with their own process-local state). */
export interface AdminPublishRunSnapshot {
  status: AdminPublishRunStatus;
  startedAtIso: string | null;
  finishedAtIso: string | null;
  target: AdminStaticPublishTargetId | null;
  /** Present only once `status` is `"completed"` or `"errored"`. */
  result?: AdminStaticPublishOutcome;
  /** Present only on the rare path where the route itself failed unexpectedly — never echoes the
   *  raw error object. */
  error?: string;
}

/** Mirrors the JSON shape `GET .../system/publish/preview` returns — see that route's own doc
 *  comment in the server publish route. A pure read: never starts a run, never echoes a credential's value,
 *  only whether one is configured. */
export interface AdminStaticPublishPreview {
  target: AdminStaticPublishTargetId;
  valid: boolean;
  validationError: string | null;
  /** `/${repo}` for a host that serves under a repository subpath, `null` for a root-served host or an invalid config — always SERVER-derived,
   *  never something the caller supplied. */
  basePath: string | null;
  credentialsConfigured: boolean;
  credentialGuidance: string | null;
  willInjectNojekyll: boolean;
}

/** The shared file state, including its ETag/If-Match validator. */
export type { DockerfileSourceSnapshot } from "./cms-system-deploy.js";
