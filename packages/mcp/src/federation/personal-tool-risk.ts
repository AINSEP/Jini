import { classifyToolCallApproval } from "@jini-ai/core";
import type { FederatedCallConfirmation } from "./trust.js";
import type { RemoteToolDescriptorAnnotations } from "./ports.js";

export interface PersonalToolRisk {
  readonly confirmation: FederatedCallConfirmation;
  /** The call moves money. A schedule's earlier approval and a remembered approval never cover it. */
  readonly spends: boolean;
  /** Actions a generic executor's input names that themselves need the card. */
  readonly actions: readonly string[];
  /** A generic executor's input is nested too deeply to read, so no remembered approval covers it. */
  readonly unreadable: boolean;
}

/**
 * Classifies one call to a personal tool. The server's hints are untrusted: `destructiveHint` adds a
 * card, and `readOnlyHint` never removes one a name asks for. A tool with no hints and no such word
 * runs without a card. A generic executor is also judged by the action its input names.
 * @complexity O(n) in the name and argument sizes.
 */
export function classifyPersonalToolCall(
  { toolName, args, annotations }: { toolName: string; args: Readonly<Record<string, unknown>>; annotations?: RemoteToolDescriptorAnnotations | undefined },
): PersonalToolRisk {
  const { confirmation, spends, actions, unreadable } = classifyToolCallApproval({ toolName, args, annotations, connectedTool: true, priorUnknownApproval: "executor-depth" });
  return { confirmation, spends, actions, unreadable };
}
