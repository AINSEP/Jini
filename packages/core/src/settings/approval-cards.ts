import { APPROVAL_CARD_SWITCHES, DEFAULT_APPROVAL_CARDS, type ApprovalCardsSettings } from "../tool-call-approval.js";
export { APPROVAL_CARD_SWITCHES, DEFAULT_APPROVAL_CARDS, type ApprovalCardCategory, type ApprovalCardsSettings } from "../tool-call-approval.js";
import { AGENT_BEHAVIOR_NAMESPACE } from "./agent-behavior.js";
import type { SettingsRepoPort } from "./ports.js";
import { getEffective } from "./settings.js";
import type { SettingScopeContext } from "./types.js";

export const APPROVAL_CARDS_NAMESPACE = "core.approvalCards";

export type ReadApprovalCards = (input: { principalId: string }) => ApprovalCardsSettings | Promise<ApprovalCardsSettings>;

/** Read the user layer used by the chat settings tab. A host without a store uses the same defaults. */
export async function readApprovalCardsSettings({ repo, scopeContext }: {
  repo?: SettingsRepoPort | undefined;
  scopeContext: SettingScopeContext;
}): Promise<ApprovalCardsSettings> {
  if (!repo) return DEFAULT_APPROVAL_CARDS;
  const entries = await Promise.all(APPROVAL_CARD_SWITCHES.map(async ({ key, defaultValue }) => {
    const setting = await getEffective({ deps: { repo }, namespace: APPROVAL_CARDS_NAMESPACE, key, scopeContext });
    return [key, typeof setting?.value === "boolean" ? setting.value : defaultValue] as const;
  }));
  const cards = Object.fromEntries(entries) as ApprovalCardsSettings;
  // "Delete without asking" also covers every card these settings govern.
  const unasked = await getEffective({ deps: { repo }, namespace: AGENT_BEHAVIOR_NAMESPACE, key: "allowDeleteWithoutAsking", scopeContext });
  return unasked?.value === true ? { ...cards, deletion: false } : cards;
}
