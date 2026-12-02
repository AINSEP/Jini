import { findReservedPath } from "../../source-control/registry.js";
import { SiteBackupPushJobs } from "../push-jobs.js";
import { createSiteBackupService, type PushResult, type SiteBackupRepositoryPlanContent, type SiteBackupRequestDeps } from "./backup-service.js";
import { commitBackupPlan, initialPushProgress, uploadBackupPlan } from "./push-content.js";
import { formatByteSize, SITE_BACKUP_DATABASE_PATH, SITE_BACKUP_SCOPES, skipOversizedFiles, type SiteBackupSources } from "./sources.js";

type StandardBindings = "createSiteBackupPushJobs" | "initialPushProgress" | "uploadBackupPlan" | "commitBackupPlan"
  | "formatByteSize" | "skipOversizedFiles" | "siteBackupDatabasePath" | "siteBackupScopes";

/** Hosts own credentials, HTTP, key status, filesystem layout, database policy, clocks and copy. */
export type SiteBackupServiceBindings<
  TSource extends SiteBackupSources,
  TContent extends SiteBackupRepositoryPlanContent,
  TRequest extends SiteBackupRequestDeps<TSource, TContent> = SiteBackupRequestDeps<TSource, TContent>,
> = Omit<Parameters<typeof createSiteBackupService<TSource, TContent, TRequest>>[0], StandardBindings | "deps"> & {
  deps: Omit<Parameters<typeof createSiteBackupService<TSource, TContent, TRequest>>[0]["deps"], "findReservedPath">;
};

/**
 * Bind the standard backup mechanics once, with a job registry per service instance. A large push
 * outlasts one tool call: polling must reuse that registry rather than start a second upload.
 * Host-specific effects remain required ports; no credentials or filesystem layout are inferred.
 */
export function createSiteBackupServiceBindings<
  TSource extends SiteBackupSources,
  TContent extends SiteBackupRepositoryPlanContent,
  TRequest extends SiteBackupRequestDeps<TSource, TContent> = SiteBackupRequestDeps<TSource, TContent>,
>(required: SiteBackupServiceBindings<TSource, TContent, TRequest>, _optional: Record<string, never> = {}) {
  return createSiteBackupService<TSource, TContent, TRequest>({
    ...required,
    deps: { ...required.deps, findReservedPath },
    createSiteBackupPushJobs: () => new SiteBackupPushJobs<PushResult>({}),
    initialPushProgress, uploadBackupPlan, commitBackupPlan, formatByteSize, skipOversizedFiles,
    siteBackupDatabasePath: SITE_BACKUP_DATABASE_PATH,
    siteBackupScopes: SITE_BACKUP_SCOPES,
  }, {});
}
