import { discloseEvidence, untrustedEvidence } from './content-policy.js';
import { adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError, ToolPermissionDeniedError as ForbiddenError, type AgentToolSideEffect, type AgentToolDefinition, type ToolContributor, type ToolRegistration } from "@jini-ai/core";
import { forbiddenRule, withModelFacingErrors } from "@jini-ai/core/model-facing-tool-errors";
import type { FailureRecordingSettings, TraceClearRequest, TraceClearResult } from "@jini-ai/core/contracts/observability";
import type { ObservabilityPageData, ObservabilityReader, RunawaySettingsStore } from "@jini-ai/core/contracts/observability-module";
import { readToolCatalog, readToolNames, readToolRunners } from "./read-tools.js";
import { clearTraceTool, runClearTraceTool, runTimingTool, timingToolCatalog } from "./timing-tools.js";
import { readWarningSettingsTool, runReadWarningSettingsTool, runWarningSettingsTool, warningSettingsTool } from "./warning-settings-tool.js";
import type { ObservabilitySelfTestResult } from "./self-test-result.js";
import type { TelemetryTestResult } from "./telemetry-test.js";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { ServerLogSourcePort } from "./server-logs/read-server-logs.js";
import { toolMetadata } from "@jini-ai/core/tool-metadata/observability";

export interface ObservabilityToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  /** Saves a made-up error on this machine and checks it, e.g. `observabilityServer.selfTest`. Without
   * it the self-test tool says it is unavailable. */
  runSelfTest?: () => Promise<ObservabilitySelfTestResult>;
  /** @deprecated Ignored: no tool sends to outside services. */
  sendTelemetryTest?: (required: Record<string, never>, optional?: Record<string, never>) => Promise<TelemetryTestResult>;
  /** Reads timings from the host's local trace. Without it the two timing tools say it is unavailable.
   * It is the reader the page uses: each other read tool exists only when the reader has its read. */
  traceTimings?: ObservabilityReader;
  /** Without it there is no export status tool. */
  readExportStatus?: ObservabilityPageData["readExportStatus"];
  readLosses?: ObservabilityPageData["readLosses"];
  /** The log lines `observability_read_error` shows with the error it finds. */
  serverLogs?: ServerLogSourcePort;
  /** Clears the host's local trace, e.g. `openAppTrace(...).clear`. Without it the clear tool says it is unavailable. */
  clearTrace?: (query: TraceClearRequest) => Promise<TraceClearResult>;
  /** The warning limits the app keeps. Without it there are no tools to show or change them. */
  warningSettings?: RunawaySettingsStore;
  /** The same local switch the host can expose in its settings UI. */
  failureRecordingSettings?: FailureRecordingSettings;
}
const readFailureRecording: AgentToolDefinition = {
  name: "observability_read_failure_recording",
  purpose: "Show whether failures are being recorded on this machine.",
  description: `Read whether local failure recording is enabled on this machine.
Use when: You need to know the current setting before changing it, or why no new failures are appearing.
Don't use when: You want the recorded errors themselves. This returns only the on/off switch.
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { enabled }, a boolean.
Side effects: None.
Fails when: Any argument is passed, the caller lacks system.read permission (OBSERVABILITY_FORBIDDEN), or the run is cancelled.`,
  sideEffects: "none", authorization: { permission: "system.read" },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};
const changeFailureRecording: AgentToolDefinition = {
  name: "observability_change_failure_recording",
  purpose: "Turn local failure recording on or off.",
  description: `Enable or disable local failure recording. This changes future recording and leaves existing history to expire on schedule.
Use when: The user asked to start or stop recording failures on this machine.
Don't use when: You only need the current setting (use observability_read_failure_recording), or the user wants existing history removed, which this does not do.
Arguments: enabled, a boolean, and nothing else.
Returns: { enabled }, the setting after the change.
Side effects: Changes a saved setting that affects which failures are recorded from now on.
Fails when: enabled is missing or not a boolean, another argument is passed, the caller lacks system.write permission (OBSERVABILITY_FORBIDDEN), or the run is cancelled.`,
  sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
  inputSchema: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"], additionalProperties: false },
};

export interface ObservabilityCatalogArgs {
  /** @deprecated Ignored: the self-test saves its own fixed message. */
  testErrorMessage?: string;
}
export function createObservabilityAgentToolCatalog(_required: ObservabilityCatalogArgs, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [{
    name: "observability_run_self_test",
    purpose: "Check that errors are saved on this machine and masked, without sending anything outside.",
    description: `Save one made-up error holding a made-up secret and email address, read it back by its error ID and check it.
Use when: An admin wants to verify that error saving and masking work on this server.
Don't use when: You want to read existing runtime errors or server output — use system_read_server_logs instead. It does not test whether an outside telemetry provider receives anything.
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { errorId, saved, readBack, secretMasked, emailMasked }, each check "pass", "fail" or "not_checked". "not_checked" means there was nothing to check: no row came back (readBack is then "fail"), or the server saves no error message text, so masking was not proven.
Side effects: Saves one marked error row on this server (no confirmation needed). The row is left out of error lists, counts, alerts and export. Nothing is sent outside: no exporter, analytics or metric.
Fails when: Input is not an object or contains any keys (ToolInputError), the self-test is unavailable on this server (ToolInputError), the caller lacks admin system.write permission (OBSERVABILITY_FORBIDDEN), or the AbortSignal is aborted.
Keywords: self-test, test error saving, verify observability. Examples: "Check that error tracking is working." / "Are secrets masked in saved errors?"`,
    sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  }, ...timingToolCatalog, clearTraceTool, readWarningSettingsTool, warningSettingsTool, readFailureRecording, changeFailureRecording,
    ...readToolCatalog];
}
export const observabilityDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  ["observability_run_self_test", "mutates-durable-state"], ["observability_read_timings", "none"], ["observability_read_slowest", "none"],
  ["observability_clear_trace", "deletes-durable-state"], [warningSettingsTool.name, "mutates-durable-state"],
  [readWarningSettingsTool.name, "none"],
  [readFailureRecording.name, "none"], [changeFailureRecording.name, "mutates-durable-state"],
  ...readToolNames.map(name => [name, "none"] as const),
]);

