import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
import type { Clock } from "@jini-ai/core/primitives";
import { CleanupNotEligibleError } from "./errors.js";
import type { AuthorizeFn } from "./write-service.js";
import type { Result } from "@jini-ai/core/primitives";

/**
 * @file the destructive cleanup ceremony, instantiating the
 * gated-mutation gateway (`domain="collections"`, `action="cleanup"`) around a tombstoned content
 * type's final, irreversible removal (the disable -> tombstone -> cleanup
 * lifecycle).
 *
 * Purpose:
 * `planCleanup` is the eligibility gate : a content type must be `status='tombstone'`, its
 * retention window (30 days since `tombstonedAt`, inclusive) must have elapsed, and an
 * `exportReference` must be present — checked in that fixed order, stopping at the first failure
 * (behavior.spec.md §2.3), before the actual gated-mutation `plan` is ever reached. `executeCleanup`
 * forwards straight to the gated-mutation gateway's own `execute` (token redemption, actor-class
 * check, plan-staleness re-check all live there — this module does not re-implement them) and
 * only performs the actual multi-table removal after the gateway confirms the token; a rejected
 * gateway call never triggers any local removal.
 *
 * How it relates to the project:
 * `deps.gateway` in `planCleanup`/`executeCleanup` is intentionally two different narrow port
 * shapes (`plan`-only, `execute`-only) rather than one shared gateway interface — each function
 * only ever calls the one method it needs, matching how a real gated-mutation gateway's `core/gated-mutations`
 * composition would be split per call site.
 *
 * Architectural role:
 * `features/content-types` domain logic, composing `write-service.ts`'s `AuthorizeFn` shape.
 * See docs/decisions/DR-002-content-lifecycle-and-cleanup.md.
 */

export interface CleanupEligibilityCheckRepoPort {
  findByKey(params: { workspaceId: string; key: string }): Promise<{ status: "active" | "deprecated" | "tombstone"; tombstonedAt: string | null } | null>;
}

export interface PlanCleanupGatewayPort {
  plan(input: {
    principalId: string;
    workspaceId: string;
    contentTypeKey: string;
    domain: "collections";
    action: "cleanup";
  }): Promise<Result<{ planId: string; planHash: string }, unknown>>;
}

const RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface PlanCleanupRequired {
  deps: { repo: CleanupEligibilityCheckRepoPort; gateway: PlanCleanupGatewayPort; clock: Clock; authorize: AuthorizeFn };
  input: { workspaceId: string; actorId: string; contentTypeKey: string; exportReference: string };
}

/**
 * — the fixed-order eligibility gate: `status==='tombstone'` -> retention window elapsed
 * (>=30 days since `tombstonedAt`, inclusive lower bound) -> `exportReference` present. Only once
 * all three pass does this call reach the real `gateway.plan`.
 *
 * @complexity O(1) — one repo read, one date diff, one delegated gateway call at most.
 * @overallScore 100
 * See docs/decisions/DR-002-content-lifecycle-and-cleanup.md.
 */
export async function planCleanup(
  required: PlanCleanupRequired
): Promise<Result<{ planId: string; planHash: string }, CleanupNotEligibleError>> {
  const { deps, input } = required;

  const authResult = await deps.authorize({ principalId: input.actorId, permission: "admin.collections.read", workspaceId: input.workspaceId });
  if (!authResult.allowed) {
    return { ok: false, error: new CleanupNotEligibleError({ reason: "forbidden" }, { message: `principal '${input.actorId}' is not authorized to plan a cleanup (${authResult.reason})` }) };
  }

  const contentType = await deps.repo.findByKey({ workspaceId: input.workspaceId, key: input.contentTypeKey });
  if (!contentType || contentType.status !== "tombstone") {
    return { ok: false, error: new CleanupNotEligibleError({ reason: "not_tombstoned" }) };
  }

  const now = kernelNowIso({ clock: deps.clock });
  const elapsedMs = new Date(now).getTime() - new Date(contentType.tombstonedAt ?? now).getTime();
  if (elapsedMs < RETENTION_WINDOW_MS) {
    return { ok: false, error: new CleanupNotEligibleError({ reason: "retention_window_not_elapsed" }) };
  }

  if (!input.exportReference) {
    return { ok: false, error: new CleanupNotEligibleError({ reason: "export_reference_missing" }) };
  }

  const planResult = await deps.gateway.plan({
    principalId: input.actorId,
    workspaceId: input.workspaceId,
    contentTypeKey: input.contentTypeKey,
    domain: "collections",
    action: "cleanup",
  });
  if (!planResult.ok) {
    return { ok: false, error: new CleanupNotEligibleError({ reason: "gateway_rejected" }, { message: `The cleanup gateway refused the plan for content type ${input.contentTypeKey} (${describeErrorForLog({ err: planResult.error })}).` }) };
  }
  return { ok: true, value: planResult.value };
}

export interface ExecuteCleanupGatewayPort {
  execute(input: {
    principalId: string;
    principalKind: string;
    confirmationToken: string;
    contentTypeKey: string;
  }): Promise<Result<unknown, unknown>>;
}

export interface CleanupRemovalRepoPort {
  removeContentTypeAndAllScopedRows(params: { contentTypeKey: string }): Promise<{ removedEntryCount: number }>;
  transaction<T>(required: { fn: () => Promise<T> }): Promise<T>;
}

export interface ExecuteCleanupRequired {
  deps: { repo: CleanupRemovalRepoPort; gateway: ExecuteCleanupGatewayPort };
  input: { principalId: string; principalKind: string; confirmationToken: string; contentTypeKey: string };
}

/**
 * — forwards straight to the gated-mutation gateway's own `execute`; only once
 * that confirms (token redeemed, actor-class checked, plan still fresh) does this function perform
 * the actual atomic multi-table removal. A gateway rejection (expired/already-redeemed token,
 * stale plan) is forwarded verbatim and no local removal is ever attempted.
 *
 * @complexity O(1) plus one delegated gateway call and, on success, one same-tx multi-table
 * removal.
 * @overallScore 100
 * See docs/decisions/DR-002-content-lifecycle-and-cleanup.md.
 */
export async function executeCleanup(
  required: ExecuteCleanupRequired
): Promise<Result<{ removedEntryCount: number }, unknown>> {
  const { deps, input } = required;

  const gatewayResult = await deps.gateway.execute({
    principalId: input.principalId,
    principalKind: input.principalKind,
    confirmationToken: input.confirmationToken,
    contentTypeKey: input.contentTypeKey,
  });
  if (!gatewayResult.ok) {
    return gatewayResult;
  }

  const removal = await deps.repo.transaction({
    fn: async () => deps.repo.removeContentTypeAndAllScopedRows({ contentTypeKey: input.contentTypeKey }),
  });

  return { ok: true, value: removal };
}
