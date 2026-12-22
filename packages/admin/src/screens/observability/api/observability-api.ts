import type { AdminRequestFn } from "../../../contracts/admin-request.js";
import { querySuffix } from "@jini-ai/core/admin-runtime";
import type { ToolGapEntry } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import type { ServerLogFilters, ServerLogsResult } from "@jini-ai/core/contracts/site/platform-server-logs";
import type { FinishedOperation } from "@jini-ai/core/contracts/observability";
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
    /** How long work of each kind and name took, slowest first (`system.read`-gated). */
    getTimings: (query: { since?: number } = {}) =>
      request<AdminTimings>({ path: `/workspaces/${workspaceId}/system/timings${querySuffix({ query: searchText(query) })}` }),
    /** The slowest recorded examples of one kind and name. */
    getSlowestTimings: (query: { kind: string; name: string; since?: number }) =>
      request<AdminSlowestTimings>({ path: `/workspaces/${workspaceId}/system/timings/slowest${querySuffix({ query: searchText(query) })}` }),
    /** Stores one browser measurement; a page-timing sink's `recordFinished` sends it here. */
    recordTiming: (operation: FinishedOperation) =>
      request<void>({ path: "/telemetry/timings" }, { init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(operation) } }),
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
