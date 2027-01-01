import { canonicalJson } from "@jini-ai/core/records";
import type { ApprovalCardsSettings } from "@jini-ai/core/settings";
import { classifyToolCallApproval, ToolInputError, type KnownFreeCallPort, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import { capabilityToolHints } from "./enablement-hints.js";
import type { FederationDeps } from "./federation-deps.js";
import type { FederatedCallTarget, FederatedMcpConnectionConfig } from "./ports.js";
import {
  FEDERATED_ENTITY_TYPE, FEDERATED_TOOL_PERMISSION, writeShapedInputNames, federatedToolId,
  refusalForAdmittedToolUnderCurrentGrants, strongestFederatedConfirmation,
  type AdmittedFederatedTool, type FederatedCallConfirmation,
} from "./trust.js";
import { classifyBrowserCompanionCall, isBrowserCompanionTool } from "./approvals/browser-companion-evidence.js";
import { type BrowserCompanionReferences, referencedControlNames } from "./approvals/browser-companion-refs.js";
import { revocationReasonForToolRefusal } from "./approvals/revocation-reason.js";

export const SPENDS_MONEY = 'spends-money' as const;

/**
 * Liveness, revocation and authorization for one call — run before anything is sent, and again
 * after a card is approved, so an approval never substitutes for them.
 * @throws Whatever `assertConnectionUsable`, {@link assertAdmittedGrants} or `permissionGate` throws to refuse.
 * @complexity O(a + w) in the admitted grant lists, plus the injected gates' own I/O.
 */
export async function assertCallAllowed({ ctx, deps, config, call }: {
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

export function companionTool(config: FederatedMcpConnectionConfig, toolName: string): boolean {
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

function transferPolicy(deps: FederationDeps, batch: boolean, single: boolean) {
  if (!batch && !single) return "ordinary";
  return deps.attachmentTransferPolicy ?? (batch ? "confirm" : "ordinary");
}

function singleTransfer(config: FederatedMcpConnectionConfig, args: Readonly<Record<string, unknown>>) {
  return !!config.provisionedByPluginId && args.jiniAttachmentId !== undefined;
}

function minimumConfirmation({ deps, changedHints, batch, single }: {
  deps: FederationDeps; changedHints: boolean; batch: boolean; single: boolean;
}): FederatedCallConfirmation {
  // Hint drift must prompt even when the ordinary policy allows the action directly.
  const hints = changedHints ? deps.changedHintsPolicy ?? "confirm" : "ordinary";
  const transfer = transferPolicy(deps, batch, single);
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
export async function askBeforeCall({ ctx, deps, config, tool, args, call, effect, browser, priorUnknownApproval, references, attachmentNames }: {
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
        single: singleTransfer(config, args) }),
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
