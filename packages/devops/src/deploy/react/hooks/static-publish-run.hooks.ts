import { startRunPolling } from "./run-polling.js";
import { useEffect, useRef, useState } from "react";
import type { UserFacingError } from "@jini-ai/core";
import type { useStaticPublish } from "./use-static-publish.hooks.js";
import { UNKNOWN_ERROR } from "./static-publish-actions.js";
import type { AdminPublishRunSnapshot } from "@jini-ai/core/contracts/site/deployment-admin";

export function useStaticPublishRun({ port, locale, hooks, deps }: Parameters<typeof useStaticPublish>[0], _optional = {}) {
  const { useFetchQuery } = hooks;
  const { publishLoadErrorMessage, describeApiError } = deps;
  const query = useFetchQuery({ key: ["deployment", "publish"], fetch: () => port.getPublishStatus() });
  const [run, setRun] = useState<AdminPublishRunSnapshot | undefined>(undefined);
  const [publishing, setPublishing] = useState(false);
  const [publishFailure, setPublishFailure] = useState<UserFacingError | null>(null);
  const publishError = publishFailure?.message ?? null;
  const [pollError, setPollError] = useState<string | null>(null);

  // Seeds `run` from the query's first successful load, exactly once — same shape
  // `use-static-export.hooks.ts`'s own `seededRef` uses, and for the same reason (a reload mid-
  // publish, or a second tab, should show the real state rather than a blank "not started").
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || query.status === "loading" || !query.data) return;
    seededRef.current = true;
    setRun(query.data);
  }, [query.status, query.data]);

  const loadError = query.error ? publishLoadErrorMessage({ locale, error: describeApiError({ e: query.error, fallback: UNKNOWN_ERROR }) }) : null;

  // Counts CONSECUTIVE poll failures for the shared scheduler's three-failure bound below — same ref-not-
  // state reasoning `use-static-export.hooks.ts`'s own `pollFailuresRef` documents.
  const pollFailuresRef = useRef(0);
  // Synchronous duplicate-submit guard for `publish()` — a ref, not the `publishing` state, because a
  // true double-click can fire two calls in the same synchronous tick, before React has re-rendered
  // with `publishing: true`; `publishing` (state) still exists to let the UI disable the button, but
  // the guard that actually stops a second POST from ever being sent has to be synchronous (C4 fix).
  const publishingRef = useRef(false);

  const isPublishing = run?.status === "running" && pollError === null;
  const pollInputs = useRef({ port, locale });
  pollInputs.current = { port, locale };

  return { run, setRun, publishing, setPublishing, publishError, publishFailure, setPublishFailure, pollError, setPollError, seededRef, loadError, pollFailuresRef, publishingRef, isPublishing, pollInputs };
}

export function useStaticPublishPolling({ state, deps }: {
  state: ReturnType<typeof useStaticPublishRun>;
  deps: Parameters<typeof useStaticPublish>[0]["deps"];
}, _optional = {}) {
  const { isPublishing, pollInputs, pollFailuresRef, setRun, setPollError } = state;
  const { setTimeout, clearTimeout, publishPollErrorMessage, describeApiError } = deps;
  // Self-scheduling poll loop, re-armed only when `isPublishing` flips true — identical shape and
  // identical reasoning to `use-static-export.hooks.ts`'s own poll effect; see that file's comment
  // for why `run`/`port` are deliberately excluded from the dependency list.
  useEffect(() => {
    if (!isPublishing) return undefined;
    const { port: pollPort, locale: pollLocale } = pollInputs.current;
    return startRunPolling({
      read: () => pollPort.getPublishStatus(),
      onStatus: setRun,
      onError: (error) => setPollError(publishPollErrorMessage({ locale: pollLocale, error: describeApiError({ e: error, fallback: UNKNOWN_ERROR }) })),
      failures: pollFailuresRef,
      setTimeout,
      clearTimeout,
    });
  }, [isPublishing]);

}
