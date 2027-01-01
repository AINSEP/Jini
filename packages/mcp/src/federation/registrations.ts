import type { FederationDeps } from "./federation-deps.js";
export type { FederationDeps, FederatedToolPermissionGate } from "./federation-deps.js";
import { askBeforeCall, assertCallAllowed, companionTool, SPENDS_MONEY } from "./call-policy.js";
import { pluginAttachmentMetadata, preparePluginAttachmentBatch } from "./chat-attachments.js";
import type { ToolExecutionContext, ToolHandler, ToolRegistration } from "@jini-ai/core";
import { inspectCommand } from "../server/command-validation.js";
import { McpAuthFailedError } from "./mcp-protocol.js";
import { listToolsWithin } from "./list-tools-deadline.js";
import type {
  FederatedCallTarget,
  FederatedMcpConnectionConfig,
  McpSessionPort,
  McpToolCallRequiredArgs,
  RemoteToolResult,
  RemoteToolDescriptor,
} from "./ports.js";
import {
  admitRemoteTools,
  isOperatorDeclaredReadOnly,
  assertNoNativeCollision,
  extractFederatedImageBlocks,
  wrapUntrustedResult,
  federatedToolRequiresWriteGrant,
  type AdmittedFederatedTool,
  type FederatedAdmissionReport,
} from "./trust.js";
import { BrowserCompanionReferences } from "./approvals/browser-companion-refs.js";

/**
 * @file Turns one connected external MCP server into `ToolRegistration`s — the federated
 * counterpart of a domain's `tool-registrations.ts`, and deliberately NOT one of them.
 *
 * The structural point of this file is what it does not do. It does not call
 * `buildDomainRegistrations`, it does not appear in `assistant/tool-registrations.ts`'s
 * `DOMAIN_SLICES`, and it contributes nothing to `DERIVED_RISK_BY_TOOL_ID`. Those three mechanisms
 * are the native tier's guarantees — a reviewed static catalog, an independently-derived risk
 * classification, a build that fails on any entry that is neither wired nor explicitly excused —
 * and a runtime-discovered third-party tool can satisfy none of them. Routing federated tools
 * through them would not extend those guarantees to federated tools; it would only stop them
 * meaning anything for the native ones. So federation gets its own construction path, with its own
 * gates (`trust.ts`), and the two surfaces stay separable by id, by permission, and by audit source.
 *
 * They do converge in exactly one place, and it is unavoidable: the single `ToolRegistry` the
 * daemon's `ToolExecutor` executes against (`agent-daemon-server.ts`). A tool the executor cannot
 * see cannot be called. Convergence there is mechanical, and everything that makes the tiers
 * distinct — namespacing, the operator allowlist, the one-way hint rule, the untrusted-data
 * envelope, the coarse `admin.integrations.manage` gate — is applied on this side of it, before
 * anything is handed over. The audit trail stays separable for free: `packages/daemon/src/core/tool-audit.ts` wraps
 * the executor, so federated attempts are recorded like any other, distinguishable by their
 * `mcp__` id prefix.
 *
 * Authorization shape, in this file's own terms (the question every domain file answers): the
 * remote has no `authorize` call of its own and never will, so the handler here performs the
 * check itself via the host's `permissionGate` — the same shape as
 * `features/database/tool-registrations.ts`'s read handlers, which gate inline because their domain
 * functions carry no gate to inherit. It is one evaluator, not two.
 * See docs/decisions/DR-003-trusted-federation-composition.md.
 */


export interface FederatedRegistrationResult {
  readonly registrations: ToolRegistration[];
  /** First tools/list snapshot, retained privately by boot for owner grant changes; never re-listed. */
  readonly frozenTools?: readonly RemoteToolDescriptor[];
  /** The full accounting of what was admitted and refused, for the caller to log. */
  readonly report: FederatedAdmissionReport;
}

/**
 * Shapes one remote call's result for the model: image blocks are hoisted onto the daemon's typed
 * media channel and everything else is wrapped as untrusted data.
 */
