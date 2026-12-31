import type { ChatPersonalCliToolsPort } from './PersonalCliToolsSwitch.hooks.js';
import { useId, useState } from 'react';
import { APPROVAL_CARD_SWITCHES, type ApprovalCardCategory, type ApprovalCardsSettings } from '@jini-ai/core/settings';
import { agentSubHandle } from '@jini-ai/core/agent-handles';
import { HISTORY_COMPACTION_INFO } from '../../core/history-compaction.js';

/** Structural display port: hosts pass the very same actions used by their quick settings menu. */
export interface ChatSettingsSection {
  /** One-line explanation for a whole radio group; falls back to its first item's hint. */
  key: string; label?: string; description?: string;
  /** One help tip beside a radio group's legend, e.g. a bulleted line per option, in place of one per option. */
  tooltip?: string;
  items: readonly {
    /** 'menuitemradio' is one choice of a group, 'menuitem' is a button that runs `onSelect` (opening
     * another view, say); anything else is a switch. */
    key: string; label: string; role?: string; checked?: boolean; hint?: string;
    /** Makes the control addressable to agents under this handle; absent publishes nothing. */
    handle?: string;
    /** Set on a button whose `onSelect` opens a dialog. */
    hasPopup?: 'dialog';
    /** Interactive help for a switch row. Radio options share their section's `tooltip` instead. */
    tooltip?: string;
    disabled?: boolean; onSelect?: () => void;
  }[];
}
export interface ChatPermissionsPort {
  retry?: () => Promise<void>;
  enabled: boolean; canEdit: boolean; busy?: boolean; error?: string | null; unavailableReason?: string;
  capabilities: readonly {
    key: string; label: string; description: string; enabled: boolean;
    /** The tab the row shows in; absent means Agent permissions. The "Full CLI access" switch speaks
     * for the rows below it, so leave a row moved elsewhere out of what that switch changes.
     * The built-in subagents capability is an exception: it stays under Full CLI access in Agent behavior,
     * unless the host passes `multipleAgents` or `keepSubagentsRow`. */
    tab?: ChatSettingsTab;
  }[];
  onChange(input: { key?: string; enabled: boolean }): void;
  personalCliTools?: ChatPersonalCliToolsPort;
}
/**
 * The chat's "Always on" setting: the agent stays up between messages, keeps its folder and peer
 * address, and sleeps when idle. `locked` means the host turned it off for every chat.
 */
export interface ChatAlwaysOnPort {
  on: boolean; locked?: boolean; busy?: boolean; error?: string | null;
  onChange(input: { on: boolean }): void;
}
/**
 * The "Stop AI chat when you exit chat assistant" switch, off unless `on` is true. The host saves the
 * value and, when it is on, calls `ChatPaneComposerHandle.stopRun()` as its chat assistant closes.
 */
export interface ChatStopOnExitPort {
  on?: boolean; busy?: boolean; error?: string | null;
  onChange(input: { on: boolean }): void;
}
/**
 * The "Use multiple agents" switch. The host saves the value and applies it to the next run with
 * `resolveMultipleAgents` (`@jini-ai/agent-runtime`), which turns the saved choice into the run's
 * subagent permission and the instruction to use it. Hosts that already supply the subagents
 * permission row use that same permission for the switch.
 * That holds while this port is absent: a passed port is the switch, and the row stays the host's.
 */
export interface ChatMultipleAgentsPort {
  on: boolean; busy?: boolean; error?: string | null;
  onChange(input: { on: boolean }): void;
}
/**
 * The host's chat history compaction setting (`createChatMaintenanceForKernel`'s
 * `historyCompaction`, on by default). The switch's info tip carries `HISTORY_COMPACTION_INFO`.
 */
export interface ChatHistoryCompactionPort {
  on: boolean; busy?: boolean; error?: string | null;
  onChange(input: { on: boolean }): void;
}
/** The host saves this per chat and applies it from that chat's next message. */
export interface ChatMemoryPort {
  on: boolean; busy?: boolean; error?: string | null;
  onChange(input: { on: boolean }): void;
}

