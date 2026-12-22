import type { TraceTimingFilter, TraceTimingsQuery } from "@jini-ai/core/contracts/observability";
import type { AdminRequestFn } from "../../../contracts/admin-request.js";
import { querySuffix } from "@jini-ai/core/admin-runtime";
import type { ToolGapEntry } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import type { ServerLogFilters, ServerLogsResult } from "@jini-ai/core/contracts/site/platform-server-logs";
import type { AdminObservabilityStatus, AdminSlowestTimings, AdminTelemetryTestResult, AdminTimings } from "./observability-api.types.js";

interface ObservabilityApiDependencies {
  /** The host's authenticated admin request. */
  request: AdminRequestFn;
  /** The workspace every `system/*` route is scoped under. */
  workspaceId: string;
}

/** The set filters as a query string, without the leading `?`. */
function searchText(query: object): string {
  return new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])).toString();
}

/** The admin API calls of the observability feature, bound to the host's request and workspace. */
export function createObservabilityApi({ request, workspaceId }: ObservabilityApiDependencies, _optional: Record<string, never> = {}) {
  return {
    // Observability panel, Overview tab (the host's `system/observability-status` admin route) —
    // `system.read`-gated, same shape as the deployment overview read.
    /** Whether `platform/observability`'s real OTel adapter is on right now, and under what service
     *  name — never the OTLP endpoint value itself. See {@link AdminObservabilityStatus}.
     * Now: the OTel adapter is the host's.
     */
    getObservabilityStatus: () =>
      request<AdminObservabilityStatus>({ path: `/workspaces/${workspaceId}/system/observability-status` }),
    sendObservabilityTestError: () => request<AdminTelemetryTestResult>({ path: `/workspaces/${workspaceId}/system/observability/test-error` }, { init: { method: "POST" } }),
    /** Owner-only filter over native CLI fallback entries in the existing audit store. */
    getToolGaps: () => request<{ entries: ToolGapEntry[] }>({ path: `/workspaces/${workspaceId}/system/tool-gaps` }),
    /** With {@link readSlowest}, a `TraceTimingsReader` over the timing routes (`system.read`-gated).
     * The route fixes the order (slowest first) and row limit, so only `since` is sent. */
    readTimings: ({ since }: TraceTimingsQuery = {}) =>
      request<AdminTimings>({ path: `/workspaces/${workspaceId}/system/timings${querySuffix({ query: searchText({ since }) })}` }),
    /** The slowest examples of one group: the route needs one kind and the exact name. */
    readSlowest: async ({ kinds, nameContains, since }: TraceTimingFilter = {}) => {
      const query = searchText({ kind: kinds?.[0], name: nameContains, since });
      const result = await request<AdminSlowestTimings>({ path: `/workspaces/${workspaceId}/system/timings/slowest${querySuffix({ query })}` });
      return result.traces;
    },
    /** Recent captured server log lines (`routes/system/server-logs.ts`, `system.read`-gated) — the
     *  Observability "Recent errors" tab.
     * Now: the route is the host's `system/server-logs` route.
     */
    getServerLogs: (query: ServerLogFilters = {}) => {
      return request<ServerLogsResult>({ path: `/workspaces/${workspaceId}/system/server-logs${querySuffix({ query: searchText(query) })}` });
    },
  };
}

/** The bound client {@link createObservabilityApi} returns. */
export type ObservabilityApi = ReturnType<typeof createObservabilityApi>;
