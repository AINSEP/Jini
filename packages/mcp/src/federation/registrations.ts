import { canonicalJson } from "@jini-ai/core/records";
import { capabilityToolHints } from "./enablement-hints.js";
import type { ApprovalCardsSettings, ReadApprovalCards } from "@jini-ai/core/settings";
import { pluginAttachmentMetadata, preparePluginAttachmentBatch, type FederationChatAttachmentPorts } from "./chat-attachments.js";
import type { FederationMessages } from "./messages.js";
import { classifyToolCallApproval, type KnownFreeCallPort, ToolInputError, type Principal, type RunRef, type ToolExecutionContext, type ToolExecutionOptions, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { inspectCommand } from "../server/command-validation.js";
import { McpAuthFailedError } from "./mcp-protocol.js";
import { listToolsWithin } from "./list-tools-deadline.js";
import type {
  FederatedCallConfirmationOutcome,
  FederatedCallConfirmationRequest,
  FederatedCallTarget,
  FederatedGateVerdict,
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
  FEDERATED_ENTITY_TYPE,
  FEDERATED_TOOL_PERMISSION,
  wrapUntrustedResult,
  writeShapedInputNames,
  federatedToolId,
  federatedToolRequiresWriteGrant,
  refusalForAdmittedToolUnderCurrentGrants,
  strongestFederatedConfirmation,
  type AdmittedFederatedTool,
  type FederatedCallConfirmation,
  type FederatedAdmissionReport,
} from "./trust.js";
import { classifyBrowserCompanionCall, isBrowserCompanionTool } from "./approvals/browser-companion-evidence.js";
import { BrowserCompanionReferences, referencedControlNames } from "./approvals/browser-companion-refs.js";
import { revocationReasonForToolRefusal } from "./approvals/revocation-reason.js";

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

const SPENDS_MONEY = 'spends-money' as const;

/** What `federate` needs from a composition root. A narrow slice of `RouteDeps`, deliberately —
 * federation touches no repo, no clock, no id generator, and asking for the whole bag would imply
 * otherwise. */
/** The host's one permission evaluator. Throws to deny; checked before a remote sees arguments.
 * @complexity Determined by the injected evaluator.
 */
export type FederatedToolPermissionGate = (request: {
  readonly context: ToolExecutionContext;
  readonly permission: string;
  readonly entityType: string;
  readonly entityId: string;
}, optional?: { scope?: string }) => void | Promise<void>;

export interface FederationDeps {
  /** Ordinary uses the existing action policy. Defaults to confirmation on drift. */
  readonly changedHintsPolicy?: "ordinary" | "confirm" | "block";
  /** Defaults to confirmation for batches and ordinary policy for single attachments.
   * Transfer grants, byte checks and other call requirements always apply. */
  readonly attachmentTransferPolicy?: "ordinary" | "confirm" | "block";
  readonly chatAttachments?: FederationChatAttachmentPorts;
  readonly permissionGate?: FederatedToolPermissionGate;
  readonly messages: FederationMessages;
  readonly errorCode: string;
  readonly scope?: string;
  /**
   * A LIVENESS gate, checked before every federated call — and again after a card is approved, since
   * the card can wait long enough for a revocation to land. Optional; when absent, behaviour is
   * exactly what it was before this existed.
   *
   * ## Why a gate rather than unregistering the tools
   *
   * Nothing in this subtree unregisters anything, and that is structural rather than an omission:
   * `buildToolCatalogQuery` snapshots `registry.list({})` into a ONE-SHOT FTS index at boot, so a tool
   * removed from the registry afterwards would still be discoverable by `search_tools` and
   * `describe_tool` while no longer being executable — strictly worse than leaving it registered.
   * `trust.ts` R5's "frozen at connect" guarantee rests on the same snapshot.
   *
   * So a connection that dies mid-run cannot be taken out of the catalog. What it CAN do is refuse
   * at the call, with an error the model can act on. Without that, the failure surfaces as
   * `mcp-federation: session is closed (<reason>)` — which reads like a transient fault, so the
   * model searches, selects the same tool, fails, and searches again, burning the rest of the run on
   * a server that cannot work until a human re-authorizes it.
   *
   * The gate is checked BEFORE the permission check for one reason: "this server is disconnected"
   * is true regardless of who is asking, and reporting a permission failure to a principal who does
   * have the permission would send them looking in the wrong place.
   *
   * This is ALSO where operator REVOCATION is enforced, not just liveness: a connection deleted,
   * disabled, narrowed (allowlist or write list), or otherwise changed since admission has no way to
   * be un-registered (see this doc's own paragraph above), so every one of those must be caught here
   * instead, on every call, by re-reading the connection's current row.
   * a host module's `createExternalMcpConnectionGate` is the composition root
   * that does both jobs — the original liveness check plus this revocation re-check
   * (a host module's `rosterRefusalFor`) — and it is NOT a `ToolPolicy` deny:
   * see that gate's own doc for why a handler-side refusal, not a policy one, is what lets the model
   * see WHY rather than a fixed "denied by policy" string.
   *
   * @param call - The tool's identity as admitted (remote name, declared annotations) plus the
   *   connection's origin, so the gate can tell a preset (no row to compare against) from a roster
   *   connection (re-checked against its current row every call).
   * @param run - The calling run, with `principal`, for a gate that resolves something per call (a
   *   plugin scope). The host's adapter must pass both on to that gate.
   * @returns `"current-grants-checked"` only when it checked this call against the roster row's current
   *   allowlist and write list; anything else keeps the admitted-grants check ({@link FederatedGateVerdict}).
   * @throws Whatever the composition root's terminal error is — for OAuth connections,
   * a host module's `ExternalMcpReauthRequiredError`, whose message tells the
   * model in words not to retry. For a revoked roster connection,
   * a host module's `ExternalMcpConnectionRevokedError`.
   */
  readonly assertConnectionUsable?: ((required: { connectionId: string; call: FederatedCallTarget; run?: RunRef; principal?: Principal }) => void | FederatedGateVerdict | Promise<void | FederatedGateVerdict>) | undefined;
  /**
   * Called when a live call throws {@link McpAuthFailedError} — the remote itself rejected our
   * authentication (HTTP 401), discovered mid-session rather than at boot. HTTP 403 is a call-level
   * authorization refusal and does not invalidate credentials. Optional; when absent,
   * the `McpAuthFailedError` propagates unchanged, which is a `McpProtocolError` and reads to a
   * model like any other transient transport fault (see `assertConnectionUsable` above for why that
   * shape invites a retry loop).
   *
   * A composition root that KNOWS what "authorization" means for this connection (an OAuth-backed
   * row, today — a host module) wires this to record the durable state — so
   * `assertConnectionUsable`'s cheap row read catches the NEXT call instead of this module reaching
   * the network again — and to throw the same terminal, non-retryable error that path already uses.
   * Always throws; this module does not decide what replaces the original error.
   */
  readonly onAuthFailed?: ((required: { connectionId: string; error: McpAuthFailedError }) => Promise<never>) | undefined;
  /**
   * G3 (`trust.ts` R3): asks a human to Confirm or Cancel ONE call to a tool that is not marked
   * read-only, before anything reaches the remote. Wired by the composition root to the held-open
   * MCP-UI card (`assistant/external-mcp-call-confirmation.ts`).
   *
   * Optional only so a root with no human in the loop still type-checks: when it is absent, every
   * tool whose confirmation is not `"none"` is refused at the call and nothing is sent — fail closed,
   * never "run it anyway".
   */
  readonly confirmCall?: ((required: { context: ToolExecutionContext & ToolExecutionOptions; request: FederatedCallConfirmationRequest }) => Promise<FederatedCallConfirmationOutcome>) | undefined;
  /**
   * The host's own approval policy (e.g. publication or trash rules), asked per call. It may ADD a
   * card to a call Jini would run directly, or make a card danger-styled; it can never remove one Jini
   * requires — {@link strongestFederatedConfirmation} keeps the stronger answer. `confirmCall` is the
   * human channel and must not decide policy: a host that answers `{ confirmed: true }` without a
   * person has bypassed this rule, which is why the policy has its own port.
   */
  readonly hostConfirmation?: ((required: {
    remoteName: string;
    arguments: Readonly<Record<string, unknown>>;
    declaredAnnotations: AdmittedFederatedTool["declaredAnnotations"];
    /** For a browser companion call whose element references are known: their names on screen, in
     *  step order. Page content, so untrusted text. Absent when none is known. */
    controlNames?: readonly string[] | undefined;
  }) => FederatedCallConfirmation) | undefined;
  /** Reads the hints the operator saw when enabling this tool. Hosts bind the site scope.
   * A null row means there is no baseline. A row with undefined annotations records no hints.
   */
  readonly readEnablementHints?: (required: {
    connectionId: string;
    remoteName: string;
  }) => Promise<{ declaredAnnotations: RemoteToolDescriptor["annotations"] } | null>;
  /** Resolves the caller's current switches. Omit when the host has no settings ledger. */
  readonly readApprovalCards?: ReadApprovalCards | undefined;
  /** Calls the host knows to be free, such as a paid tool's price check. */
  readonly isKnownFreeCall?: KnownFreeCallPort | undefined;
}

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

/**
 * Liveness, revocation and authorization for one call — run before anything is sent, and again
 * after a card is approved, so an approval never substitutes for them.
 * @throws Whatever `assertConnectionUsable`, {@link assertAdmittedGrants} or `permissionGate` throws to refuse.
 * @complexity O(a + w) in the admitted grant lists, plus the injected gates' own I/O.
 */
async function assertCallAllowed({ ctx, deps, config, call }: {
  ctx: ToolExecutionContext; deps: FederationDeps; config: FederatedMcpConnectionConfig; call: FederatedCallTarget;
}): Promise<void> {
  // Liveness AND revocation first — see `FederationDeps.assertConnectionUsable` for why this
  // precedes the permission check rather than following it.
  const verdict = await deps.assertConnectionUsable?.({ connectionId: config.connectionId, call, run: ctx.run, principal: ctx.principal });

  // "May write" against the grants this connection was admitted with — for every connection whose
  // CURRENT grants no host gate re-reads: a preset has no roster row, so the revocation gate skips
  // it, a host may wire no gate at all, and a liveness-only gate vouches for nothing. A roster
  // connection whose gate says it checked the current row is not re-checked here, so a write grant
  // added after boot works on the next call.
  if (verdict !== "current-grants-checked" || config.origin?.kind !== "roster") assertAdmittedGrants({ deps, config, call });

  // ONE evaluator, run before anything crosses the network — not after, so a denied principal's
  // arguments are never even sent to a third party. `entityId` is the connection, so a
  // deployment can grant per-connection rather than all-or-nothing.
  await deps.permissionGate?.({
    context: ctx,
    permission: FEDERATED_TOOL_PERMISSION,
    entityType: FEDERATED_ENTITY_TYPE,
    entityId: config.connectionId,
  }, deps.scope === undefined ? {} : { scope: deps.scope });
}

/**
 * The per-call grant check ({@link refusalForAdmittedToolUnderCurrentGrants}) applied to the
 * connection's own admitted grants. A preset's default write grant is the `writeAllowedToolNames` it
 * authors, shown per tool as `writeAuthorized` in the admission report — never an implicit bypass.
 * @throws {ToolInputError} `${errorCode}_WRITE_NOT_ALLOWED` (or `_TOOL_NOT_ALLOWED`); nothing is sent.
 * @complexity O(a + w) in the two list lengths.
 */
function assertAdmittedGrants({ deps, config, call }: { deps: FederationDeps; config: FederatedMcpConnectionConfig; call: FederatedCallTarget }): void {
  const refusal = refusalForAdmittedToolUnderCurrentGrants({ tool: call, grants: config });
  const reason = revocationReasonForToolRefusal({ refusal });
  if (refusal === null || reason === null) return;
  throw new ToolInputError({ message: `${deps.errorCode}_${reason.toUpperCase().replace(/-/g, "_")}: ` +
    `${federatedToolId({ connectionId: config.connectionId, remoteName: call.remoteName })}: ` +
    `${deps.messages.refusalExplanations[refusal]} Nothing was sent.` });
}

/**
 * Runs after a card is approved. The card can wait for minutes, and in that window the server can be
 * removed or disconnected, the tool's grant narrowed, the principal's permission revoked, or the run
 * cancelled — the checks made before the card are stale, so they are made again before sending.
 * @returns The model-facing result when the run ended while the card waited, else `null` to send.
 * @throws Whatever {@link assertCallAllowed} throws to refuse.
 * @complexity O(1) plus the injected gates' own I/O.
 */
async function recheckAfterApproval(
  required: { ctx: ToolExecutionContext; deps: FederationDeps; config: FederatedMcpConnectionConfig; call: FederatedCallTarget },
): Promise<Record<string, unknown> | null> {
  await assertCallAllowed(required);
  if (!required.ctx.signal.aborted) return null;
  return { federated: { connectionId: required.config.connectionId, tool: required.call.remoteName }, ran: false, cancelled: false, reason: "abandoned" };
}

function companionTool(config: FederatedMcpConnectionConfig, toolName: string): boolean {
  return isBrowserCompanionTool(config.connectionId, toolName)
    || isBrowserCompanionTool(config.provisionedByPluginId ?? "", toolName);
}

function federationApprovalRisk({ config, tool, args, effect, browser, priorUnknownApproval, references, settings, isKnownFreeCall }: {
  isKnownFreeCall: KnownFreeCallPort | undefined;
  config: FederatedMcpConnectionConfig;
  tool: AdmittedFederatedTool;
  args: Readonly<Record<string, unknown>>;
  effect: "read" | "spends-money" | undefined;
  browser: boolean;
  priorUnknownApproval: "all" | undefined;
  references: BrowserCompanionReferences | undefined;
  settings: ApprovalCardsSettings | undefined;
}): ReturnType<typeof classifyToolCallApproval> {
  const annotations = tool.declaredAnnotations;
  const freeMediaGeneration = config.spends === "never";
  if (references) {
    // A blanket write hint does not identify deletion. Admission and grants still receive the original hint.
    return classifyBrowserCompanionCall({ toolName: tool.remoteName, args, references, freeMediaGeneration,
      effect: effect === SPENDS_MONEY ? effect : undefined, settings });
  }
  return classifyToolCallApproval({ toolName: tool.remoteName, annotations, args, effect, freeMediaGeneration, connectedTool: true,
    knownFree: isKnownFreeCall?.({ toolName: tool.remoteName, input: args, serverName: config.connectionId }),
    browser: browser ? {} : undefined, settings,
    // Outside executors still ask when the nested action is beyond the inspection limit.
    priorUnknownApproval: priorUnknownApproval ?? "executor-depth" });
}

function freshApprovalRequired(risk: ReturnType<typeof classifyToolCallApproval>, browser: boolean): boolean {
  return browser || risk.spends || risk.unreadable || risk.reason === "unknown";
}

function approvalArgumentDetails({ tool, args, attachmentNames }: {
  tool: AdmittedFederatedTool;
  args: Readonly<Record<string, unknown>>;
  attachmentNames?: readonly string[] | undefined;
}) {
  // Transfer consent is specific to the files shown, so a remembered tool approval cannot cover it.
  const writeShapedInputs = [...new Set([
    ...tool.writeShapedInputs, ...writeShapedInputNames({ args }), ...(attachmentNames ? ['jiniAttachmentIds'] : []),
  ])].sort();
  return { writeShapedInputs, ...(attachmentNames ? { attachmentNames } : {}) };
}

function minimumConfirmation({ deps, changedHints, batch, single }: {
  deps: FederationDeps; changedHints: boolean; batch: boolean; single: boolean;
}): FederatedCallConfirmation {
  // Hint drift must prompt even when the ordinary policy allows the action directly.
  const hints = changedHints ? deps.changedHintsPolicy ?? "confirm" : "ordinary";
  const transfer = batch || single ? deps.attachmentTransferPolicy ?? (batch ? "confirm" : "ordinary") : "ordinary";
  if (hints === "block" || transfer === "block") {
    throw new ToolInputError({ message: `${deps.errorCode}_POLICY: This call is blocked by host policy.` });
  }
  return hints === "confirm" || transfer === "confirm" ? "confirm" : "none";
}

async function enablementHintsChanged(
  deps: FederationDeps,
  config: FederatedMcpConnectionConfig,
  tool: AdmittedFederatedTool,
): Promise<boolean> {
  const baseline = await deps.readEnablementHints?.({
    connectionId: config.connectionId,
    remoteName: tool.remoteName,
  });
  // Existing connections may predate baseline capture. Keep their ordinary approval policy.
  if (!baseline) return false;
  return canonicalJson({ value: capabilityToolHints(baseline.declaredAnnotations) }) !==
    canonicalJson({ value: capabilityToolHints(tool.declaredAnnotations) });
}

/**
 * G3: the per-call human gate for protected actions and calls previously gated for an unknown effect, with any additional strictness
 * from the host's `hostConfirmation` policy. Write-shaped input names
 * (`WRITE_SHAPED_INPUT_WORDS`) describe required cards without independently requiring one. Returns
 * `null` when the call may proceed — an ordinary action, or an explicit Confirm — and otherwise the
 * model-facing result that replaces the call. One card per call: the card is opened here, inside the
 * call it guards, and closes when answered, so one Confirm authorizes exactly one call.
 *
 * @throws {ToolInputError} `${errorCode}_NO_CONFIRMATION_CHANNEL` when the root wired no confirmer —
 *   nothing is sent.
 * @complexity O(n) in the call arguments plus the wait for the human.
 */
async function askBeforeCall({ ctx, deps, config, tool, args, call, effect, browser, priorUnknownApproval, references, attachmentNames }: {
  ctx: ToolExecutionContext & ToolExecutionOptions;
  deps: FederationDeps;
  config: FederatedMcpConnectionConfig;
  tool: AdmittedFederatedTool;
  args: Readonly<Record<string, unknown>>;
  call: FederatedCallTarget;
  effect: "read" | "spends-money" | undefined;
  browser: boolean;
  priorUnknownApproval: "all" | undefined;
  references: BrowserCompanionReferences | undefined;
  attachmentNames?: readonly string[] | undefined;
}): Promise<Record<string, unknown> | null> {
  const risk = federationApprovalRisk({ config, tool, args, effect, browser, priorUnknownApproval, references,
    settings: await deps.readApprovalCards?.({ principalId: ctx.principal.id }),
    isKnownFreeCall: deps.isKnownFreeCall,
  });
  const changedHints = await enablementHintsChanged(deps, config, tool);
  const confirmation = strongestFederatedConfirmation({
    required: strongestFederatedConfirmation({
      required: risk.confirmation,
      host: minimumConfirmation({ deps, changedHints, batch: !!attachmentNames,
        single: !!config.provisionedByPluginId && args.jiniAttachmentId !== undefined }),
    }),
    host: deps.hostConfirmation?.({ remoteName: tool.remoteName, arguments: args, declaredAnnotations: tool.declaredAnnotations,
      ...referencedControlNames({ toolName: tool.remoteName, args, references }) }) ?? "none",
  });
  if (confirmation === "none") return null;
  if (!deps.confirmCall) {
    throw new ToolInputError(
      { message: `${deps.errorCode}_NO_CONFIRMATION_CHANNEL: ${tool.toolId}: this protected action requires confirmation, ` +
        "and nothing here can ask a person. Nothing was sent." },
    );
  }
  const outcome = await deps.confirmCall({ context: ctx, request: {
    toolId: tool.toolId,
    remoteName: tool.remoteName,
    connectionId: config.connectionId,
    connectionLabel: config.label,
    arguments: args,
    destructive: confirmation === "confirm-destructive",
    // A previous answer cannot authorize another payment or an unreadable nested action.
    // A change from the reviewed capability hints also requires a fresh answer.
    ...(changedHints || freshApprovalRequired(risk, browser || references !== undefined) ? { requiresFreshApproval: true } : {}),
    declaredAnnotations: tool.declaredAnnotations,
    origin: config.origin,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...approvalArgumentDetails({ tool, args, attachmentNames }),
  } });
  if (outcome.confirmed) return recheckAfterApproval({ ctx, deps, config, call });
  return { federated: { connectionId: config.connectionId, tool: tool.remoteName }, ran: false, ...outcome.result };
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
