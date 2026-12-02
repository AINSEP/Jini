import { useEffect, useRef, useState } from "react";
import type { AdminTerm } from "../api/taxonomy-api.types.js";
import { useFetchMutation } from "../../../react/kit.js";
import { KEYS } from "../rules.js";
import type { MergeTermSectionPort } from "./merge-term-section-port.hooks.js";
import type { TaxonomyHostKit } from "../taxonomy-host-kit.js";

/**
 * @file Everything `MergeTermSection` (the merge-term plan/confirm/execute wizard, ADR-044,
 * SPEC-018 C-207) does, so it can stay markup only.
 *
 * Extracted verbatim — same state, same effect (reset on term change), same three handlers, same
 * error strings. The original component also took a `taxonomy` prop, used only to compute
 * `otherTerms` (now `rules.ts`'s `otherMergeTargets`, called directly by the view); this hook has
 * no use for it and does not accept it.
 *
 * `port` is injected — see `merge-term-section-port.hooks.ts` — rather than importing `lib/api`
 * directly, so a test can describe plan/confirm/execute outcomes against
 * `createFakeMergeTermSectionPort` instead of stubbing global `fetch`. `useWiredMergeTermSection`
 * below is the zero-argument pair `Taxonomy.tsx` actually mounts.
 *
 * `@jini-ai/ui/fetch-query` migration (2026-08-12): plan/confirm/execute are three independent
 * `useFetchMutation`s rather than one shared `busy`/`error` pair — only `executeMergeTerm` actually
 * changes taxonomy state (the plan/confirm steps just issue a token), so only it
 * `invalidates: [KEYS.list]`. `busy`/`error` below fold the three back into the single values the
 * wizard's three MUTUALLY EXCLUSIVE steps need (`step` only ever has one of them in flight or
 * errored at a time), same "one banner, precedence-derived" shape as
 * `use-taxonomy.hooks.ts`'s own `error`.
 */

export type MergeStep = "idle" | "planned" | "confirmed";

export interface MergeTermSectionOptions {
  term: AdminTerm;
  onMerged: () => void;
}

export interface MergeTermSectionController {
  intoTermId: string;
  setIntoTermId: (intoTermId: string) => void;
  step: MergeStep;
  busy: boolean;
  error: string | null;
  plan: { planId: string; planHash: string; overlappingContentCount: number } | null;
  confirmationToken: string | null;
  startPlan: () => Promise<void>;
  doConfirm: () => Promise<void>;
  doExecute: () => Promise<void>;
}

/** What the host passes useMergeTermSection: the caller's options, the bound port, the resolved admin
 *  locale and the host's {@link TaxonomyHostKit}. */
export interface UseMergeTermSectionArgs {
  options: MergeTermSectionOptions;
  port: MergeTermSectionPort;
  locale: string;
  kit: TaxonomyHostKit;
}

export function useMergeTermSection(
  { options, port, locale, kit }: UseMergeTermSectionArgs,
  _optional: Record<string, never> = {}
): MergeTermSectionController {
  const state = useMergeTermState({ options, port });
  const runAction = createMergeTermActionRunner({ state, locale, kit });
  const { startPlan, doConfirm, doExecute } = createMergeTermActions({ state, runAction });
  const { intoTermId, setIntoTermId, step, busy, error, plan, confirmationToken } = state;
  return { intoTermId, setIntoTermId, step, busy, error, plan, confirmationToken, startPlan, doConfirm, doExecute };
}

/** All three phases settle only onto the term that started them; execute still invalidates on its own. */
function createMergeTermActionRunner({ state, locale, kit }: {
  state: Pick<ReturnType<typeof useMergeTermState>, "term" | "setBusy" | "setError" | "activeTermIdRef">;
  locale: string;
  kit: TaxonomyHostKit;
}) {
  const { term, setBusy, setError, activeTermIdRef } = state;
  return async function runAction<T>({ request, onSuccess, fallback }: {
    request: () => Promise<T>; onSuccess: (result: T) => void; fallback: string;
  }): Promise<void> {
    const forTermId = term.id;
    setBusy(true);
    setError(null);
    try {
      const result = await request();
      if (activeTermIdRef.current !== forTermId) return;
      onSuccess(result);
    } catch (e) {
      if (activeTermIdRef.current !== forTermId) return;
      setError(kit.describeApiError({ e, fallback: kit.translate({ locale, key: fallback }) }));
    } finally {
      if (activeTermIdRef.current === forTermId) setBusy(false);
    }
  };
}

