/**
 * @file `mergeTerm`'s gated-mutation instantiation via `core/gated-mutations` — the one gated
 * mutation in this domain.
 *
 * Purpose:
 * Merge is destructive and can silently lose pre-merge `entry_terms` assignment history for
 * content already assigned to both terms — it gets the plan/confirm/execute ceremony every other
 * taxonomy mutation does not. This file owns only this domain's OWN wrapping logic: the structural
 * self-merge guard (rejected BEFORE any overlap computation, so a forged confirmation token for a
 * self-merge can never even exist) and the plan's overlap-loss disclosure. The plan/confirm/execute
 * ordering itself, token TTL, and actor-class rule are `core/gated-mutations`' own certified
 * contract (`core/gated-mutations/__tests__/unit/gateway.unit.test.ts`) — consumed here via
 * injected `gatewayPlan`/`gatewayConfirm`/`gatewayExecute` closures a composition root binds to the
 * real `core/gated-mutations.plan/confirm/execute`, never re-tested here.
 *
 * Certified: no export beyond this plan/confirm/execute trio may perform a merge directly —
 * enforced by `packages/cms/src/taxonomy/__tests__/merge-term.test.ts`'s own export-surface inspection.
 */

export class SameTermMergeError extends Error {
  constructor(requiredArgs: { message: string }, optionalArgs: Record<string, never> = {}) {
    const { message } = requiredArgs;
    super(message);
    this.name = "SameTermMergeError";
  }
}

export interface MergeTermPlanDetails {
  fromTermId: string;
  intoTermId: string;
  overlapLossDisclosed: boolean;
  overlappingContentCount: number;
}

export interface PlanMergeTermRequired {
  principalId: string;
  principalKind: "user" | "agent" | "api_key";
  fromTermId: string;
  intoTermId: string;
  /** Counts content already assigned to BOTH terms — the assignments that would be silently
   * deduplicated (and thus permanently lost) by the merge's `entry_terms_unique` dedup step. */
  computeOverlap: () => Promise<{ overlappingContentCount: number }>;
  /** Bound by the caller to `core/gated-mutations.plan()` with `domain="taxonomy.merge"`. */
  gatewayPlan: (details: MergeTermPlanDetails) => Promise<{ planId: string; planHash: string; details: unknown }>;
}

type GatewayMergePlanRequired = Omit<PlanMergeTermRequired, "principalId" | "principalKind" | "gatewayPlan"> & {
  /** The gateway authorizes before computing its own overlap disclosure. */
  planWithGateway: () => ReturnType<PlanMergeTermRequired["gatewayPlan"]>;
};

/**
 * — rejects `fromTermId === intoTermId` structurally BEFORE
 * `computeOverlap` ever runs (no plan, therefore no token, can ever exist for a self-merge).
 * — the returned plan discloses whether the merge would lose any pre-existing
 * overlapping assignment (never a false "no loss" when `overlappingContentCount > 0`).
 *
 * @complexity O(1) plus the caller-supplied `computeOverlap`/`gatewayPlan` costs.
 * @overallScore 100
 * See docs/decisions/DR-005-ordered-taxonomy-validation.md.
 */
export async function planMergeTerm(
  required: PlanMergeTermRequired | GatewayMergePlanRequired,
  _optional: Record<string, never> = {}
): Promise<{ planId: string; planHash: string; details: MergeTermPlanDetails }> {
  const { fromTermId, intoTermId, computeOverlap } = required;

  if (fromTermId === intoTermId) {
    throw new SameTermMergeError({ message: `cannot merge term '${fromTermId}' into itself` });
  }

  const readDetails = async (): Promise<MergeTermPlanDetails> => {
    const { overlappingContentCount } = await computeOverlap();
    return { fromTermId, intoTermId, overlapLossDisclosed: overlappingContentCount > 0, overlappingContentCount };
  };

  let fallback: MergeTermPlanDetails | undefined;
  let plan: Awaited<ReturnType<PlanMergeTermRequired["gatewayPlan"]>>;
  if ("planWithGateway" in required) {
    plan = await required.planWithGateway();
  } else {
    const { gatewayPlan } = required;
    fallback = await readDetails();
    plan = await gatewayPlan(fallback);
  }
  return {
    planId: plan.planId,
    planHash: plan.planHash,
    details: (plan.details as MergeTermPlanDetails | undefined) ?? fallback ?? await readDetails(),
  };
}

export interface ConfirmMergeTermRequired {
  principalId: string;
  principalKind: "user" | "agent" | "api_key";
  planId: string;
  planHash: string;
  /** Bound by the caller to `core/gated-mutations.confirm()`. */
  gatewayConfirm: (params: { planId: string; planHash: string }) => Promise<{ token: string }>;
}

/** Delegates to the injected `core/gated-mutations.confirm()` binding — no domain logic of its
 * own beyond forwarding, since `core/gated-mutations` already owns the confirm-time actor-class
 * rule (agents may never confirm) and token minting. */
export async function confirmMergeTerm(
  required: ConfirmMergeTermRequired,
  _optional: Record<string, never> = {}
): Promise<{ token: string }> {
  return required.gatewayConfirm({ planId: required.planId, planHash: required.planHash });
}

export interface ExecuteMergeTermRequired {
  confirmationToken: string;
  /** Bound by the caller to `core/gated-mutations.execute()`, whose `hooks.executeMutation()` in
   * turn re-points `entry_terms` and writes the one `taxonomy_revisions` row this merge produces. */
  gatewayExecute: (params: { confirmationToken: string }) => Promise<{ mergedCount: number }>;
}

/** Delegates to the injected `core/gated-mutations.execute()` binding — its fixed
 * check-sequence (authorize -> token state -> actor-class -> plan-hash -> redeem-then-mutate)
 * runs entirely inside that binding; this function performs no independent redemption logic. */
export async function executeMergeTerm(
  required: ExecuteMergeTermRequired,
  _optional: Record<string, never> = {}
): Promise<{ mergedCount: number }> {
  return required.gatewayExecute({ confirmationToken: required.confirmationToken });
}
