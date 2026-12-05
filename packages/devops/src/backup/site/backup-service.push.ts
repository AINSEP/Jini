import type { PushFailure } from "../upload.node.js";
import { endOnce, startOperation } from "@jini-ai/core/errors/reporter";
import { runInTracker } from "@jini-ai/core/errors/idioms";
import type { SiteBackupSources } from "./sources.js";
import type { SourceControlProvider } from "../../source-control/site/provider-module.js";




import type { SiteBackupPushProgress } from "../push-jobs.js";



import type { SiteBackupRequestDeps, SiteBackupRepositoryPlanContent, SiteBackupToolDeps, SiteBackupPlan, SiteBackupPushInput, PushResult } from "./backup-service.js";
import { SITE_BACKUP_PUSH_TOOL_ID, providerRefusal, inspect } from "./backup-service.shared.js";
import { backupTarget, resolveBackupCredential } from "./backup-service.credentials.js";

function pushRefusal(refusal: PushFailure, cancelledCode: string): PushResult {
  return refusal.code === cancelledCode ? { pushed: false, cancelled: false, reason: "abandoned" } : { pushed: false, cancelled: false, code: refusal.code, message: refusal.message };
}

function unacknowledgedCredentialWarnings({ plan, acknowledgeCredentialWarnings }: { plan: SiteBackupPlan } & Pick<SiteBackupPushInput, "acknowledgeCredentialWarnings">): PushFailure | undefined {
  if (!plan.credentialWarnings?.length || acknowledgeCredentialWarnings === true) return undefined;
  // The scanner stores redacted locations and fixed kind labels, never matched secret values.
  const files = plan.credentialWarnings.map(({ path, kind }) => `${path} (${kind})`).join("; ");
  return {
    ok: false, code: "UNSAFE_FILE",
    message: `The backup contains files with possible credentials: ${files}. Nothing was written. ` +
      "Call site_backup_plan again, review every warning, then call site_backup_push with the new planId and acknowledgeCredentialWarnings: true to back up the original bytes to this private repository.",
  };
}

function backupUploadOptions(credential: { provider: SourceControlProvider }): { inlineTextMaxBytes?: number } {
  return credential.provider.backupInlineTextMaxBytes === undefined ? {} : { inlineTextMaxBytes: credential.provider.backupInlineTextMaxBytes };
}

/**
 * The authorized push: re-resolve the credential, re-check the repository (still
 * private, branch not moved), upload, commit on the PLAN's parent. Stopping (`signal`) takes effect
 * between files and before the commit, never half-way through one.
 *
 * @complexity O(total bytes); see Jini's `backup/site/push-content` for the uploads, plus a few fixed tree writes,
 *   one commit and one ref update.
 */