/** A host-owned switch bound to a registered boolean setting. */
export interface ChatSettingsHostSwitch {
  key: string;
  label: string;
  help?: string;
  defaultValue: boolean;
  /** The saved value, or undefined when the registered default applies. */
  value?: boolean | undefined;
  disabled?: boolean;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  onChange(input: { value: boolean }): void;
}

/** User-scoped settings ledger binding for the built-in Approval cards tab. */
export interface ChatApprovalCardsPort {
  values: Partial<ApprovalCardsSettings>;
  busy?: boolean;
  error?: string | null;
  onChange(input: { key: ApprovalCardCategory; value: boolean }): void;
}

/** A host-owned tab. Use a unique id outside display, permissions and behavior, or the Approval cards tab. */
export interface ChatSettingsHostTab {
  id: string;
  label: string;
  switches: readonly ChatSettingsHostSwitch[];
}

/** The chat settings dialog's tabs. A host can add more to these built-in ones. */
export type ChatSettingsTab = 'display' | 'permissions' | 'behavior' | 'approval-cards';
const TAB_LABELS: Record<ChatSettingsTab, string> = { display: 'Display', permissions: 'Agent permissions', behavior: 'Agent behavior', 'approval-cards': 'Approval cards' };

/** Modal visibility only; display and permission state remain owned by the injected ports. */
export function useChatSettingsDialog(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const [open, setOpen] = useState(false);
  return { open, show: (_input: Record<string, never> = {}) => setOpen(true), close: (_input: Record<string, never> = {}) => setOpen(false) };
}

/** Bind existing menu actions and a host permission port without local preference copies.
 * The active tab is the only local state: it is view navigation, not a setting.
 * @complexity O(d + c) for the bounded display rows and host capabilities; no I/O here.
 */
export function useChatSettingsView(required: {
  hostTabs?: readonly ChatSettingsHostTab[];
  approvalCards?: ChatApprovalCardsPort;
  displaySections: readonly ChatSettingsSection[]; permissions: ChatPermissionsPort; t?: (key: string) => string;
  alwaysOn?: ChatAlwaysOnPort | undefined;
  multipleAgents?: ChatMultipleAgentsPort | undefined;
  keepSubagentsRow?: boolean | undefined;
  historyCompaction?: ChatHistoryCompactionPort | undefined;
  stopOnExit?: ChatStopOnExitPort | undefined;
  memory?: ChatMemoryPort | undefined;
  agentHandle?: string | undefined;
}, _optional: Record<string, never> = {}) {
  const t = required.t ?? ((key: string) => key), permissions = required.permissions;
  const id = useId();
  const [tab, setTab] = useState('display');
  const disabled = !permissions.canEdit || !!permissions.busy;
  const alwaysOn = alwaysOnView({ port: required.alwaysOn, t, descriptionId: `${id}-always-on` });
  const multipleAgents = multipleAgentsView({ port: required.multipleAgents, t, descriptionId: `${id}-multiple-agents` });
  // A port the host passed wins over the row; `keepSubagentsRow` declines the row's conversion outright.
  const adoptSubagents = !required.multipleAgents && !required.keepSubagentsRow;
  const historyCompaction = historyCompactionView({ port: required.historyCompaction, t, descriptionId: `${id}-history-compaction` });
  const stopOnExit = stopOnExitView({ port: required.stopOnExit, t, descriptionId: `${id}-stop-on-exit` });
  const memory = memoryView({ port: required.memory, t, descriptionId: `${id}-memory` });
  const capabilities = permissions.capabilities.map(item => capabilityRow({ item, permissions, disabled, t, id, adoptSubagents }));
  const behaviorRow = capabilities.some(item => item.tab === 'behavior');
  const hostTabs = uniqueHostTabs(required.hostTabs ?? []);
  const approvalCards = approvalCardRows(required.approvalCards, t);
  const tabs = settingsTabs({ behavior: [alwaysOn, multipleAgents, historyCompaction, stopOnExit, memory, behaviorRow].some(Boolean),
    approval: !!required.approvalCards, hostTabs, t, base: required.agentHandle });
  return { t, permissions, agentHandle: required.agentHandle,
    ...selectedSettingsTab({ tab, tabs, hostTabs, approvalCards }), tabs,
    setTab: (next: string) => setTab(tabs.find(entry => entry.id === next)?.id ?? 'display'),
    display: required.displaySections.map(section => ({ ...section,
      radio: section.items[0]?.role === 'menuitemradio',
      name: `${id}-${section.key}`,
      // Radio rows share one line explaining the whole choice, so it sits under the group label.
      hint: section.items[0]?.role === 'menuitemradio' ? section.description ?? section.items[0]?.hint : undefined,
      hintId: `${id}-${section.key}`, labelId: `${id}-${section.key}-label`, tooltipId: `${id}-${section.key}-tooltip`,
      items: section.items.map(item => ({ ...item, hintId: `${id}-${section.key}-${item.key}`,
        change: () => { if (!item.disabled) item.onSelect?.(); } })),
    })),
    master: { label: t('Full CLI access'), checked: permissions.enabled, disabled, descriptionId: `${id}-master`,
      description: t('Turn every capability below on or off at once.'),
      onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) permissions.onChange({ enabled: checked }); } },
    alwaysOn,
    multipleAgents,
    stopOnExit,
    memory,
    historyCompaction,
    capabilities,
  };
}

