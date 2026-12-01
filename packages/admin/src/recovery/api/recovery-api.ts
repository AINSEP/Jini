import type { GatedConfirmResult, GatedPlanResult } from "@jini-ai/core/contracts/site/gated-results";
import type { AdminDisclosureResult, AdminRecoveryDeepLinkResult, AdminRecoveryStatus, AdminRestorePoint, DatabaseContextEnvelope, RestoreExecuteResult } from "../../core/index.js";

/** What the host injects into {@link createRecoveryApi}. */
export interface RecoveryApiDeps {
  /** The host's `request`: it owns the base URL, authentication, retries and error decoding, so this client only names paths, methods and bodies. */
  request: <T>(required: { path: string }, optional?: { init?: RequestInit }) => Promise<T>;
}

/** The admin API calls of the recovery feature, bound to the host's injected collaborators.
 *  @example const recoveryApi = createRecoveryApi({ request }); */
export function createRecoveryApi({ request }: RecoveryApiDeps, _optional: Record<string, never> = {}) {
  function post<T>({ path, body }: { path: string; body: object }): Promise<T> {
    return request<T>({ path }, { init: { method: "POST", body: JSON.stringify(body) } });
  }
  return {
    // Recovery (ADR-045) — restore-points list (shared with Database), disclosure, deep-link, status,
    // and the restore ceremony itself (SPEC-019 C-301/C-302/C-303).
    listRecoveryRestorePoints: () => request<{ items: AdminRestorePoint[] }>({ path: "/recovery/restore-points" }),
    computeRecoveryDisclosure: ({ restorePointId }: { restorePointId: string }, _optional: Record<string, never> = {}) =>
      post<AdminDisclosureResult>({ path: "/recovery/disclosure", body: { restorePointId } }),
    resolveRecoveryDeepLink: (envelope: DatabaseContextEnvelope) =>
      post<AdminRecoveryDeepLinkResult>({ path: "/recovery/deep-link", body: { envelope } }),
    getRecoveryStatus: () => request<AdminRecoveryStatus>({ path: "/recovery/status" }),
    planRestore: ({ restorePointId }: { restorePointId: string }, _optional: Record<string, never> = {}) =>
      post<GatedPlanResult>({ path: "/recovery/restore/plan", body: { restorePointId } }),
    confirmRestore: (
      {
        planId,
        planHash,
        disclosureAcknowledged,
      }: { planId: string; planHash: string; disclosureAcknowledged: boolean },
      _options: Record<string, never> = {}
    ) =>
      post<GatedConfirmResult>({ path: "/recovery/restore/confirm", body: { planId, planHash, disclosureAcknowledged } }),
    executeRestore: (
      { confirmationToken, restorePointId }: { confirmationToken: string; restorePointId: string },
      _options: Record<string, never> = {}
    ) =>
      post<RestoreExecuteResult>({ path: "/recovery/restore/execute", body: { confirmationToken, restorePointId } }),
  };
}