async function pushPlannedBackup<TSource extends SiteBackupSources, TContent extends SiteBackupRepositoryPlanContent, TRequest extends SiteBackupRequestDeps<TSource, TContent>>({ deps, plan, run, acknowledgeCredentialWarnings = false }: { deps: SiteBackupToolDeps<TSource, TContent, TRequest>; plan: SiteBackupPlan<TContent>; run: { signal: AbortSignal; progress: SiteBackupPushProgress } } & Pick<SiteBackupPushInput, "acknowledgeCredentialWarnings">, _optional: Record<string, never> = {}): Promise<PushResult> {
  const credential = await resolveBackupCredential({ deps, requested: plan.credentialLabel });
  if (!credential.ok) return pushRefusal(credential, deps.cancelled.code);
  const target = backupTarget({ deps: deps.deps, credential, owner: plan.owner, repo: plan.repo });

  const repo = await inspect({ deps, provider: credential.provider, toolId: SITE_BACKUP_PUSH_TOOL_ID, input: { ...target, branch: plan.repository.branch, folder: plan.folder } });
  if (!repo.ok) return pushRefusal(repo, deps.cancelled.code);
  if (repo.state.parentCommitSha !== plan.repository.parentCommitSha) {
    return pushRefusal({
      ok: false,
      code: "DIVERGED_BRANCH",
      message: `branch '${plan.repository.branch}' moved since the backup was planned (someone pushed to it). Nothing was written. Call site_backup_plan again.`,
    }, deps.cancelled.code);
  }

  const warningRefusal = unacknowledgedCredentialWarnings({ plan, acknowledgeCredentialWarnings });
  if (warningRefusal) return pushRefusal(warningRefusal, deps.cancelled.code);
  const uploaded = await deps.uploadBackupPlan({
    plan, signal: run.signal, progress: run.progress, ...deps.backupPushUploadPolicy({ plan }),
    uploadBlob: async (file, _optional = {}) => {
      const uploaded = await credential.provider.uploadBackupBlob(target, file);
      return uploaded.ok ? { ok: true, blobSha: uploaded.blob.blobSha } : providerRefusal({ deps, toolId: SITE_BACKUP_PUSH_TOOL_ID, failure: uploaded });
    },
  }, backupUploadOptions(credential));
  if (!uploaded.ok) return pushRefusal(uploaded, deps.cancelled.code);
  if (run.signal.aborted) return pushRefusal(deps.cancelled, deps.cancelled.code);

  const committed = await deps.commitBackupPlan({ provider: credential.provider, target, plan, entries: uploaded.entries });
  if (!committed.ok) return pushRefusal(providerRefusal({ deps, toolId: SITE_BACKUP_PUSH_TOOL_ID, failure: committed }), deps.cancelled.code);
  return committed.result;
}

export async function runObservedBackupPush<TSource extends SiteBackupSources, TContent extends SiteBackupRepositoryPlanContent, TRequest extends SiteBackupRequestDeps<TSource, TContent>>(required: { deps: SiteBackupToolDeps<TSource, TContent, TRequest>; plan: SiteBackupPlan<TContent>; run: { signal: AbortSignal; progress: SiteBackupPushProgress } } & Pick<SiteBackupPushInput, "acknowledgeCredentialWarnings">): Promise<PushResult> {
  // Keep the existing push label for dashboards; a plan has its own independent operation.
  const tracker = startOperation({ observability: required.deps.request.observability, name: "site.backup" });
  try {
    const result = await runInTracker({ tracker, work: () => pushPlannedBackup(required) });
    const cancelled = !result.pushed && (result.cancelled || ("reason" in result && result.reason === "abandoned"));
    endOnce({ tracker, verdict: { outcome: result.pushed ? "completed" : cancelled ? "cancelled" : "not_pushed", failed: !result.pushed && !cancelled } });
    return result;
  } catch (error) {
    endOnce({ tracker, verdict: { outcome: "failed", failed: true } });
    throw error;
  }
}

export const PLAN_TAKE_MESSAGES = {
  PLAN_NOT_FOUND: "no backup plan with that planId is waiting (a planId works once, for this principal, and a server restart drops plans). Call site_backup_plan again.",
  PLAN_EXPIRED: "that backup plan expired (plans last 10 minutes). Call site_backup_plan again.",
} as const;

/** What a call returns while its job is still uploading. */
export function inProgressResult({ formatByteSize, planId, progress, elapsedMs }: { formatByteSize: SiteBackupToolDeps["formatByteSize"]; planId: string; progress: SiteBackupPushProgress; elapsedMs: number }, _optional: Record<string, never> = {}): PushResult {
  return {
    pushed: false,
    cancelled: false,
    inProgress: true,
    planId,
    progress,
    message:
      `Still uploading after ${Math.round(elapsedMs / 1000)} s: ${progress.filesDone} of ${progress.filesTotal} files (${formatByteSize({ bytes: progress.bytesDone })} of ${formatByteSize({ bytes: progress.bytesTotal })}). ` +
      "Nothing is committed until every file is up. Call site_backup_push again with the same planId to keep waiting; it does not start a second upload.",
  };
}
