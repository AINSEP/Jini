import { usePersonalCliToolsSetting } from './PersonalCliToolsSwitch.hooks.js';
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { TabBar } from '@jini-ai/ui/tab-strip';
import { agentHandleProps, agentHandleSegment, agentSubHandle } from '@jini-ai/core/agent-handles';
import { closeLightboxDialog, InfoTip, openLightboxDialog } from '@jini-ai/ui/admin-widgets';
import { useChatSettingsView, type ChatAlwaysOnPort, type ChatApprovalCardsPort, type ChatHistoryCompactionPort, type ChatMemoryPort, type ChatMultipleAgentsPort, type ChatPermissionsPort, type ChatSettingsSection, type ChatSettingsHostTab, type ChatSettingsHostSwitch, type ChatStopOnExitPort } from './ChatSettingsDialog.hooks.js';
import { ChatSettingsSegmented } from './ChatSettingsSegmented.js';

/** One switch row, with optional inline description and help beside the control and label.
 * The help trigger stays outside the label so tapping it never toggles the switch.
 * Earlier (owner) ⓘ tips floated away from their icon, so this row showed visible text only; on 2026-10-18 the owner approved per-option ⓘ help, which InfoTip now anchors to the icon.
 * Later that day radio groups moved to one ⓘ beside their legend; a switch keeps its own, which now
 * sits right after its label like the legend's (owner, 2026-10-21) instead of at the row's far edge. */
function SettingSwitch(required: {
  label: string; checked: boolean; disabled?: boolean | undefined; onChange: (checked: boolean) => void;
  description?: string | undefined; descriptionId: string; className?: string | undefined;
  tooltip?: string | undefined;
  handle?: string | undefined;
}) {
  const inputId = useId();
  return <div className={['jini-chat-settings-row', required.className].filter(Boolean).join(' ')}>
    <input id={inputId} type="checkbox" role="switch" className="jini-checkbox jini-chat-settings-switch"
      checked={required.checked} disabled={required.disabled}
      aria-describedby={[required.description ? required.descriptionId : '', required.tooltip ? `${required.descriptionId}-tooltip` : ''].filter(Boolean).join(' ') || undefined}
      onChange={event => required.onChange(event.currentTarget.checked)}
      {...agentHandleProps({}, { base: required.handle, role: 'checkbox', label: required.label })} />
    <div className="jini-chat-settings-text">
      <span className="jini-chat-settings-label-row">
        <label htmlFor={inputId} className="jini-chat-settings-label">{required.label}</label>
        {required.tooltip && <InfoTip label={required.tooltip} descriptionId={`${required.descriptionId}-tooltip`} />}
      </span>
      {required.description && <p id={required.descriptionId} className="jini-chat-settings-description">{required.description}</p>}
    </div>
  </div>;
}

/** Advanced chat settings; the host supplies display actions, capabilities and persistence.
 * Native dialog semantics own modal focus containment; closing restores the opener.
 * Header and tabs stay fixed while only the active panel scrolls.
 */