function timingHandler({ deps, name }: { deps: ObservabilityToolDeps; name: string }): ToolRegistration["handler"] {
  return async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.read" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    const result = await runTimingTool({ name, input: ctx.input, reader: deps.traceTimings });
    return discloseEvidence('diagnostic', () => untrustedEvidence(result));
  };
}

function readHandlers({ deps }: { deps: ObservabilityToolDeps }): Record<string, ToolRegistration["handler"]> {
  const runners = readToolRunners({
    reader: deps.traceTimings, readExportStatus: deps.readExportStatus, readLosses: deps.readLosses,
    serverLogs: deps.serverLogs,
  });
  return Object.fromEntries([...runners].map(([name, run]) => [name, async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.read" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    const result = await run(ctx.input);
    return discloseEvidence('diagnostic', () => untrustedEvidence(result));
  }]));
}

/** A tool the host cannot serve has no entry: an entry without a handler is refused. */
function catalogFor({ served }: { served: Record<string, unknown> }) {
  const optional: readonly string[] = [...readToolNames, readWarningSettingsTool.name, warningSettingsTool.name, readFailureRecording.name, changeFailureRecording.name];
  const catalog = createObservabilityAgentToolCatalog({});
  return indexCatalogById({ catalog: catalog.filter(tool => !optional.includes(tool.name) || tool.name in served) });
}

function warningSettingsHandlers({ deps }: { deps: ObservabilityToolDeps }): Record<string, ToolRegistration["handler"]> {
  const store = deps.warningSettings;
  if (store === undefined) return {};
  const tools = [
    { tool: readWarningSettingsTool, permission: "system.read", run: runReadWarningSettingsTool },
    { tool: warningSettingsTool, permission: "system.write", run: runWarningSettingsTool },
  ] as const;
  return Object.fromEntries(tools.map(({ tool, permission, run }) => [tool.name, async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    return run({ input: ctx.input, store });
  }]));
}

function failureRecordingHandlers({ deps }: { deps: ObservabilityToolDeps }): Record<string, ToolRegistration["handler"]> {
  const store = deps.failureRecordingSettings;
  if (!store) return {};
  const tools = [
    { tool: readFailureRecording, permission: "system.read", write: false },
    { tool: changeFailureRecording, permission: "system.write", write: true },
  ] as const;
  return Object.fromEntries(tools.map(({ tool, permission, write }) => [tool.name, async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    const input = ctx.input === undefined ? {} : requireInputRecord({ input: ctx.input });
    if (!write && Object.keys(input).length === 0) return store.read();
    if (write && typeof input.enabled === "boolean" && Object.keys(input).length === 1) return store.set({ enabled: input.enabled });
    throw new ToolInputError({ message: write ? "Provide only enabled as a boolean." : "This tool takes no arguments." });
  }]));
}

function clearHandler({ deps }: { deps: ObservabilityToolDeps }): ToolRegistration["handler"] {
  return async ctx => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
      principalId: ctx.principal.id, permission: "system.write" }, { entityType: "observability" });
    ctx.signal.throwIfAborted();
    return runClearTraceTool({ input: ctx.input, clear: deps.clearTrace });
  };
}

/** The executor asks a person before this one runs. With no one to answer, the call waits until the
 * approval time limit and then does not run. A host's `applyApprovalPolicy` that asks for its class
 * takes the question over and drops this flag. */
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
  const settings = { ...warningSettingsHandlers({ deps }), ...failureRecordingHandlers({ deps }) };
  const registrations = buildDomainRegistrations({ metadata: toolMetadata, domain: "observability",
    catalogModule: "observability/tool-registrations.ts", catalog: catalogFor({ served: { ...reads, ...settings } }), derivedRisk: observabilityDerivedRisk,
    handlers: withModelFacingErrors({ handlers: {
      observability_run_self_test: async ctx => {
        const input = ctx.input === undefined ? {} : requireInputRecord({ input: ctx.input });
        if (Object.keys(input).length) throw new ToolInputError({ message: "observability_run_self_test takes no arguments." });
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
          principalId: ctx.principal.id, permission: "system.write" }, { entityType: "observability" });
        if (!deps.runSelfTest) throw new ToolInputError({ message: "Observability self-test is unavailable on this server." });
        ctx.signal.throwIfAborted();
        return deps.runSelfTest();
      },
      observability_read_timings: timingHandler({ deps, name: "observability_read_timings" }),
      observability_read_slowest: timingHandler({ deps, name: "observability_read_slowest" }),
      observability_clear_trace: clearHandler({ deps }),
      ...settings,
      ...reads,
    }, rules: [forbiddenRule({ domainPrefix: "OBSERVABILITY", error: ForbiddenError })] }),
  });
  return registrations.map(askFirst);
}
export function contributeObservabilityTools(required: ObservabilityCatalogArgs, _options = {}): ToolContributor<ObservabilityToolDeps, object> {
  return { domain: "observability", build: deps => buildObservabilityRegistrations({ ...deps, ...required }), risk: observabilityDerivedRisk };
}
