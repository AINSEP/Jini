/**
 * @module personal-tool-gate
 * Builds the `PersonalToolApprovalPort` an agent adapter asks, from the same card and remembered
 * approval ports federated tools use.
 */
import { classifyToolCallApproval, type PersonalToolApprovalPort, type PersonalToolCall, type PersonalToolContext, type PersonalToolDecision } from "@jini-ai/core";
import type { ReadApprovalCards } from "@jini-ai/core/settings";
import type { FederatedCallConfirmationOutcome, FederatedCallConfirmationRequest } from "../ports.js";
import type { PersonalToolRisk } from "../personal-tool-risk.js";
import { writeShapedInputNames } from "../trust.js";
import { browserCompanionEvidence, isBrowserCompanionTool } from "./browser-companion-evidence.js";
import { createFederatedCallConfirmer } from "./call-confirmation.js";
import type { FederatedCallConfirmerOptions, FederatedCallConfirmerRequired, FederatedConfirmationContext } from "./ports.js";

export interface PersonalToolGateRequired<Context extends FederatedConfirmationContext, Exchanges>
  extends FederatedCallConfirmerRequired<Context, Exchanges> {
  /** The host's execution context for the card: who is asked and in which run. */
  readonly readApprovalCards?: ReadApprovalCards | undefined;
  contextFor(input: { call: PersonalToolCall; context: PersonalToolContext }): Context | Promise<Context>;
}

function confirmationRequest(call: PersonalToolCall, risk: PersonalToolRisk): FederatedCallConfirmationRequest {
  return {
    toolId: `mcp__${call.serverName}__${call.toolName}`,
    remoteName: call.toolName,
    // Prefixed so a remembered approval can never match a connected server of the same name.
    connectionId: `personal:${call.serverName}`,
    connectionLabel: call.browserOrigin ? `${call.serverName} (${call.browserOrigin})` : call.serverName,
    arguments: call.input,
    destructive: risk.confirmation === "confirm-destructive",
    declaredAnnotations: call.annotations,
    origin: undefined,
    // Part of the remembered identity: an approval for one executor action does not cover another.
    description: [call.description ?? "", ...risk.actions, ...(call.browserAction?.actionHints ?? [])].join("\n"),
    inputSchema: call.inputSchema ?? {},
    writeShapedInputs: writeShapedInputNames({ args: call.input }),
  };
}

function refusalText(result: Readonly<Record<string, unknown>>): string {
  const text = [result.message, result.error].find(value => typeof value === "string" && value);
  return `Refused: the call was not approved. ${typeof text === "string" ? text : JSON.stringify(result)}`;
}

const decision = (outcome: FederatedCallConfirmationOutcome): PersonalToolDecision =>
  outcome.confirmed ? { approved: true } : { approved: false, reason: refusalText(outcome.result) };

function requiresFreshApproval(browser: boolean, risk: ReturnType<typeof classifyToolCallApproval>): boolean {
  // A schedule's approval never covers a payment or an unreadable call, so it is not even consulted for one.
  return browser || risk.spends || risk.unreadable || risk.reason === "unknown";
}

function browserPolicy(call: PersonalToolCall) {
  const companion = isBrowserCompanionTool(call.serverName, call.toolName);
  const evidence = companion
    ? browserCompanionEvidence(call.toolName, call.input, call.annotations?.readOnlyHint === true)
    : call.browserAction;
  const browser = companion || call.browserOrigin !== undefined || evidence !== undefined;
  return {
    browser,
    evidence,
    // This protocol applies the destructive hint to every write, including typing and clicks.
    annotations: companion ? undefined : call.annotations,
  };
}

async function approvalRisk(call: PersonalToolCall, context: PersonalToolContext, readApprovalCards: ReadApprovalCards | undefined) {
  const { browser, evidence, annotations } = browserPolicy(call);
  const risk = classifyToolCallApproval({
    toolName: call.toolName, args: call.input, annotations,
    settings: await readApprovalCards?.({ principalId: context.principalId }),
    effect: evidence?.readOnly ? "read" : undefined,
    browser: browser ? { actionHints: evidence?.actionHints } : undefined,
    priorUnknownApproval: browser ? undefined : "executor-depth",
  });
  return { risk, fresh: requiresFreshApproval(browser, risk) };
}

/**
 * Calls that do not spend, post, send or delete are approved without a card. "Allow for this chat"
 * comes from `options.approvals`; a payment, a permanent deletion or an executor input too deep to
 * read is asked every time.
 */
export function createPersonalToolApprovalGate<Context extends FederatedConfirmationContext, Exchanges>(
  required: PersonalToolGateRequired<Context, Exchanges>, options: FederatedCallConfirmerOptions = {},
): PersonalToolApprovalPort {
  const remembering = createFederatedCallConfirmer(required, options);
  const { approvals: _omitted, ...withoutMemory } = options;
  const everyTime = createFederatedCallConfirmer(required, withoutMemory);
  return {
    async approveUnattended(call) {
      const risk = classifyPersonalToolCall({ toolName: call.toolName, args: call.input, annotations: call.annotations });
      // The browser adapter only sends calls to this port when a card is needed.
      if (call.browserOrigin !== undefined || risk.confirmation !== "none") {
        return { approved: false, reason: "Nobody is watching this run. Use this tool from a chat where someone can approve the action." };
      }
      return { approved: true };
    },
    async approve(call, context) {
      const { risk, fresh } = await approvalRisk(call, context, required.readApprovalCards);
      // A schedule's approval is only consulted when a card would otherwise show.
      if (risk.confirmation === "none" || (!fresh && context.preapproved?.())) return { approved: true };
      // Only the adapter knows which site and turn the person approved.
      const confirm = fresh ? everyTime : remembering;
      return decision(await confirm({ context: await required.contextFor({ call, context }), request: confirmationRequest(call, risk) }));
    },
  };
}
