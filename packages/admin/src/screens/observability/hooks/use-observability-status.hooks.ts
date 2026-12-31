import { useCallback as useQueryFetchCallback, useState } from "react";
import { useFetchQuery } from "../../../react/kit.js";

import type { AdminObservabilitySelfTestResult, AdminObservabilityStatus } from "../api/observability-api.types.js";
import { loadScreenLocale } from "../../screen-locale.js";
import type { ObservabilityStatusPort } from "./observability-status-port.hooks.js";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file State for the Observability screen's Overview tab, so `Observability.tsx` is only markup —
 * same split as `features/plugins/hooks/use-agent-plugins.hooks.ts` (`AgentPlugins.tsx`'s hook).
 *
 * `t`/`locale` are resolved here, not read directly by `Observability.tsx` — same standing i18n
 * rule that hook's own header documents (2026-08-11).
 * Now: `t`/`locale` arrive with the dependencies; the host binds the port, locale, translator and
 * error describer.
 */

interface ObservabilityStatusDependencies {
  port: ObservabilityStatusPort;
  locale: string;
  t: Translate;
  /** The host's API-error describer: the user-facing message for a failed call, else `fallback`. */
  describeError: ObservabilityErrorDescriber;
}

/** Turns a thrown API failure into the line the tab shows; the host owns which errors carry their own words. */
export type ObservabilityErrorDescriber = (required: { e: unknown; fallback: string }, optional?: Record<string, never>) => string;

export interface ObservabilityStatusController {
  /** `null` until the initial load settles — the caller renders a loading state. */
  status: AdminObservabilityStatus | null;
  error: string | null;
  /** Bound translator — `Observability.tsx`'s only source of UI copy. */
  t: Translate;
  /** The raw resolved locale — exposed only because `Observability.tsx` passes it straight
   *  through to `I18nProvider`'s own `initialLocale`, not because anything here needs it beyond
   *  `t`. Same reasoning as `AgentPluginsController.locale`. */
  locale: string;
  runSelfTest?: () => Promise<void>;
  runningSelfTest?: boolean;
  selfTestResult?: AdminObservabilitySelfTestResult | null;
  selfTestError?: string | null;
  refresh?: () => void;
}

/**
 * Loads provider configuration and delivery evidence on mount and explicit refresh. The self-test
 * action uses the same authorized endpoint as the assistant tool and never submits error text.
 *
 * @complexity One GET on mount.
 */
export function useObservabilityStatus({ port, locale, t, describeError }: ObservabilityStatusDependencies): ObservabilityStatusController {
  const queryFetch = useQueryFetchCallback(async () => {
    try { return await port.getObservabilityStatus(); }
    catch (error) {
      const { t: translateObservability } = await loadScreenLocale({ screen: "observability", locale });
      throw new Error(describeError({ e: error, fallback: translateObservability({ locale, key: "failed to load observability status" }) }));
    }
  }, [port, locale, describeError]);
  const query = useFetchQuery({ key: ["observability", "status"], fetch: queryFetch }, { staleTime: 0 });
  const status = query.data ?? null;
  const error = query.error?.message ?? null;
  const [runningSelfTest, setRunningSelfTest] = useState(false);
  const [selfTestResult, setSelfTestResult] = useState<AdminObservabilitySelfTestResult | null>(null);
  const [selfTestError, setSelfTestError] = useState<string | null>(null);
  const runSelfTest = async (): Promise<void> => {
    if (runningSelfTest || !port.runSelfTest) return;
    setRunningSelfTest(true); setSelfTestResult(null); setSelfTestError(null);
    try { setSelfTestResult(await port.runSelfTest()); query.refetch(); }
    catch (failure) { setSelfTestError(describeError({ e: failure, fallback: t("Failed to run the self-test") })); }
    finally { setRunningSelfTest(false); }
  };
  return { status, error, t, locale, runningSelfTest, selfTestResult, selfTestError, runSelfTest, refresh: query.refetch };
}
