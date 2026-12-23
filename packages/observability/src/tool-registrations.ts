import { adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError, ToolPermissionDeniedError as ForbiddenError, type AgentToolSideEffect, type AgentToolDefinition, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import { forbiddenRule, withModelFacingErrors } from "@jini-ai/core/model-facing-tool-errors";
import type { TraceClearRequest, TraceClearResult } from "@jini-ai/core/contracts/observability";
import type { ObservabilityPageData, ObservabilityReader } from "@jini-ai/core/contracts/observability-module";
import { readToolCatalog, readToolNames, readToolRunners } from "./read-tools.js";
import { clearTraceTool, runClearTraceTool, runTimingTool, timingToolCatalog } from "./timing-tools.js";
import type { TelemetryTestResult } from "./telemetry-test.js";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { toolMetadata } from "@jini-ai/core/tool-metadata/observability";

export interface ObservabilityToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  sendTelemetryTest?: (required: Record<string, never>, optional?: Record<string, never>) => Promise<TelemetryTestResult>;
  /** The reader the page uses. Without it the two timing tools say it is unavailable. Each other read
   * tool exists only when the reader has its read. */
  traceTimings?: ObservabilityReader;
  /** Without it there is no export status tool. */
  readExportStatus?: ObservabilityPageData["readExportStatus"];
  /** Clears the host's local trace, e.g. `openAppTrace(...).clear`. Without it the clear tool says it is unavailable. */
  clearTrace?: (query: TraceClearRequest) => Promise<TraceClearResult>;
}
/** The fixed diagnostic message the host's `sendTelemetryTest` reports; the description names it verbatim. */
export interface ObservabilityCatalogArgs {
  testErrorMessage: string;
}
export function createObservabilityAgentToolCatalog({ testErrorMessage }: ObservabilityCatalogArgs, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [{
    name: "observability_send_test_error",
    purpose: "Send a fixed diagnostic test error, span, metric, and analytics event through the site's telemetry tracker.",
    description: `Send the fixed diagnostic '${testErrorMessage}', one test span, one test metric, and one telemetry_test analytics event through this site's telemetry tracker.
Use when: An admin wants to verify that configured observability and telemetry providers accept error, span, metric, and analytics signals locally.
Don't use when: You want to read existing runtime errors or server output without emitting synthetic telemetry — use system_read_server_logs instead.
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { providers } listing each providerId and the array of signals ("error", "span", "analytics", "metric") accepted locally; local acceptance is not proof of remote delivery, and analytics still requires telemetry consent.
Side effects: Emits synthetic diagnostic error, span, metric, and telemetry_test analytics events to configured trackers (no confirmation needed); does not alter site content or user records.
At the vendor: an exporting error tracker may receive no message text; look for the operation telemetry.test.
Fails when: Input is not an object or contains any keys (ToolInputError), telemetry testing is not configured on this server (ToolInputError), the caller lacks admin system.write permission (OBSERVABILITY_FORBIDDEN), or the AbortSignal is aborted.
Keywords: test telemetry, send test error, verify observability. Examples: "Send a test error to make sure our error tracking is working." / "Test whether our telemetry providers are receiving diagnostic events."`,
    sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  }, ...timingToolCatalog, clearTraceTool, ...readToolCatalog];
}
export const observabilityDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  ["observability_send_test_error", "mutates-durable-state"], ["observability_read_timings", "none"], ["observability_read_slowest", "none"],
  ["observability_clear_trace", "deletes-durable-state"],
  ...readToolNames.map(name => [name, "none"] as const),
]);

function timingHandler({ deps, name }: { deps: ObservabilityToolDeps; name: string }): ToolRegistration["handler"] {
  return async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.read" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    return runTimingTool({ name, input: ctx.input, reader: deps.traceTimings });
  };
}

function readHandlers({ deps }: { deps: ObservabilityToolDeps }): Record<string, ToolRegistration["handler"]> {
  const runners = readToolRunners({ reader: deps.traceTimings, readExportStatus: deps.readExportStatus });
  return Object.fromEntries([...runners].map(([name, run]) => [name, async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.read" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    return run(ctx.input);
  }]));
}

/** A read the host cannot serve has no entry: an entry without a handler is refused. */
function catalogFor({ deps, served }: { deps: ObservabilityToolDeps & ObservabilityCatalogArgs; served: Record<string, unknown> }) {
  const catalog = createObservabilityAgentToolCatalog({ testErrorMessage: deps.testErrorMessage });
  return indexCatalogById({ catalog: catalog.filter(tool => !readToolNames.includes(tool.name) || tool.name in served) });
}

function clearHandler({ deps }: { deps: ObservabilityToolDeps }): ToolRegistration["handler"] {
  return async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.write" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    return runClearTraceTool({ input: ctx.input, clear: deps.clearTrace });
  };
}

/** The executor asks a person before this one runs, and refuses it when nobody can be asked. */
function askFirst(registration: ToolRegistration): ToolRegistration {
  if (registration.descriptor.id !== clearTraceTool.name) return registration;
  return { ...registration, descriptor: { ...registration.descriptor, requiresConfirmation: true } };
}

/** Thin admin adapter over the same diagnostic action as the HTTP surface.
 * @returns The registrations. @throws ToolInputError for unavailable service or bad input.
 * @complexity O(1) excluding the injected authorization and diagnostic action.
 */
export function buildObservabilityRegistrations(deps: ObservabilityToolDeps & ObservabilityCatalogArgs, _options = {}): ToolRegistration[] {
  const reads = readHandlers({ deps });
  const registrations = buildDomainRegistrations({ metadata: toolMetadata, domain: "observability",
    catalogModule: "observability/tool-registrations.ts", catalog: catalogFor({ deps, served: reads }), derivedRisk: observabilityDerivedRisk,
    handlers: withModelFacingErrors({ handlers: {
      observability_send_test_error: async ctx => {
        const input = ctx.input === undefined ? {} : requireInputRecord({ input: ctx.input });
        if (Object.keys(input).length) throw new ToolInputError({ message: "observability_send_test_error takes no arguments." });
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
          principalId: ctx.principal.id, permission: "system.write" }, { entityType: "observability" });
        if (!deps.sendTelemetryTest) throw new ToolInputError({ message: "Telemetry test is unavailable on this server." });
        ctx.signal.throwIfAborted();
        return deps.sendTelemetryTest({});
      },
      observability_read_timings: timingHandler({ deps, name: "observability_read_timings" }),
      observability_read_slowest: timingHandler({ deps, name: "observability_read_slowest" }),
      observability_clear_trace: clearHandler({ deps }),
      ...reads,
    }, rules: [forbiddenRule({ domainPrefix: "OBSERVABILITY", error: ForbiddenError })] }),
  });
  return registrations.map(askFirst);
}
export function contributeObservabilityTools(required: ObservabilityCatalogArgs, _options = {}): ToolContributor<ObservabilityToolDeps, object> {
  return { domain: "observability", build: deps => buildObservabilityRegistrations({ ...deps, testErrorMessage: required.testErrorMessage }), risk: observabilityDerivedRisk };
}
