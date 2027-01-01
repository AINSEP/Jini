import type { TraceClearResult, TraceLaunches, TraceLaunchesQuery, TraceSpans, TraceSpansQuery, TraceTimingExampleQuery, TraceTimingsQuery } from "@jini-ai/core/contracts/observability";
import type { AdminRequestFn } from "../../../contracts/admin-request.js";
import { querySuffix } from "@jini-ai/core/admin-runtime";
import type { ToolGapEntry } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import type { ServerLogFilters, ServerLogsResult } from "@jini-ai/core/contracts/site/platform-server-logs";
import type { AdminObservabilitySelfTestResult, AdminObservabilityStatus, AdminTimingExamples, AdminTimings } from "./observability-api.types.js";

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
    runObservabilitySelfTest: () => request<AdminObservabilitySelfTestResult>({ path: `/workspaces/${workspaceId}/system/observability/self-test` }, { init: { method: "POST" } }),
    /** Owner-only filter over native CLI fallback entries in the existing audit store. */
    getToolGaps: () => request<{ entries: ToolGapEntry[] }>({ path: `/workspaces/${workspaceId}/system/tool-gaps` }),
    /** With the four calls below, the timing tabs' `TracePort` (`system.read`-gated; clearing needs
     *  `system.write`). The route fixes the row limit, so no limit is sent. */
    readTimings: ({ since, kinds, sort, appVersion, arch, computerFamily }: TraceTimingsQuery = {}) => {
      const query = searchText({ since, kind: kinds?.join(","), sort, appVersion, arch, computerFamily });
      return request<AdminTimings>({ path: `/workspaces/${workspaceId}/system/timings${querySuffix({ query })}` });
    },
    /** The slowest examples of one report row. */
    readExamples: async ({ kind, name, since, appVersion, arch, computerFamily }: TraceTimingExampleQuery) => {
      const query = searchText({ kind, name, since, appVersion, arch, computerFamily });
      const result = await request<AdminTimingExamples>({ path: `/workspaces/${workspaceId}/system/timings/examples${querySuffix({ query })}` });
      return result.examples;
    },
    /** The steps of one example's trace. */
    readTraceSpans: ({ traceId }: TraceSpansQuery) =>
      request<TraceSpans>({ path: `/workspaces/${workspaceId}/system/timings/spans${querySuffix({ query: searchText({ traceId }) })}` }),
    /** The recorded app launches, newest first. */
    readLaunches: ({ since, appVersion, arch, computerFamily }: TraceLaunchesQuery = {}) =>
      request<TraceLaunches>({ path: `/workspaces/${workspaceId}/system/timings/launches${querySuffix({ query: searchText({ since, appVersion, arch, computerFamily }) })}` }),
    /** Removes everything the trace store recorded. Takes no filter on purpose: a filter the route
     *  did not read would remove more than the caller asked. */
    clearTrace: () => request<TraceClearResult>({ path: `/workspaces/${workspaceId}/system/timings/clear` }, { init: { method: "POST" } }),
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
