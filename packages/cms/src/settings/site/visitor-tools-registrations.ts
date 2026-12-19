/** Admin assistant adapter; no public executor or generic settings path enters these handlers. */
import { buildDomainRegistrations, defineTool, indexCatalogById, ToolInputError, type AccessApprovalResource, type AgentToolDefinition, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolHandler, type ToolMetadataById, type ToolRegistration } from "@jini-ai/core";
import { toolMetadata as visitorSearch } from "@jini-ai/core/tool-metadata/visitor-tools";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { PreparedVisitorToolsChange, VisitorToolsManagementPort } from "@jini-ai/core/contracts/site/site-assistant-visitor-tools-management";
import type { VisitorToolsHostContract } from "./visitor-tools-contract.js";
import { VisitorToolsRevisionConflictError } from "./visitor-tools-write.js";

export interface VisitorToolsToolDeps { readonly workspaceId: string; readonly visitorToolsManagement?: VisitorToolsManagementPort }

/** The human card `visitor_tool_configure` asks the host's approval engine to show. */
export interface VisitorToolsConfigureCard {
  readonly toolId: string;
  readonly errorCode: string;
  readonly title: string;
  readonly description: string;
  readonly details: { label: string; value: string }[];
  readonly confirmLabel: string;
  readonly access?: { resources: AccessApprovalResource[] };
}

/** The host's approval-card engine, bound to the prepared visitor-tools change. */
export type VisitorToolsApprovalHandlerPort = (required: {
  surfaces: AssistantSurfaceDeps;
  prepare: (required: { ctx: ToolExecutionContext }) => Promise<PreparedVisitorToolsChange>;
  describe: (required: { ctx: ToolExecutionContext; prepared: PreparedVisitorToolsChange }) => VisitorToolsConfigureCard;
  run: (required: { ctx: ToolExecutionContext; prepared: PreparedVisitorToolsChange }) => Promise<unknown>;
}, optional: { ask: (required: { prepared: PreparedVisitorToolsChange }) => boolean; remembered: undefined; flag: string }) => ToolHandler;

/** Everything the host binds once for the four visitor-tools tools. */
export interface VisitorToolsToolHostPolicy {
  /** The model-facing catalog (product copy) and the module it is declared in, for drift messages. */
  readonly catalog: readonly AgentToolDefinition[];
  readonly catalogModule: string;
  /** Host search vocabulary and reviewed approval policy. */
  readonly toolMetadata: ToolMetadataById;
  readonly approvalToolHandler: VisitorToolsApprovalHandlerPort;
  readonly visitorTools: Pick<VisitorToolsHostContract, "object" | "ValidationError">;
}

/** Derived from current handlers: only configure writes. T4 must change save/delete risk with its implementation. */
export const visitorToolsDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  ["visitor_tools_list", "none"], ["visitor_tool_configure", "mutates-durable-state"], ["visitor_tool_save", "none"], ["visitor_tool_delete", "none"],
]);

/** Give the model actionable revision/input guidance; infrastructure/auth faults stay failures. */
async function toolResult({ run, hostPolicy }: { run: () => Promise<unknown>; hostPolicy: VisitorToolsToolHostPolicy }, _options = {}): Promise<unknown> {
  try { return await run(); } catch (error) {
    if (error instanceof VisitorToolsRevisionConflictError) return { changed: false, code: "VISITOR_TOOLS_REVISION_CONFLICT", reload: true, note: error.message };
    if (error instanceof hostPolicy.visitorTools.ValidationError) throw new ToolInputError({ message: error.message });
    throw error;
  }
}

/** Source publication disclosures stay attached to the fixed proposal, outside editable grants. */
function publicationDetails({ tool }: PreparedVisitorToolsChange["changes"][number], _options = {}) {
  return tool.publication ? [
    { label: "Sends requests to", value: tool.publication.endpoint },
    { label: "Uses credential", value: tool.publication.credentialId },
    { label: "Shares fields", value: tool.publication.returnedFields.join(", ") },
  ] : [];
}

/** Human labels keep policy implementation fields out of the approval display. */
function accessValue({ choice }: { choice: PreparedVisitorToolsChange["changes"][number]["next"] }, _options = {}) {
  const names = { off: "Off", ask: "Ask", auto: "Auto" };
  return { Mode: names[choice.mode], "Per visitor": `${choice.limits.perIpPerHour.toLocaleString("en-US")}/hour`,
    "Whole site": `${choice.limits.perSitePerDay.toLocaleString("en-US")}/day` };
}

/** Both the settings revision and source-owned contract remain bound by apply's comparison. */
function accessResource({ change, prepared, personId, siteId }: {
  change: PreparedVisitorToolsChange["changes"][number]; prepared: PreparedVisitorToolsChange; personId: string; siteId: string;
}, _options = {}): AccessApprovalResource {
  return { id: change.tool.id, label: change.tool.title, scope: { personId, siteId },
    previous: accessValue({ choice: change.previous }), proposed: accessValue({ choice: change.next }),
    revision: `${prepared.revisionSeq}:${change.tool.sourceRevision}` };
}