function createMergeTermActions({ state, runAction }: {
  state: ReturnType<typeof useMergeTermState>;
  runAction: ReturnType<typeof createMergeTermActionRunner>;
}) {
  const { term, intoTermId, plan, confirmationToken, planMutation, confirmMutation, executeMutation,
    setPlan, setStep, setConfirmationToken, onMerged } = state;
  async function startPlan() {
    if (!intoTermId) return;
    await runAction({
      request: () => planMutation.mutate({ input: { fromTermId: term.id, intoTermId } }),
      onSuccess: (r) => {
        setPlan({ planId: r.planId, planHash: r.planHash, overlappingContentCount: r.details.overlappingContentCount });
        setStep("planned");
      },
      fallback: "Failed to plan the merge",
    });
  }
  async function doConfirm() {
    if (!plan) return;
    await runAction({
      request: () => confirmMutation.mutate({ input: { fromTermId: term.id, planId: plan.planId, planHash: plan.planHash } }),
      onSuccess: (r) => {
        setConfirmationToken(r.confirmationToken);
        setStep("confirmed");
      },
      fallback: "Failed to confirm the merge",
    });
  }
  async function doExecute() {
    if (!confirmationToken) return;
    await runAction({
      request: () => executeMutation.mutate({ input: { fromTermId: term.id, intoTermId, confirmationToken } }),
      // `onMerged` also guarded — `Taxonomy.tsx`'s own `onMerged` both clears `selectedTermId` AND
      // reloads; a stale execute must not deselect whatever DIFFERENT term the operator has since
      // switched to. The list still refreshes regardless (`executeMutation`'s own
      // `invalidates: [KEYS.list]` is not gated on this), so the merge itself is never lost —
      // only this callback's forced deselect/reload is skipped for a superseded call.
      onSuccess: () => onMerged(),
      fallback: "Failed to execute the merge",
    });
  }
  return { startPlan, doConfirm, doExecute };
}

function useMergeTermState(
  { options, port }:
    { options: UseMergeTermSectionArgs["options"]; port: UseMergeTermSectionArgs["port"] }
) {
  const { term, onMerged } = options;
  const [intoTermId, setIntoTermId] = useState("");
  const [step, setStep] = useState<MergeStep>("idle");
  const [plan, setPlan] = useState<{ planId: string; planHash: string; overlappingContentCount: number } | null>(null);
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const planMutation = useFetchMutation({
    run: ({ input: target }: { input: { fromTermId: string; intoTermId: string } }) => port.planMergeTerm(target),
  });
  const confirmMutation = useFetchMutation({
    run: ({ input: target }: { input: { fromTermId: string; planId: string; planHash: string } }) => port.confirmMergeTerm(target),
  });
  // The only step that actually changes taxonomy state — plan/confirm merely issue a token.
  const executeMutation = useFetchMutation({
    run: ({ input: target }: { input: { fromTermId: string; intoTermId: string; confirmationToken: string } }) => port.executeMergeTerm(target),
  }, {
    invalidates: [KEYS.list],
  });

  // Stale-response guard (2026-09-05, same class of bug `use-widget-instance-editor.hooks.ts`'s
  // `activeEntityRef`/`use-term-detail-panel.hooks.ts`'s `activeTermIdRef` already fix for their own
  // save()-after-navigate cases): `Taxonomy.tsx` mounts `MergeTermSection` with no
  // `key={term.id}` — switching the selected term re-renders this SAME hook instance with a new
  // `term` prop rather than remounting a fresh one, so a `startPlan`/`doConfirm`/`doExecute` call in
  // flight for the term the operator just navigated AWAY FROM has no effect-cleanup moment of its
  // own to learn that happened. `activeTermIdRef` always holds the latest term id this hook was
  // RENDERED with; every completion handler below skips committing `step`/`plan`/`confirmationToken`/
  // `busy`/`error` onto whatever term is on screen now once the operator has switched. `busy`/`error`
  // are local state rather than read straight off the three mutations' own `.status`/`.error` for the
  // same reason: those objects are NOT re-created per term, so a stale settlement could otherwise
  // flip one again after the term-change effect below has already reset it.
  const activeTermIdRef = useRef(term.id);
  activeTermIdRef.current = term.id;
  const resetPlan = planMutation.reset;
  const resetConfirm = confirmMutation.reset;
  const resetExecute = executeMutation.reset;

  // Same deps as the pre-migration effect ([term.id]) — the three mutation objects are
  // intentionally excluded, same reasoning as `use-term-detail-panel.hooks.ts`'s identical effect.
  useEffect(() => {
    setIntoTermId("");
    setStep("idle");
    setPlan(null);
    setConfirmationToken(null);
    setBusy(false);
    setError(null);
    resetPlan();
    resetConfirm();
    resetExecute();
  }, [term.id, resetPlan, resetConfirm, resetExecute]);
  return {
    term, onMerged, intoTermId, setIntoTermId, step, setStep, plan, setPlan, confirmationToken, setConfirmationToken, busy, setBusy, error, setError,
    planMutation, confirmMutation, executeMutation, activeTermIdRef,
  };
}
