/**
 * @module agent-permission-approvals
 * Both approval cards a host offering Agent permissions (Full CLI access) needs, over the
 * confirmation-card port it already has: the personal-tool gate and the native-delete card.
 */
import type { KnownFreeCall, PersonalToolApprovalPort } from "@jini-ai/core";
import type { ReadApprovalCards } from "@jini-ai/core/settings";
import { redactSecrets } from "@jini-ai/core/redaction";
import type {
  DeleteApprovalDecision, DeleteApprovalPort, DeleteApprovalProposal, ResolvedDeleteTarget,
} from "@jini-ai/core/contracts/agents/live-chat-session";
import { defaultFederationMessages, type FederationMessages } from "../messages.js";
import { createPersonalToolApprovalGate } from "./personal-tool-gate.js";
import type {
  FederatedCallConfirmerOptions, FederatedConfirmationContext, FederatedConfirmationSpec, FederatedHumanConfirmPort,
} from "./ports.js";

export interface DeleteCardCopy {
  readonly title: string;
  readonly description: string;
  readonly warning: string;
  readonly confirmLabel: string;
}

export interface AgentPermissionApprovalsRequired<Context extends FederatedConfirmationContext, Exchanges> {
  readonly humanConfirm: FederatedHumanConfirmPort<Context, Exchanges>;
  readonly surfaceExchanges: Exchanges;
  /** Who is asked, for the executor run `runId`. Withdraw the card when `signal` aborts. */
  contextFor(input: { runId: string; signal: AbortSignal }): Context | Promise<Context>;
}

export interface AgentPermissionApprovalsOptions extends FederatedCallConfirmerOptions {
  readonly messages?: FederationMessages;
  readonly fingerprintDomain?: string;
  readonly errorCode?: string;
  readonly readApprovalCards?: ReadApprovalCards;
  readonly deleteCopy?: Partial<DeleteCardCopy>;
  /** Passed to the personal-tool gate; native deletes are not affected. */
  readonly isKnownFreeCall?: KnownFreeCall | undefined;
}

export interface AgentPermissionApprovals {
  readonly personalToolApproval: PersonalToolApprovalPort;
  readonly nativeDeleteApproval: DeleteApprovalPort;
}

const DELETE_COPY: DeleteCardCopy = {
  title: "Delete from this computer?",
  description: "The agent wants to delete what is listed below.",
  warning: "This cannot be undone.",
  confirmLabel: "Delete",
};

const KIND_LABELS: Readonly<Record<ResolvedDeleteTarget["kind"], string>> =
  { file: "File", dir: "Folder", symlink: "Link", missing: "Missing path" };

function targetRow(target: ResolvedDeleteTarget): FederatedConfirmationSpec["details"][number] {
  const path = target.linkTarget ? `${target.realPath} -> ${target.linkTarget}` : target.realPath;
  return { label: KIND_LABELS[target.kind], value: path, format: "code" };
}

function proposalRows(proposal: DeleteApprovalProposal): FederatedConfirmationSpec["details"] {
  if (proposal.mode === "targets") return proposal.targets.map(targetRow);
  // All three are free text from the agent's CLI, so each is masked the same way.
  const shown = (text: string): string => redactSecrets({ input: text }, { redactPii: false });
  return [{ label: "Command", value: shown(proposal.command), format: "code" }, { label: "Folder", value: shown(proposal.cwd) },
    { label: "Why the files are not listed", value: shown(proposal.reason) }];
}

function refused(result: Readonly<Record<string, unknown>>): DeleteApprovalDecision {
  const text = [result.message, result.error].find(value => typeof value === "string" && value);
  return {
    approved: false,
    reason: typeof text === "string" ? text : `The delete was not approved. ${JSON.stringify(result)}`,
    ...(result.expired === true ? { expired: true } : {}),
  };
}

/**
 * The approval ports for `createAgentExecutor`; spread the result into its options and both cards
 * are on. Personal tools that spend, post, send or delete ask through the same gate federated tools
 * use. Every native delete asks again: it offers no "allow for this chat" or "always allow".
 * A launch whose CLI cannot ask still reports `personal_tool_approval_unsupported`; no port changes that.
 * A scheduled or background run passes `approvals: 'unattended'` to `run()`, so it does not wait on a
 * card nobody sees. To give only some runs these cards, pass the result as that run's `approvals`.
 * @example createAgentExecutor(required, { ...createAgentPermissionApprovals({ humanConfirm, surfaceExchanges, contextFor }) })
 */
export function createAgentPermissionApprovals<Context extends FederatedConfirmationContext, Exchanges>(
  required: AgentPermissionApprovalsRequired<Context, Exchanges>, options: AgentPermissionApprovalsOptions = {},
): AgentPermissionApprovals {
  const { messages = defaultFederationMessages, fingerprintDomain = "jini-agent-permissions",
    errorCode = "AGENT_PERMISSION", deleteCopy, readApprovalCards, isKnownFreeCall, ...confirmerOptions } = options;
  const { humanConfirm, surfaceExchanges } = required;
  const copy = { ...DELETE_COPY, ...deleteCopy };
  return {
    personalToolApproval: createPersonalToolApprovalGate<Context, Exchanges>({
      messages, fingerprintDomain, errorCode, surfaceExchanges, humanConfirm, readApprovalCards, isKnownFreeCall,
      contextFor: ({ context }) => required.contextFor({ runId: context.turnId, signal: context.signal }),
    }, confirmerOptions),
    nativeDeleteApproval: {
      async requestApproval(proposal, { turnId, signal }) {
        // The executor's turn id is its run id.
        const context = await required.contextFor({ runId: turnId, signal });
        if (signal.aborted) return { approved: false, reason: "The turn ended before the delete was approved." };
        const outcome = await humanConfirm.ask({ context, surfaceExchanges, spec: {
          toolId: "native__delete", errorCode, title: copy.title, description: copy.description,
          details: proposalRows(proposal), warning: copy.warning, danger: true, confirmLabel: copy.confirmLabel,
        } });
        return outcome.confirmed ? { approved: true } : refused(outcome.result);
      },
    },
  };
}
