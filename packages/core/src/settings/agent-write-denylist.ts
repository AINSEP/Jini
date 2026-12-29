import { APPROVAL_CARDS_NAMESPACE } from "./approval-cards.js";
import { AGENT_BEHAVIOR_NAMESPACE } from "./agent-behavior.js";

/** One key or an entire namespace governed by a host's agent-write policy. */
export interface AgentSettingWriteRule {
  readonly namespace: string;
  readonly key?: string;
  readonly reason: string;
}

/** Keys that always need the human card, whatever confirmation list a host supplies: the assistant
 * must not turn off its own delete approval without the user. */
export const AGENT_WRITE_LOCKED_CONFIRMATION_SETTINGS: readonly AgentSettingWriteRule[] = [
  // These switches govern their own caller's future approvals, regardless of host overrides.
  { namespace: APPROVAL_CARDS_NAMESPACE, reason: "Approval card settings require a user's confirmation" },
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowDeleteWithoutApproval", reason: "Deleting without an approval card is a user permission" },
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowDeleteWithoutAsking", reason: "Deleting without asking is a user permission" },
];

/** Owner decision 2026-10-01: these keys are writable with a HUMAN confirmation card.
 * Schema validation bounds the value, not which key. Keep that original concern explicit:
 * telemetry must record a human decision; custom instructions modify the assistant itself. */
export const AGENT_WRITE_CONFIRMATION_SETTINGS: readonly AgentSettingWriteRule[] = [
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "askBeforeBrowserPosting", reason: "Browser posting approval is a user permission" },
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowBuiltInTools", reason: "Built-in tool access is a user permission" },
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowDesktopControl", reason: "Desktop control is a user permission" },
  { namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowTerminalTool", reason: "Terminal access is a user permission" },
  { namespace: "core.privacy", reason: "Telemetry consent must record a human decision" },
  { namespace: "core.instructions", key: "custom", reason: "The assistant's own standing instructions are self-modification" },
];

/** No built-in permanent deny under the owner's updated rule. Hosts may add restrictions
 * through extraDeniedSettings; assistant self-configuration belongs in confirmation rules. */
export const AGENT_WRITE_DENIED_SETTINGS: readonly AgentSettingWriteRule[] = [];

/** Returns the first matching namespace/key rule, or undefined; pure, O(r) in fixed rules. */
export function findAgentWriteRule({ rules, target }: { rules: readonly AgentSettingWriteRule[]; target: { namespace: string; key: string } }, _optional: Record<string, never> = {}): AgentSettingWriteRule | undefined {
  return rules.find((rule) => rule.namespace === target.namespace && (rule.key === undefined || rule.key === target.key));
}