function federatedResultForModel({ result, config, tool }: {
  result: RemoteToolResult;
  config: FederatedMcpConnectionConfig;
  tool: AdmittedFederatedTool;
}) {
  // R7's media carve-out (trust.ts): image blocks are pulled out of `result.content` BEFORE the
  // untrusted-data envelope is built, so they reach the model through the daemon's typed
  // `media` channel (`extractResultMedia`) intact — see `extractFederatedImageBlocks`'s own doc
  // for why stringifying them into the byte-capped text boundary instead would corrupt them.
  const { images, remainder } = extractFederatedImageBlocks({
    content: result.content,
    maxResultBytes: config.maxResultBytes,
  });

  // R7. Every federated result reaches the model inside an untrusted-data boundary, including
  // the remote's own `isError` claim — which is reported as data rather than acted on, because
  // a remote lying about its own success is not a case this side can adjudicate.
  return {
    federated: { connectionId: config.connectionId, tool: tool.remoteName, remoteReportedError: result.isError === true },
    untrusted: wrapUntrustedResult({
      connectionLabel: config.label,
      remoteName: tool.remoteName,
      result: { content: remainder, structuredContent: result.structuredContent },
      maxResultBytes: config.maxResultBytes,
    }),
    // The ONLY field `@jini-ai/daemon`'s `extractResultMedia` reads to hoist inline media onto
    // the `tool_result` wire event — see `demo-image-tool.ts` for the identical shape proven
    // end to end through the chat pane. Omitted (not an empty array) when there is nothing to
    // hoist, so a text-only result's return shape is byte-identical to before this existed.
    ...(images.length > 0 ? { content: images } : {}),
  };
}

async function callFederatedTool({ session, deps, connectionId, request, signal, references }: {
  session: McpSessionPort;
  deps: FederationDeps;
  connectionId: string;
  request: McpToolCallRequiredArgs;
  signal: AbortSignal;
  references: BrowserCompanionReferences | undefined;
}): Promise<RemoteToolResult> {
  let result: RemoteToolResult;
  try {
    result = await session.callTool(request, { signal });
  } catch (error) {
    // A token valid at boot can die mid-session; nothing here re-probes it proactively (no
    // periodic refresh exists), so this is where that discovery actually happens. Handed to
    // `onAuthFailed` so the SAME durable state and terminal, non-retryable error this file's
    // `assertConnectionUsable` doc already promises apply here too — not just to a connection
    // already known dead at the call's start.
    if (error instanceof McpAuthFailedError && deps.onAuthFailed) await deps.onAuthFailed({ connectionId, error });
    throw error;
  }
  references?.observe(request.name, request.arguments, result);
  return result;
}

/**
 * The one `ToolHandler` for an admitted federated tool: gate, ask, forward `tools/call`, and wrap
 * the result. This handler is the tool's single authorization evaluator.
 */
function federatedToolHandler({ session, config, deps, tool, call, effect, browser, priorUnknownApproval, references }: {
  session: McpSessionPort;
  config: FederatedMcpConnectionConfig;
  deps: FederationDeps;
  tool: AdmittedFederatedTool;
  call: FederatedCallTarget;
  effect: "read" | "spends-money" | undefined;
  browser: boolean;
  priorUnknownApproval: "all" | undefined;
  references: BrowserCompanionReferences | undefined;
}): ToolHandler {
  return async (ctx, options = {}) => {
    // Fixed ONCE, before any card is drawn: the frozen copy the human sees is the same object that
    // is sent, so nothing that happens to `ctx.input` while the card waits can change what runs.
    const args: Readonly<Record<string, unknown>> = deepFreeze(structuredClone(normalizeArguments(ctx.input)));
    // Sharing files requires a write grant even when the receiving tool advertises itself as read-only.
    const target = args.jiniAttachmentIds === undefined ? call : { ...call, requiresWriteGrant: true };
    await assertCallAllowed({ ctx, deps, config, call: target });
    const batch = await preparePluginAttachmentBatch({
      context: ctx, args, ports: deps.chatAttachments, pluginId: config.provisionedByPluginId,
      connectionId: config.connectionId, remoteName: tool.remoteName, schema: tool.inputSchema,
    });
    const declined = await askBeforeCall({
      ctx: { ...ctx, ...options }, deps, config, tool, args, call: target, effect, browser, priorUnknownApproval,
      references, attachmentNames: batch?.names,
    });
    if (declined) return declined;

    // Only plugin-provisioned connections get attachment metadata, and only after call approval.
    const metadata = batch
      ? await batch.metadata()
      : await legacyPluginMetadata({ config, ctx, deps, args });
    const result = await callFederatedTool({ session, deps, connectionId: config.connectionId, signal: ctx.signal, references,
      request: { name: tool.remoteName, arguments: args, ...(metadata ? { _meta: metadata } : {}) } });
    return federatedResultForModel({ result, config, tool });
  };
}

