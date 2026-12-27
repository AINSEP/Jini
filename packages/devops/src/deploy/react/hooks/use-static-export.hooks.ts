import { startRunPolling } from "./run-polling.js";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ExportRunSnapshot as AdminExportRunSnapshot } from "@jini-ai/core/contracts/site/export-run";
import type { FetchQueryAdapter } from "@jini-ai/core/fetch";
import { DEPLOYMENT_EXPORT_RESOURCE } from "../rules.js";

import type { StaticExportPort } from "@jini-ai/core/contracts/site/deployment-admin";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file Everything the Static Site tab's "Build static export" action does, so `StaticSiteTab.tsx`
 * is only markup. Wired 2026-08-15 against `POST`/`GET .../system/export`
 * (`host src/server/inbound/admin-http/routes/system/export-site.ts`) — see that route's header for the trigger+poll
 * shape this hook mirrors: a real export is seconds to minutes, so a click starts the run and this
 * hook polls the status route until it settles, rather than holding one request open.
 *
 * `run` is seeded from a `getSiteExportStatus()` read on mount (via `useFetchQuery`, once — see
 * `seededRef` below) so a reload mid-export, or a second browser tab, still shows the real state
 * instead of a blank "not started". After that first paint, `run` is owned entirely by
 * {@link trigger} and the poll loop, never by a background refetch of the query — same "no
 * `invalidates`, set state from the write's own response" reasoning `use-dockerfile-source.hooks.ts`'s
 * header documents, extended here to the poll (which is this hook's OWN repeated read, not the
 * query's).
 *
 * `clean` defaults to `false` and is never silently flipped by this hook — `exportSite` itself
 * refuses to overwrite a non-empty output directory, and surfacing that refusal honestly (rather
 * than working around it here) is the point: see `StaticSiteTab.tsx`'s own reason text for the
 * checkbox.
 *
 * ## `useContentRefreshSubscription` — a bespoke reload, not the usual one-liner
 *
 * Staleness-bug generalization pass (see that hook's own header): an assistant run that called
 * `deployment_trigger_export` (`host src/features/deployments/agent-tools.ts`) from a
 * DIFFERENT tab/session should not leave this tab showing "Not started" indefinitely. This can't be
 * the usual `useInvalidate()` one-liner (`use-media.hooks.ts`'s shape) because `run` is not read
 * from `query.data` after the FIRST load — `seededRef` above deliberately blocks a later background
 * refetch of the SAME `useFetchQuery` from re-seeding it, so invalidating that query would silently
 * do nothing. Instead, {@link triggerRefresh} calls `port.getSiteExportStatus()` directly and sets
 * `run` from the response, bypassing the query entirely — the same "reach past the query, call the
 * port directly" shape `use-access-tokens.hooks.ts`'s own `reloadAllStores` uses for the identical
 * reason. This is safe unconditionally, unlike a re-seed of `use-dockerfile-source.hooks.ts`'s
 * `draft`: `run` is a pure status snapshot the operator only ever VIEWS, never types into, so there
 * is no in-progress edit a background refresh could clobber. If the fresh status comes back
 * `"running"`, the poll effect below picks it up on its own next render (it re-arms whenever
 * `isRunning` flips true) — this function does not need to start polling itself.
 */
export interface StaticExportController {
  /** The current/most recent run this hook knows about — `undefined` until the first status read
   *  resolves (mirrors `DeploymentOverviewController.snapshot`'s own "undefined = still loading"
   *  convention). */
  run: AdminExportRunSnapshot | undefined;
  /** True whenever `run.status === "running"` AND polling can still reach the status endpoint —
   *  drives the poll loop and the button's disabled state (never trigger a second export while one
   *  is in flight; the server would 409 anyway, but disabling here avoids a round trip that can only
   *  fail). Also requires {@link pollError} to be `null`: once bounded polling has given up, this
   *  flips false so the button re-enables even though the server-side run may still be in progress —
   *  see {@link pollError}'s own doc. */
  isRunning: boolean;
  /** Already-formatted, translated error from the INITIAL status read — `null` while loading or
   *  once loaded successfully. Distinct from {@link triggerError}: a failed initial read and a
   *  failed trigger are different failures (same split `use-dockerfile-source.hooks.ts`'s
   *  `error`/`saveError` draws). */
  loadError: string | null;
  /** Already-formatted, translated error from the poll loop giving up after
   *  {@link StaticExportController.isRunning}'s own consecutive-failure bound — `null` while polling
   *  is healthy (or hasn't started) and reset to `null` at the start of every new {@link trigger}.
   *  Distinct from both {@link loadError} (the one-shot initial read) and {@link triggerError} (the
   *  POST that starts a run): this is the REPEATED read that keeps a `"running"` run's status
   *  current. Without a bound, an unreachable status endpoint (routine in local dev — `tsx watch`
   *  restarts kill the in-flight poll on every file save) retried forever behind a stuck spinner with
   *  the action disabled and no way out. */
  pollError: string | null;
  /** Already-formatted, translated error from the most recent {@link trigger} call — `null` until a
   *  trigger fails, reset to `null` at the start of every new attempt. Covers both a genuine
   *  rejection (malformed request) and the expected `409` from clicking while a run is already in
   *  flight. */
  triggerError: string | null;
  /** True while the trigger POST is in flight — briefer than {@link isRunning}, which stays true for
   *  the whole export, not just the initial request. */
  triggering: boolean;
  /** Whether the next {@link trigger} should ask the server to remove the output directory's
   *  existing contents first. See this file's header for why this is never set anywhere but by the
   *  operator's own gesture. */
  clean: boolean;
  setClean: (value: boolean) => void;
  /** Starts a new export run with the current {@link clean} value. Resolves either way (a failure is
   *  surfaced through {@link triggerError}, not a thrown rejection) — callers don't need a try/catch
   *  of their own. */
  trigger: () => Promise<void>;
  /** Bound translator — see `use-deployment-overview.hooks.ts`'s header for this app's standing i18n
   *  rule. */
  t: Translate;
}

export function useStaticExport(required: {
  port: StaticExportPort; t: Translate; locale: string;
  useFetchQuery: FetchQueryAdapter["useFetchQuery"]; useContentRefreshSubscription: (required: { resource: string; onRefresh: () => void }) => void;
  describeApiError: (required: { e: unknown; fallback: string }) => string;
  exportLoadErrorMessage: (required: { locale: string; error: string }) => string;
  exportPollErrorMessage: (required: { locale: string; error: string }) => string;
  exportTriggerErrorMessage: (required: { locale: string; error: string }) => string;
  setTimeout: typeof globalThis.setTimeout; clearTimeout: typeof globalThis.clearTimeout;
}, _options = {}): StaticExportController {
  const { port, t, locale, describeApiError, exportTriggerErrorMessage, exportPollErrorMessage, setTimeout, clearTimeout } = required;
  const {
    run, setRun, clean, setClean, triggering, setTriggering, triggerError, setTriggerError, pollError, setPollError, seededRef, loadError, pollFailuresRef,
    isRunning, pollInputs, statusOrder, pollEpoch, setPollEpoch,
  } = useStaticExportState(required);
  useStaticExportPolling({ isRunning: isRunning && !triggering, pollEpoch, pollInputs, statusOrder, pollFailuresRef, setRun, setPollError, describeApiError, exportPollErrorMessage, setTimeout, clearTimeout });

  // Synchronous duplicate-submit guard — same reasoning as `use-static-publish.hooks.ts`'s
  // `publishingRef` (C4): two calls in one tick both read this render's `triggering: false`
  // (terra review 2026-09-20, finding 5).
  const triggeringRef = useRef(false);

  async function trigger() {
    if (triggeringRef.current) return;
    triggeringRef.current = true;
    // Local action supersedes any still-pending bootstrap read: mark it consumed BEFORE the request
    // even starts, so a bootstrap GET that resolves late — after this trigger's own response already
    // set `run` — cannot land on top of it and silently kill polling for a run the server is still
    // actually running (C1). Ordering is what makes this safe: this write is synchronous and
    // happens-before the `await` below, so it wins the race regardless of how late the bootstrap
    // read resolves.
    seededRef.current = true;
    statusOrder.current.applied = ++statusOrder.current.issued;
    // A fresh trigger also clears any earlier poll-failure standoff (C2) — the operator retrying via
    // this same button is exactly the recovery path a stalled `pollError` is meant to unblock.
    pollFailuresRef.current = 0;
    setPollError(null);
    setTriggerError(null);
    setTriggering(true);
    try {
      const started = await port.triggerSiteExport({}, { options: { clean } });
      // Reads issued while the POST was pending may still describe the previous run.
      statusOrder.current.applied = ++statusOrder.current.issued;
      setPollEpoch(epoch => epoch + 1);
      setRun(started);
    } catch (err) {
      setTriggerError(exportTriggerErrorMessage({ locale, error: describeApiError({ e: err, fallback: "unknown error" }) }));
    } finally {
      triggeringRef.current = false;
      setTriggering(false);
    }
  }

  return { run, isRunning, loadError, pollError, triggerError, triggering, clean, setClean, trigger, t };
}

function useStaticExportPolling(
  { isRunning, pollEpoch, pollInputs, statusOrder, pollFailuresRef, setRun, setPollError, describeApiError, exportPollErrorMessage, setTimeout, clearTimeout }:
    Pick<ReturnType<typeof useStaticExportState>, "isRunning" | "pollEpoch" | "pollInputs" | "statusOrder" | "pollFailuresRef" | "setRun" | "setPollError"> & Pick<Parameters<typeof useStaticExport>[0], "describeApiError" | "exportPollErrorMessage" | "setTimeout" | "clearTimeout">
) {
  // Pause during a local trigger. Re-arm when polling becomes eligible, not on
  // every `run` update the loop itself produces — a dependency on `run` here would re-schedule (or,
  // worse, fail to reschedule after a transient fetch error that never touched `run`) on every tick
  // instead of running as one self-scheduling loop. Each iteration decides whether to continue from
  // the STATUS IT JUST FETCHED, not from the outer `isRunning` closure, which is correctly stale
  // inside a single effect run. A fetch failure retries on the same schedule rather than silently
  // giving up — a transient network hiccup must not strand the UI on "Exporting…" forever.
  useEffect(() => {
    if (!isRunning) return undefined;
    const { port: pollPort, locale: pollLocale } = pollInputs.current;
    let request = 0;
    return startRunPolling({
      read: () => {
        request = ++statusOrder.current.issued;
        return pollPort.getSiteExportStatus();
      },
      isStale: () => request < statusOrder.current.applied,
      onStatus: (snapshot) => {
        statusOrder.current.applied = request;
        setRun(snapshot);
      },
      onError: (error) => setPollError(exportPollErrorMessage({ locale: pollLocale, error: describeApiError({ e: error, fallback: "unknown error" }) })),
      failures: pollFailuresRef,
      setTimeout,
      clearTimeout,
    });
  }, [isRunning, pollEpoch]);
}

function useStaticExportState(
  { port, locale, useFetchQuery, useContentRefreshSubscription, describeApiError, exportLoadErrorMessage }:
    Parameters<typeof useStaticExport>[0]
) {
  const query = useFetchQuery({ key: ["deployment", "export"], fetch: () => port.getSiteExportStatus() });
  const [run, setRun] = useState<AdminExportRunSnapshot | undefined>(undefined);
  const [clean, setClean] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  // Seeds `run` from the query's first successful load, exactly once — see this file's header.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || query.status === "loading" || !query.data) return;
    seededRef.current = true;
    setRun(query.data);
  }, [query.status, query.data]);

  const loadError = query.error ? exportLoadErrorMessage({ locale, error: describeApiError({ e: query.error, fallback: "unknown error" }) }) : null;

  // See this file's header for why this bypasses the query/`seededRef` entirely rather than being
  // the usual `useInvalidate()` one-liner. A failed background refresh is swallowed rather than
  // surfaced through `loadError`/`triggerError` — this is a best-effort catch-up read, not a load or
  // trigger the operator directly asked for, and the visible `run` simply stays what it was.
  // A failed background read must not invalidate an earlier successful read.
  // A terminal poll and a running refresh can batch into one render with isRunning
  // still true. Restart the stopped timer on external snapshots, never on poll ticks.
  const [pollEpoch, setPollEpoch] = useState(0);
  const statusOrder = useRef({ issued: 0, applied: 0 });
  // Counts consecutive failures for the shared scheduler's three-failure bound. A ref is read and
  // written only from inside effects and callbacks and must never itself trigger a render
  // (only the `pollError` it may eventually set does that).
  // The shared scheduler counts up to three consecutive failures without triggering renders.
  // An accepted refresh or a new trigger resets the count. Only the displayed error needs state.
  const pollFailuresRef = useRef(0);
  const triggerRefresh = useCallback(() => {
    void (async () => {
      try {
        const request = ++statusOrder.current.issued;
        const refreshed = await port.getSiteExportStatus();
        if (request < statusOrder.current.applied) return;
        statusOrder.current.applied = request;
        seededRef.current = true;
        pollFailuresRef.current = 0;
        setPollError(null);
        setPollEpoch(epoch => epoch + 1);
        setRun(refreshed);
      } catch {
        // Best-effort refresh; both synchronous port throws and rejected reads stay isolated.
      }
    })();
  }, [port]);
  useContentRefreshSubscription({ resource: DEPLOYMENT_EXPORT_RESOURCE, onRefresh: triggerRefresh });

  const isRunning = run?.status === "running" && pollError === null;
  const pollInputs = useRef({ port, locale });
  pollInputs.current = { port, locale };
  return {
    run, setRun, clean, setClean, triggering, setTriggering, triggerError, setTriggerError, pollError, setPollError, seededRef, loadError, pollFailuresRef,
    isRunning, pollInputs, statusOrder, pollEpoch, setPollEpoch,
  };
}


export function bindStaticExport({ hooks, deps }: {
  hooks: Pick<Parameters<typeof useStaticExport>[0], "useFetchQuery" | "useContentRefreshSubscription"> & { useLocaleHook: () => string };
  deps: Omit<Parameters<typeof useStaticExport>[0], "t" | "locale" | "useFetchQuery" | "useContentRefreshSubscription"> & {
    translate: (required: { locale: string; key: string }) => string;
  };
}, _optional = {}) {
  return function useBoundStaticExport(_required: Record<string, never>, _optional = {}): StaticExportController {
    const locale = hooks.useLocaleHook();
    const t = (key: string): string => deps.translate({ locale: locale, key: key });
    return useStaticExport({ ...deps, ...hooks, t, locale });
  };
}