function capabilityRow({ item, permissions, disabled, t, id, adoptSubagents }: {
  item: ChatPermissionsPort['capabilities'][number];
  permissions: ChatPermissionsPort;
  disabled: boolean;
  t: (key: string) => string;
  id: string;
  adoptSubagents: boolean;
}) {
  const subagents = adoptSubagents && item.key === 'subagents';
  return {
    ...item,
    tab: subagents ? 'behavior' as const : item.tab ?? 'permissions',
    descriptionId: `${id}-${item.key}`,
    tooltip: subagents ? t('When this is on, the main agent can use subagents for work.') : undefined,
    control: {
      label: subagents ? t('Use multiple agents') : item.label,
      checked: item.enabled,
      disabled,
      onCheckedChange: ({ checked }: { checked: boolean }) => {
        if (!disabled) permissions.onChange({ key: item.key, enabled: checked });
      },
    },
  };
}

/** Falls back to Display when the selected tab's last row went away. */
function selectedSettingsTab({ tab, tabs, hostTabs, approvalCards }: {
  tab: string; tabs: readonly { id: string }[]; hostTabs: readonly ChatSettingsHostTab[]; approvalCards: readonly ChatSettingsHostSwitch[];
}) {
  const active = tabs.find(entry => entry.id === tab)?.id ?? 'display';
  const hostTab = hostTabs.find(entry => entry.id === active);
  return {
    tab: active, tabLabel: hostTab?.label ?? TAB_LABELS[active as ChatSettingsTab],
    hostTabLabel: hostTab?.label, hostSwitches: active === "approval-cards" ? approvalCards : hostTab?.switches ?? [],
  };
}

