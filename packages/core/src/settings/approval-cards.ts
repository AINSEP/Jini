import type { SettingsRepoPort } from "./ports.js";
import { getEffective } from "./settings.js";
import type { SettingScopeContext } from "./types.js";

export const APPROVAL_CARDS_NAMESPACE = "core.approvalCards";

export const APPROVAL_CARD_SWITCHES = [
  { key: "deletion", label: "Delete", defaultValue: true },
  { key: "spending", label: "Pay, buy or move money", defaultValue: true },
  { key: "outbound", label: "Send or post to other people", defaultValue: true },
  { key: "access", label: "Change who has access", defaultValue: true },
  { key: "toolChanges", label: "Other plugin and connected-tool changes", defaultValue: false },
  { key: "browserActions", label: "Other browser actions", defaultValue: false },
] as const;

export type ApprovalCardCategory = typeof APPROVAL_CARD_SWITCHES[number]["key"];
export type ApprovalCardsSettings = Readonly<Record<ApprovalCardCategory, boolean>>;
export type ReadApprovalCards = (input: { principalId: string }) => ApprovalCardsSettings | Promise<ApprovalCardsSettings>;

export const DEFAULT_APPROVAL_CARDS: ApprovalCardsSettings = Object.freeze(Object.fromEntries(
  APPROVAL_CARD_SWITCHES.map(({ key, defaultValue }) => [key, defaultValue]),
) as ApprovalCardsSettings);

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
  return Object.fromEntries(entries) as ApprovalCardsSettings;
}