export function ChatSettingsDialog({ useChatSettingsViewHook = useChatSettingsView, ...required }: {
  useChatSettingsViewHook?: typeof useChatSettingsView;
  open: boolean; onClose: () => void; displaySections: readonly ChatSettingsSection[];
  permissions: ChatPermissionsPort; t?: (key: string) => string;
  /** Additional tabs backed by the host’s settings store. */
  hostTabs?: readonly ChatSettingsHostTab[];
  /** User-scoped ledger values. Without a store the tab shows the effective defaults.
   *
   * Later: its switches could not be changed there, so without a store the tab is now hidden. */
  approvalCards?: ChatApprovalCardsPort;
  /** Request port for the local daemon preference if the host does not supply a settings port. */
  personalCliToolsFetch?: typeof globalThis.fetch;
  /** The chat's Always on setting; absent hides the switch (hosts without live chats). */
  alwaysOn?: ChatAlwaysOnPort;
  /** "Use multiple agents" under Agent behavior, with an info tip; absent hides the switch (agents without subagents). */
  multipleAgents?: ChatMultipleAgentsPort;
  /** Shows a `subagents` permission row as the host wrote it, instead of as "Use multiple agents". */
  keepSubagentsRow?: boolean;
  /** The host's history compaction setting; absent hides the switch. Its info tip carries `HISTORY_COMPACTION_INFO`. */
  historyCompaction?: ChatHistoryCompactionPort;
  // The stop-on-close label now reads "Stop the AI when I close the chat."

  /** "Stop AI chat when you exit chat assistant" under Agent behavior; absent hides the switch. */
  stopOnExit?: ChatStopOnExitPort;
  memory?: ChatMemoryPort;
  /** A host control after the display groups (the dock's chat cleanup); absent shows nothing extra. */
  displayExtra?: ReactNode;
  /** Base handle that makes the dialog's tabs addressable to agents, as `<base>-tab-<id>`. */
  agentHandle?: string;
}) {
  const vm = useChatSettingsViewHook(required);
  const dialogRef = useRef<HTMLDialogElement>(null), closeRef = useRef<HTMLButtonElement>(null), titleId = useId();
  const openerRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !required.open) return undefined;
    openerRef.current = document.activeElement;
    openLightboxDialog(dialog);
    closeRef.current?.focus({ preventScroll: true });
    dialog.scrollTop = 0;
    return () => closeLightboxDialog(dialog);
  }, [required.open]);
  // Return focus to the opener from a passive cleanup: React's commit-time focus restore runs after
  // layout cleanups and would pull focus straight back to the closing dialog's × button.
  useEffect(() => {
    if (!required.open) return undefined;
    return () => {
      const opener = openerRef.current;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [required.open]);
  // Its own tip bounds: hosts mount this inside a narrow dock marked `data-jini-tip-bounds`, which
  // pushed the ⓘ bubbles of options outside the dock across the dialog, away from their icon.
  return <dialog ref={dialogRef} aria-labelledby={titleId} aria-modal="true" tabIndex={-1} data-jini-tip-bounds=""
    className="jini-dialog jini-chat-settings-dialog"
    onCancel={event => { event.preventDefault(); required.onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const { clientX: x, clientY: y } = event, box = event.currentTarget.getBoundingClientRect();
      const horizontalOutside = x < box.left || x > box.right;
      const verticalOutside = y < box.top || y > box.bottom;
      if ((x === 0 && y === 0) || horizontalOutside || verticalOutside) required.onClose();
    }}>
    <ChatSettingsBody open={required.open} personalCliToolsFetch={required.personalCliToolsFetch} vm={vm} titleId={titleId} closeRef={closeRef} onClose={required.onClose} displayExtra={required.displayExtra} />
  </dialog>;
}

function renderDisplaySection(section: ReturnType<typeof useChatSettingsView>["display"][number]) {
  if (section.radio) return (
    // One ⓘ for the whole choice, beside the legend (owner, 2026-10-18), not one per option. The
    // fieldset is named by the label span alone, so the tip's text never joins the group's name.
    <fieldset key={section.key} className="jini-chat-settings-group" aria-labelledby={section.label ? section.labelId : undefined}
      aria-describedby={[section.hint ? section.hintId : '', section.tooltip ? section.tooltipId : ''].filter(Boolean).join(' ') || undefined}>
      {section.label && <legend className="jini-chat-settings-legend">
        <span id={section.labelId}>{section.label}</span>
        {section.tooltip && <InfoTip label={section.tooltip} descriptionId={section.tooltipId} />}
      </legend>}
      {section.hint && <p id={section.hintId} className="jini-chat-settings-description jini-chat-settings-description--group">{section.hint}</p>}
      <ChatSettingsSegmented name={section.name} items={section.items} />
    </fieldset>
  );
  return <fieldset key={section.key} className="jini-chat-settings-group">
    {section.label && <legend className="jini-chat-settings-legend">{section.label}</legend>}
    {section.items.map(renderDisplayItem)}
  </fieldset>;
}

function renderDisplayItem(item: ReturnType<typeof useChatSettingsView>["display"][number]["items"][number]) {
  if (item.role === 'menuitem') return <SettingAction key={item.key} item={item} />;
  return <SettingSwitch key={item.key} label={item.label} checked={!!item.checked} handle={item.handle}
    disabled={item.disabled} onChange={item.change} description={item.hint} descriptionId={item.hintId} tooltip={item.tooltip} />;
}

/** A display row that does something instead of holding a value. */
function SettingAction({ item }: { item: ReturnType<typeof useChatSettingsView>["display"][number]["items"][number] }) {
  return <div className="jini-chat-settings-row">
    <button type="button" className="jini-chat-settings-action" disabled={item.disabled} onClick={item.change}
      aria-haspopup={item.hasPopup} aria-describedby={item.hint ? item.hintId : undefined}
      {...agentHandleProps({}, { base: item.handle, role: 'button', label: item.label })}>{item.label}</button>
    {item.hint && <p id={item.hintId} className="jini-chat-settings-description">{item.hint}</p>}
  </div>;
}

/** The history compaction group: a switch with the warning in its info tip. */
function renderHistoryCompaction(view: NonNullable<ReturnType<typeof useChatSettingsView>['historyCompaction']>, handle: string | undefined) {
  return <fieldset className="jini-chat-settings-group">
    <legend className="jini-chat-settings-legend">{view.legend}</legend>
    <SettingSwitch handle={handle} label={view.label} checked={view.checked} disabled={view.disabled}
      onChange={checked => view.onCheckedChange({ checked })}
      description={view.description} descriptionId={view.descriptionId} tooltip={view.tooltip} />
    {view.busy && <p role="status" className="jini-chat-settings-note">{view.saving}</p>}
    {view.error && <p role="alert" className="jini-chat-settings-error">{view.error}</p>}
  </fieldset>;
}

function renderPermissions(vm: ReturnType<typeof useChatSettingsView>, open: boolean, personalCliToolsFetch: typeof globalThis.fetch | undefined) {
  return <>
    <p className="jini-chat-settings-note">{vm.t('Permission changes apply to the next run.')}</p>
    {vm.permissions.unavailableReason && <p className="jini-chat-settings-note">{vm.t(vm.permissions.unavailableReason)}</p>}
    <SettingSwitch className="jini-chat-settings-row--master" label={vm.master.label} checked={vm.master.checked}
      disabled={vm.master.disabled} onChange={checked => vm.master.onCheckedChange({ checked })}
      description={vm.master.description} descriptionId={vm.master.descriptionId} />
    <div className="jini-chat-settings-capabilities">
      {capabilityRows(vm, 'permissions').map(item => renderCapability(item))}
    </div>
    {vm.permissions.busy && <p role="status" className="jini-chat-settings-note">{vm.t('Saving…')}</p>}
    {vm.permissions.error && <p role="alert" className="jini-chat-settings-error">{vm.permissions.error}</p>}
    <PersonalCliToolsSwitch open={open} vm={vm} fetch={personalCliToolsFetch} />
  </>;
}

function capabilityRows(vm: ReturnType<typeof useChatSettingsView>, tab: ReturnType<typeof useChatSettingsView>['tab']) {
  return vm.capabilities.filter(item => item.tab === tab);
}

function renderCapability(item: ReturnType<typeof useChatSettingsView>['capabilities'][number], handle?: string) {
  return <SettingSwitch key={item.key} handle={handle} label={item.control.label} checked={item.control.checked}
    disabled={item.control.disabled} onChange={checked => item.control.onCheckedChange({ checked })}
    description={item.description} descriptionId={item.descriptionId} tooltip={item.tooltip} />;
}

/** Host rows moved out of Agent permissions, with the permission port's status so a failed save
 * shows beside the switch that was pressed. */
function renderMovedRows(vm: ReturnType<typeof useChatSettingsView>) {
  const rows = capabilityRows(vm, vm.tab);
  if (rows.length === 0) return null;
  const { unavailableReason, busy, error } = vm.permissions;
  const base = vm.tab === 'behavior' ? vm.agentHandle : undefined;
  return <>
    {unavailableReason && <p className="jini-chat-settings-note">{vm.t(unavailableReason)}</p>}
    {rows.map(item => renderCapability(item, base
      ? agentSubHandle({ base, action: `behavior-capability-${agentHandleSegment({ value: item.key })}` })
      : undefined))}
    {busy && <p role="status" className="jini-chat-settings-note">{vm.t('Saving…')}</p>}
    {error && <p role="alert" className="jini-chat-settings-error">{error}</p>}
  </>;
}

/** How the agent lives between and after messages. */
function renderBehavior(vm: ReturnType<typeof useChatSettingsView>) {
  // Behavior switches use a separate namespace under the dialog handle.
  const base = vm.agentHandle;
  const handle = (id: string) => base ? agentSubHandle({ base, action: `behavior-${id}` }) : undefined;
  return <>
    <div className="jini-chat-settings-behavior">
      {vm.alwaysOn && renderPortSwitch(vm.alwaysOn, handle('always-on'))}
      {vm.multipleAgents && renderPortSwitch(vm.multipleAgents, handle('multiple-agents'))}
      {vm.stopOnExit && renderPortSwitch(vm.stopOnExit, handle('stop-on-close'))}
      {vm.memory && renderPortSwitch(vm.memory)}
      {renderMovedRows(vm)}
    </div>
    {vm.historyCompaction && renderHistoryCompaction(vm.historyCompaction, handle('compact-history'))}
  </>;
}

/** A host setting saved through its own port, with that port's save error under it. */
function renderPortSwitch(view: {
  label: string; checked: boolean; disabled: boolean; descriptionId: string; error: string | null;
  description?: string | undefined; tooltip?: string; busyLabel?: string | undefined; onCheckedChange: (input: { checked: boolean }) => void;
}, handle?: string) {
  return <div>
    <SettingSwitch handle={handle} label={view.label} checked={view.checked} disabled={view.disabled}
      onChange={checked => view.onCheckedChange({ checked })}
      description={view.description} descriptionId={view.descriptionId} tooltip={view.tooltip} />
    {view.busyLabel && <p role="status" className="jini-chat-settings-note">{view.busyLabel}</p>}
    {view.error && <p role="alert" className="jini-chat-settings-error">{view.error}</p>}
  </div>;
}

function PersonalCliToolsSwitch({ open, vm, fetch, usePersonalCliToolsSettingHook = usePersonalCliToolsSetting }: {
  open: boolean; vm: ReturnType<typeof useChatSettingsView>; fetch: typeof globalThis.fetch | undefined;
  usePersonalCliToolsSettingHook?: typeof usePersonalCliToolsSetting;
}) {
  const descriptionId = useId();
  const setting = usePersonalCliToolsSettingHook({ open, port: vm.permissions.personalCliTools, fetch });
  // Some embedded hosts do not expose this preference.
  if (!setting) return null;
  return <div className="jini-chat-settings-always-on">
    <SettingSwitch label={vm.t('Use personal settings')} checked={setting.enabled}
      disabled={!vm.permissions.canEdit || setting.busy} descriptionId={descriptionId}
      tooltip={vm.t('Lets the AI use your own Claude/Codex tools, settings and memory, including tools outside the app’s approval cards.')}
      onChange={enabled => setting.onChange({ enabled })} />
    {setting.error && <p role="alert" className="jini-chat-settings-error">{setting.error}</p>}
  </div>;
}

function ChatSettingsBody({ open, personalCliToolsFetch, vm, titleId, closeRef, onClose, displayExtra }: {
  open: boolean; personalCliToolsFetch: typeof globalThis.fetch | undefined;
  vm: ReturnType<typeof useChatSettingsView>; titleId: string; closeRef: React.RefObject<HTMLButtonElement | null>; onClose: () => void;
  displayExtra: ReactNode;
}) {
  return <>
    <header className="jini-chat-settings-header">
      <h2 id={titleId} className="jini-dialog-title">{vm.t('Chat settings')}</h2>
      <button ref={closeRef} type="button" className="jini-dialog-close jini-chat-settings-close"
        aria-label={vm.t('Close')} onClick={onClose}><span aria-hidden="true">×</span></button>
    </header>
    <TabBar tabs={vm.tabs} activeId={vm.tab} onChange={vm.setTab} ariaLabel={vm.t('Chat settings')} />
    <div className="jini-chat-settings-body" role="tabpanel"
      aria-label={vm.hostTabLabel ?? vm.t(vm.tabLabel)}>
      {renderPanel({ vm, open, personalCliToolsFetch, displayExtra })}
    </div>  </>;
}

function renderPanel({ vm, open, personalCliToolsFetch, displayExtra }: {
  vm: ReturnType<typeof useChatSettingsView>; open: boolean;
  personalCliToolsFetch: typeof globalThis.fetch | undefined; displayExtra: ReactNode;
}) {
  if (vm.tab === 'permissions') return renderPermissions(vm, open, personalCliToolsFetch);
  if (vm.tab === 'behavior') return renderBehavior(vm);
  if (vm.tab !== 'display') return vm.hostSwitches.map(row => <HostSettingSwitch key={row.key} row={row} saving={vm.t('Saving…')} />);
  return <>{vm.display.map(renderDisplaySection)}{renderMovedRows(vm)}{displayExtra}</>;
}

function HostSettingSwitch({ row, saving }: { row: ChatSettingsHostSwitch; saving: string }) {
  const descriptionId = useId();
  return renderPortSwitch({
    label: row.label,
    checked: row.value ?? row.defaultValue,
    disabled: !!row.disabled || !!row.busy,
    description: row.help,
    descriptionId,
    error: row.error ?? null,
    busyLabel: row.busy ? saving : undefined,
    onCheckedChange: ({ checked }) => row.onChange({ value: checked }),
  });
}