function uniqueHostTabs(tabs: readonly ChatSettingsHostTab[]) {
  // Reserve even the hidden built-in tab so it can appear when its first row is enabled.
  const seen = new Set(Object.keys(TAB_LABELS));
  return tabs.filter(({ id }) => {
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The behavior tab shows only when it has a row.
 * Before Approval cards the rule was the same, so a host that offers none sees two tabs.
 * The third tab now displays the approval defaults in that case.
 *
 * Later: Approval cards shows only when the host connects a store, because without one its switches
 * could not be changed. A host with neither row nor store sees two tabs again.
 */
function settingsTabs({ behavior, approval, hostTabs, t, base }: {
  behavior: boolean; approval: boolean; hostTabs: readonly ChatSettingsHostTab[]; t: (key: string) => string; base: string | undefined;
}) {
  const ids: ChatSettingsTab[] = ['display', 'permissions'];
  if (behavior) ids.push('behavior');
  if (approval) ids.push('approval-cards');
  return [...ids.map(id => ({ id, label: t(TAB_LABELS[id]) })), ...hostTabs.map(({ id, label }) => ({ id, label }))]
    .map(tab => ({ ...tab, ...(base ? { handle: agentSubHandle({ base, action: `tab-${tab.id}` }) } : {}) }));
}

function approvalCardRows(port: ChatApprovalCardsPort | undefined, t: (key: string) => string): ChatSettingsHostSwitch[] {
  return APPROVAL_CARD_SWITCHES.map(({ key, label, defaultValue }, index) => ({
    key, label: t(label), defaultValue, value: port?.values[key],
    // With no port the tab is not listed, so these rows are never drawn.
    disabled: !port, busy: port?.busy, error: index === 0 ? port?.error : undefined,
    onChange: ({ value }) => port?.onChange({ key, value }),
  }));
}

/** The Always on switch, absent when the host offers no port. A host lock shows it off and disabled. */
function alwaysOnView({ port, t, descriptionId }: { port: ChatAlwaysOnPort | undefined; t: (key: string) => string; descriptionId: string }) {
  if (!port) return undefined;
  const disabled = !!port.locked || !!port.busy;
  return { label: t('Always on'), checked: port.on && !port.locked, disabled, descriptionId,
    description: port.locked ? t('Your host has turned Always on off for every chat.')
      : t('Keeps the agent ready between messages, in the same folder and at the same peer address, so other agent sessions on this computer can message this chat. A peer can read whatever this chat sends it. The agent sleeps when idle and wakes on your next message.'),
    busy: !!port.busy, error: port.error ?? null,
    onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) port.onChange({ on: checked }); } };
}

/** The stop-on-exit switch, absent when the host offers no port; disabled while saving. */
function stopOnExitView({ port, t, descriptionId }: { port: ChatStopOnExitPort | undefined; t: (key: string) => string; descriptionId: string }) {
  if (!port) return undefined;
  const disabled = !!port.busy;
  return { label: t('Stop the AI when I close the chat'), checked: !!port.on, disabled, descriptionId,
    description: t('Stops the current reply when you close the chat assistant.'), error: port.error ?? null,
    onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) port.onChange({ on: checked }); } };
}

/** The multiple agents switch, absent when the host offers no port; its explanation is an info tip. */
function multipleAgentsView({ port, t, descriptionId }: {
  port: ChatMultipleAgentsPort | undefined; t: (key: string) => string; descriptionId: string;
}) {
  if (!port) return undefined;
  const disabled = !!port.busy;
  return { label: t('Use multiple agents'), checked: port.on, disabled, descriptionId,
    tooltip: t('When this is on, the main agent can use subagents for work.'), error: port.error ?? null,
    onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) port.onChange({ on: checked }); } };
}

/** The history compaction switch, absent when the host offers no port; disabled while saving. */
function historyCompactionView({ port, t, descriptionId }: { port: ChatHistoryCompactionPort | undefined; t: (key: string) => string; descriptionId: string }) {
  if (!port) return undefined;
  const disabled = !!port.busy;
  return { legend: t('Chat history'), label: t('Compact chat history'), checked: port.on, disabled, descriptionId,
    description: t('Shrinks the saved history of finished chats. Chats that are still running are never touched.'),
    tooltip: t(HISTORY_COMPACTION_INFO), busy: !!port.busy, saving: t('Saving…'), error: port.error ?? null,
    onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) port.onChange({ on: checked }); } };
}

function memoryView({ port, t, descriptionId }: { port: ChatMemoryPort | undefined; t: (key: string) => string; descriptionId: string }) {
  if (!port) return undefined;
  const disabled = !!port.busy;
  return { label: t('Use memory'), checked: port.on, disabled, descriptionId,
    description: t('Applies to the next message in this chat.'),
    busyLabel: disabled ? t('Saving…') : undefined, error: port.error ?? null,
    onCheckedChange: ({ checked }: { checked: boolean }) => { if (!disabled) port.onChange({ on: checked }); } };
}
