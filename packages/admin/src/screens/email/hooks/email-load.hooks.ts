import { loadFailureReason } from "../../../react/components/load-failure-reason.js";
import { formatIncidentCopy, isIncidentId, tryRecordFailureReference, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { useAdminRecoveryReporter } from "../../../core/react/bind-react.js";
import { useCallback, useEffect, useState } from "react";

/**
 * @file The one read-state shape every Email tab uses: loading, 403, failed (with the server's
 * safe message), or loaded. A failed read is never shown as an empty list or "not set up".
 */

/** The host's transport error class, read for its caller-safe message and its HTTP status. */
export type EmailLoadApiError = abstract new (...args: never[]) => Error & { readonly status: number; readonly body?: unknown };

export type LoadView<T> =
  | { kind: "loading" }
  | { kind: "forbidden" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; data: T };

/** The server's caller-safe message for a failed request, or a generic line. Pure. */
export function errorMessage(
  { error, ApiError }: { error: unknown; ApiError: EmailLoadApiError },
  { fallback = "Something went wrong. Try again." }: { fallback?: string } = {},
): string {
  if (error instanceof ApiError && error.message) return error.message;
  return fallback;
}

/** A failed read's reason: the server's message with its code, or `fallback`. Pure. */
export function readReason({ error, ApiError }: { error: unknown; ApiError: EmailLoadApiError }, { fallback = "Something went wrong. Try again." }: { fallback?: string } = {}): string {
  if (error instanceof ApiError && error.message) return loadFailureReason({ error, fallback });
  return fallback;
}

/** Whether a failure is a permission refusal (403). Pure. */
export function isForbidden({ error, ApiError }: { error: unknown; ApiError: EmailLoadApiError }, _options = {}): boolean {
  return error instanceof ApiError && error.status === 403;
}

const EMAIL_READ_FAILURE = "Email settings could not load. Try loading them again.";

function internalErrorReference(envelope: unknown): string | undefined {
  if (typeof envelope !== "object" || envelope === null || !("code" in envelope) || envelope.code !== "INTERNAL_ERROR") return undefined;
  return "requestId" in envelope && isIncidentId(envelope.requestId) ? envelope.requestId : undefined;
}

function upstreamReference({ error, ApiError }: { error: unknown; ApiError: EmailLoadApiError }): string | undefined {
  if (!(error instanceof ApiError && error.status >= 500)) return undefined;
  const { body } = error;
  if (typeof body !== "object" || body === null || !("error" in body)) return undefined;
  return internalErrorReference(body.error);
}

function readFailure<T>(
  { error, ApiError }: { error: unknown; ApiError: EmailLoadApiError },
  { reporter, fallback = EMAIL_READ_FAILURE }: { reporter?: Pick<ErrorReporter, "record"> | undefined; fallback?: string | undefined } = {},
): LoadView<T> {
  if (isForbidden({ error, ApiError })) return { kind: "forbidden" };
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return { kind: "error", message: readReason({ error, ApiError }, { fallback }) };
  }
  // Only the injected API transport's incident envelope may reuse an upstream ID.
  const reference = upstreamReference({ error, ApiError }) ?? tryRecordFailureReference({
    error, step: "Load email settings", operation: "email.settings.load",
  }, { reporter });
  return { kind: "error", message: formatIncidentCopy({ message: fallback, reference }) };
}

/**
 * Runs `load` on mount and on `reload`; a stale answer (unmounted or superseded) is dropped.
 * @param required.load - the read; its identity is the dependency, so pass a stable function.
 * @param required.ApiError - the host's transport error class (a stable class identity).
 */
export function useLoad<T>(
  required: { load: () => Promise<T>; ApiError: EmailLoadApiError },
  { fallback }: { fallback?: string | undefined } = {},
): { view: LoadView<T>; reload: () => void; setData: (data: T) => void } {
  const { load, ApiError } = required;
  const reporter = useAdminRecoveryReporter();
  const [view, setView] = useState<LoadView<T>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setView((previous) => (previous.kind === "loaded" ? previous : { kind: "loading" }));
    async function read(): Promise<void> {
      try {
        const data = await load();
        if (live) setView({ kind: "loaded", data });
      } catch (error) {
        if (live) setView(readFailure<T>({ error, ApiError }, { reporter, fallback }));
      }
    }
    void read();
    return () => { live = false; };
  }, [load, attempt, ApiError, reporter, fallback]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const setData = useCallback((data: T) => setView({ kind: "loaded", data }), []);
  return { view, reload, setData };
}