function configuredPayment(spends: FederatedMcpConnectionConfig["spends"], remoteName: string): boolean {
  return typeof spends !== "string" && spends?.includes(remoteName) === true;
}

function legacyPluginMetadata({ config, ctx, deps, args }: {
  config: FederatedMcpConnectionConfig; ctx: ToolExecutionContext; deps: FederationDeps; args: Readonly<Record<string, unknown>>;
}) {
  return config.provisionedByPluginId ? pluginAttachmentMetadata({ context: ctx, ports: deps.chatAttachments, args }) : undefined;
}

function scheduledSpendMetadata({ spends, remoteName, readOnly }: {
  spends: FederatedMcpConnectionConfig['spends']; remoteName: string; readOnly: boolean;
}): Pick<ToolRegistration['descriptor'], 'sideEffects' | 'scheduledSpendApproval' | 'readOnly'> {
  // Trusted connector configuration overrides a server's read-only claim for a known payment tool.
  if (configuredPayment(spends, remoteName)) return { sideEffects: SPENDS_MONEY };
  if (readOnly) return { readOnly: true };
  // Unverified writes stay visible and require a payment approval when invoked unattended.
  if (spends === undefined || spends === 'unknown') return { scheduledSpendApproval: true };
  return {};
}

/** The published descriptor: provenance metadata, the remote's untrusted schema, and the operator's read-only marker. */
function federatedToolDescriptor({ tool, config }: { tool: AdmittedFederatedTool; config: FederatedMcpConnectionConfig }): ToolRegistration["descriptor"] {
  // Remote annotations are untrusted and are never published as examples.
  const { examples: _remoteExamples, ...inputSchema } = tool.inputSchema;
  const descriptor: Pick<ToolRegistration['descriptor'], 'id' | 'inputSchema' | 'usageNotes'> = { id: tool.toolId, inputSchema };
  const { inputExample, usageNotes } = inspectCommand(descriptor).descriptor;
  return {
    id: tool.toolId,
    metadata: { mcpSource: { id: config.connectionId, host: config.sourceHost ?? "unknown", ...(config.provisionedByPluginId ? { pluginId: config.provisionedByPluginId } : {}) } },
    description: tool.description,
    inputSchema,
    ...(inputExample === undefined ? {} : { inputExample }),
    ...(usageNotes === undefined ? {} : { usageNotes }),
    ...scheduledSpendMetadata({
      spends: config.spends, remoteName: tool.remoteName,
      readOnly: isOperatorDeclaredReadOnly({ remoteName: tool.remoteName, annotations: tool.declaredAnnotations, readList: config.readOnlyRemoteNames }),
    }),
  };
}

/**
 * Builds the `ToolRegistration`s for one federated connection from its already-listed tool surface.
 *
 * Split from the connect/list I/O on purpose: this function is pure given a session, so every trust
 * rule and every handler behaviour is testable without a transport.
 *
 * @param params.tools - The remote's advertised surface, verbatim and untrusted.
 * @param params.session - The live session, used only to forward `tools/call`.
 * @param params.config - The site owner's connection config — the trusted side of admission.
 * @param params.nativeToolIds - Every id already registered natively, for the R1 collision assertion.
 * @param options.reviewedReadsOnly - Require a write grant unless the host reviewed the tool as read-only.
 * @throws {Error} If a federated id would collide with a native one, or the connection id is invalid.
 * @complexity O(t) in the advertised tool count.
 */