const visitorDescriptions = {
  visitor_tools_list: [
    "List the actions visitors can use in the site's public assistant.",
    "Use when: You want to check which visitor tools are enabled and their limits.",
    "Don't use when: You want to change public access. Use visitor_tool_configure.",
    "Arguments: No arguments are required.",
    "Returns: Visitor tools with their access settings, limits, and the current configuration revision.",
    "Side effects: Reads the settings without changing visitor access.",
    "Fails when: The site does not provide visitor-tool management, or access is denied.",
  ],
  visitor_tool_configure: [
    "Change access or limits for tools in the site's public assistant.",
    "Use when: You want a visitor tool to run automatically, ask first, or be turned off.",
    "Don't use when: You only need to inspect the current access settings. Use visitor_tools_list.",
    "Arguments: Read the current revision and tool ids with visitor_tools_list before requesting changes.",
    "Returns: The outcome of the change, or a conflicts message directing you to reload the current settings.",
    "Side effects: Changes the selected visitor-tool settings. Changes that need approval take effect after the user confirms.",
    "Fails when: The settings changed since you read them, access is denied, or a requested change is invalid.",
  ],
} as const;

export function describeVisitorTool({ tool, metadata }: { tool: AgentToolDefinition; metadata: ToolMetadataById }): AgentToolDefinition {
  const descriptions = new Map<string, readonly string[]>(Object.entries(visitorDescriptions));
  const sections = descriptions.get(tool.name);
  // Saving or deleting a custom tool currently reports unavailability, so its host contract stays separate.
  if (!sections) return tool;
  const search = tool.name === "visitor_tools_list" ? visitorSearch.visitor_tools_list.search : visitorSearch.visitor_tool_configure.search;
  const [purpose] = sections;
  return defineTool({
    ...tool,
    purpose: purpose!,
    description: sections.join("\n"),
    usageNotes: tool.usageNotes ?? tool.description,
    metadata: { ...metadata[tool.name], ...tool.metadata, search },
  });
}

/** Build the reviewed four-tool catalog with the shared approval engine and an always-fresh card.
 * @throws ToolInputError for invalid input/uncomposed roots; permission/storage errors propagate.
 * @complexity O(1) registration; service operations are bounded to 128 tools.
 * @example buildVisitorToolsRegistrations({ deps: {workspaceId, visitorToolsManagement}, surfaces: {surfaceExchanges}, hostPolicy });
 */
export function buildVisitorToolsRegistrations({ deps, surfaces, hostPolicy }: {
  deps: VisitorToolsToolDeps; surfaces: AssistantSurfaceDeps; hostPolicy: VisitorToolsToolHostPolicy;
}, _options = {}): ToolRegistration[] {
  const { object } = hostPolicy.visitorTools;
  const service = (): VisitorToolsManagementPort => {
    if (!deps.visitorToolsManagement) throw new ToolInputError({ message: "Visitor-tools management is unavailable in this server." });
    return deps.visitorToolsManagement;
  };
  const configure = hostPolicy.approvalToolHandler({ surfaces,
    prepare: ({ ctx }) => service().prepare({ callerPrincipalId: ctx.principal.id, input: ctx.input }),
    describe: ({ ctx, prepared }) => ({ toolId: "visitor_tool_configure", errorCode: "VISITOR_TOOLS", title: "Change public visitor tool access?",
      description: "This changes what anonymous visitors may access. Your confirmation applies only to these changes and is never remembered.",
      details: prepared.changes.flatMap(change => publicationDetails(change)), confirmLabel: "Confirm public access",
      ...(prepared.requiresApproval ? { access: { resources: prepared.changes.map(change => accessResource({ change, prepared, personId: ctx.principal.id, siteId: deps.workspaceId })) } } : {}),
    }),
    run: ({ ctx, prepared }) => service().apply({ callerPrincipalId: ctx.principal.id, prepared }),
  }, { ask: ({ prepared }) => prepared.requiresApproval, remembered: undefined, flag: "changed" });
  const result = (run: () => Promise<unknown>) => toolResult({ run, hostPolicy });
  return buildDomainRegistrations({ domain: "visitor-tools", catalogModule: hostPolicy.catalogModule, metadata: hostPolicy.toolMetadata,
    catalog: indexCatalogById({ catalog: hostPolicy.catalog.map(tool => describeVisitorTool({ tool, metadata: hostPolicy.toolMetadata })) }), derivedRisk: visitorToolsDerivedRisk,
    handlers: {
      visitor_tools_list: ctx => result(async () => {
        object({ value: ctx.input, keys: [] });
        return service().list({ callerPrincipalId: ctx.principal.id });
      }),
      visitor_tool_configure: (ctx, options) => result(() => configure(ctx, options)),
      visitor_tool_save: ctx => result(async () => {
        object({ value: ctx.input, keys: [] });
        await service().list({ callerPrincipalId: ctx.principal.id });
        return { available: false, code: "VISITOR_TOOLS_T4_REQUIRED" };
      }),
      visitor_tool_delete: ctx => result(async () => {
        const input = object({ value: ctx.input, keys: ["toolId"] });
        if (typeof input.toolId !== "string" || !input.toolId.trim()) throw new ToolInputError({ message: "Supply a created toolId. Deletion is deferred to T4." });
        await service().list({ callerPrincipalId: ctx.principal.id });
        return { available: false, code: "VISITOR_TOOLS_T4_REQUIRED" };
      }),
    } });
}

/** Explicit composition registration, with no import-time mutation; the host binds `hostPolicy` once. */
export function contributeVisitorTools({ hostPolicy }: { hostPolicy: VisitorToolsToolHostPolicy }, _options = {}): ToolContributor<VisitorToolsToolDeps, AssistantSurfaceDeps> {
  return { domain: "visitor-tools", build: (deps, surfaces) => buildVisitorToolsRegistrations({ deps, surfaces, hostPolicy }), risk: visitorToolsDerivedRisk };
}