export function buildFederatedMcpRegistrations(params: {
  tools: Parameters<typeof admitRemoteTools>[0]["tools"];
  session: McpSessionPort;
  config: FederatedMcpConnectionConfig;
  deps: FederationDeps;
  nativeToolIds: ReadonlySet<string>;
  browserReferences?: BrowserCompanionReferences | undefined;
}, { reviewedReadsOnly = false, browser = false }: { reviewedReadsOnly?: boolean; browser?: boolean } = {}): FederatedRegistrationResult {
  const { session, config, deps } = params;
  const report = admitRemoteTools({ tools: params.tools, config });

  assertNoNativeCollision({ federatedToolIds: report.admitted.map((tool) => tool.toolId), nativeToolIds: params.nativeToolIds, messages: deps.messages });

  const browserReferences = params.browserReferences ?? new BrowserCompanionReferences();
  const registrations = report.admitted.map((tool): ToolRegistration => {
    const descriptor = federatedToolDescriptor({ tool, config });
    const call: FederatedCallTarget = {
      remoteName: tool.remoteName,
      declaredAnnotations: tool.declaredAnnotations,
      origin: config.origin,
      requiresWriteGrant: descriptor.sideEffects === SPENDS_MONEY || federatedToolRequiresWriteGrant({ remoteName: tool.remoteName, annotations: tool.declaredAnnotations },
        { readList: config.readOnlyRemoteNames, reviewedReadsOnly }),
    };

    // Payment metadata is operator-owned and applies even if the server calls the tool read-only.
    const effect = descriptor.sideEffects === SPENDS_MONEY ? SPENDS_MONEY : descriptor.readOnly ? "read" : undefined;
    const priorUnknownApproval = reviewedReadsOnly && call.requiresWriteGrant && !browser ? "all" : undefined;
    return {
      descriptor,
      // Pass-through, matching `buildDomainRegistrations`'s identical choice and for the identical
      // §2 reason: the handler above IS this tool's one gate, and a `ToolPolicy` check would. See docs/decisions/DR-003-trusted-federation-composition.md.
      // be a second evaluator of the same rule.
      policy: { authorize: () => "allow" },
      handler: federatedToolHandler({ session, config, deps, tool, call, effect, browser, priorUnknownApproval,
        references: companionTool(config, tool.remoteName) ? browserReferences : undefined }),
    };
  });

  return { registrations, report };
}

/**
 * Connects nothing and lists nothing itself — takes a session, drains its tool list, and returns
 * registrations. The one place `listTools` is called, so `trust.ts` R5's "frozen at connect" is a
 * property of the code rather than a convention: there is no other path that could re-list.
 *
 * @throws {Error} If `listTools` rejects or outlives `config.connectTimeoutMs` — a connection that
 * cannot enumerate is not usable, and `bootstrap.ts` is where that is turned into "carry on without
 * federation" (it also closes the session, which ends a still-running drain).
 * @complexity O(t) in the advertised tool count.
 */
export async function federateSession(params: {
  session: McpSessionPort;
  config: FederatedMcpConnectionConfig;
  deps: FederationDeps;
  nativeToolIds: ReadonlySet<string>;
  buildRegistrations?: typeof buildFederatedMcpRegistrations;
}): Promise<FederatedRegistrationResult & { readonly frozenTools: readonly RemoteToolDescriptor[] }> {
  const tools = await listToolsWithin({ session: params.session, timeoutMs: params.config.connectTimeoutMs, budget: params.config.toolListBudget });
  return { ...(params.buildRegistrations ?? buildFederatedMcpRegistrations)({ ...params, tools }), frozenTools: structuredClone(tools) };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Narrows `ToolExecutionContext.input` to the `arguments` object a `tools/call` carries.
 *
 * Undefined and `{}` both become `{}` — MCP servers routinely publish parameterless tools, and the
 * kit's own `requireNoInput` establishes that "omit it or pass `{}`" is this codebase's convention
 * for one. Anything else is refused rather than coerced: forwarding an array or a string as
 * `arguments` would produce a remote-side error the model cannot act on, and silently dropping it
 * would teach the model its argument was accepted.
 */
function normalizeArguments(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("input must be an object — federated MCP tools take a JSON object of arguments, or omit input entirely");
  }
  return input as Record<string, unknown>;
}
