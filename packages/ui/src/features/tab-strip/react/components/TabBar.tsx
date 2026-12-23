import { useId, type ReactNode } from "react";
import { agentHandle } from "@jini-ai/core/agent-handles";
import { resolveTabBarTabIndex, tabHandleProps, useActiveTabInView, useTabBarKeyboard } from "./TabBar.hooks.js";

/**
 * @file Controlled tabs: id/label pairs, active id and change callback, with no routing,
 * persistence, and with optional mounted panels. SettingsDialogShell also owns a header/sidebar/dialog lifecycle;
 * hosts needing only a tab row can use this standalone component.
 * Optional agent handles tag only elements whose handles are supplied.
 */
export interface TabBarTab {
  readonly id: string;
  readonly label: string;
  /** DOM ID for the tab button, for example for a panel's aria-labelledby. */
  readonly tabId?: string;
  /** DOM ID of the panel controlled by this tab. */
  readonly ariaControls?: string;
  /** Adjacent tabs with the same group label are rendered together. */
  readonly group?: string;
  /** Inline icon before the label. Always aria-hidden because adjacent text already names the
   * tab. Omit for the plain text layout; this slot does not require SettingsDialogShell. */
  readonly icon?: ReactNode | undefined;
  /** Shown next to the label when present (e.g. a theme count per tier). Omit to show none. */
  readonly count?: number | undefined;
  /** Pill after the label, using the admin Sidebar's shared "Soon" styling. A tagged tab stays
   * clickable so its panel can explain status; use disabled when there is no destination. */
  readonly tag?: string | undefined;
  /**
   * Renders this tab greyed out and non-interactive: no `onChange` call, not part of the tab
   * order (native `disabled`), `aria-disabled` set for assistive tech. For scaffolding a future
   * tab (e.g. a "Marketplace (soon)" placeholder with no real destination yet) that should be
   * visibly present without inviting a click into nothing.
   */
  readonly disabled?: boolean | undefined;
  /** Publishes this tab button as agent-addressable via `agentHandle()` (`@jini-ai/agentic`). Omit
   *  to leave the tab untagged. */
  readonly handle?: string | undefined;
  /** Plain-English description of what switching to this tab does, paired with {@link handle}.
   *  Defaults to `label` (untranslated tab labels, e.g. Deployment's, still read fine as a
   *  description; a caller with a translated `label` should pass its own). Ignored if `handle` is
   *  omitted. */
  readonly handleLabel?: string | undefined;
  /**
   * A filled dot before the label exposes configuration state across panels shown one at a time,
   * without making the tab row denser as providers are added. Meaning comes from presence rather
   * than color alone. The dot is aria-hidden; dotLabel supplies its text equivalent as a suffix
   * to the tab's accessible name.
   */
  readonly dot?: boolean | undefined;
  /** Visually-hidden text appended to this tab's accessible name when {@link dot} is set — e.g.
   *  "Connected". Required whenever `dot` is true; ignored otherwise. */
  readonly dotLabel?: string | undefined;
}

export interface TabBarProps {
  tabs: readonly TabBarTab[];
  activeId: string;
  orientation?: 'horizontal' | 'vertical';
  renderPanel?: (id: string) => ReactNode;
  layout?: (parts: { list: ReactNode; panels: ReactNode }) => ReactNode;
  onChange: (id: string) => void;
  ariaLabel: string;
  /** Publishes the tablist container itself as agent-addressable. Omit to leave it untagged. */
  containerHandle?: string | undefined;
  useTabBarKeyboardHook?: typeof useTabBarKeyboard;
  useActiveTabInViewHook?: typeof useActiveTabInView;
}

/** The visually-hidden accessible-name SUFFIX {@link TabBarTab.dot} adds — e.g. "GitHub Pages,
 *  Connected", never "Connected GitHub Pages". Deliberately its own function rather than folded into
 *  the visual dot span rendered before the label (`TabBarButton` below): the visual dot is
 *  `aria-hidden` and belongs immediately before the label, where a leading bullet reads naturally,
 *  but the ACCESSIBLE text has to come AFTER the label text in DOM order for the tab's accessible
 *  name (label + this suffix, concatenated in DOM order) to read as a sentence rather than a
 *  fragment stitched on backwards. Split out for the same complexity-gate reason {@link
 *  TabBarButton}'s own doc gives. */
function tabDotAccessibleSuffix(tab: TabBarTab) {
  if (!tab.dot || !tab.dotLabel) return null;
  return <span className="visually-hidden">, {tab.dotLabel}</span>;
}

function tabAccessibleLabel({ tab }: { tab: TabBarTab }, _optional: Record<string, never> = {}) {
  const dotted = tab.dot && tab.dotLabel;
  // A tag needs the explicit name too: adjacent inline spans can be announced as one word.
  if (!dotted && !tab.tag) return undefined;
  return [dotted ? tab.label + ", " + tab.dotLabel : tab.label, tab.tag, tab.count]
    .filter((part) => part !== undefined)
    .join(" ");
}

/** One tab button. A named top-level component avoids the nesting penalty for branches inside
 * an inline map callback under the cyclomatic/cognitive complexity gate. Derived props live in
 * TabBar.hooks.tsx; tabDotAccessibleSuffix stays here because it renders JSX. */
function TabBarButton({
  tab,
  active,
  tabIndex,
  onChange,
}: {
  tab: TabBarTab;
  active: boolean;
  tabIndex: 0 | -1;
  onChange: (id: string) => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={tab.tabId}
      aria-controls={tab.ariaControls}
      className="jini-ui-tab-bar-item"
      aria-selected={active}
      aria-label={tabAccessibleLabel({ tab })}
      aria-disabled={tab.disabled || undefined}
      disabled={tab.disabled}
      tabIndex={tabIndex}
      onClick={tab.disabled ? undefined : () => onChange(tab.id)}
      {...tabHandleProps({ tab: tab })}
    >
      {tab.dot ? <span className="jini-tab-bar-dot" aria-hidden="true" /> : null}
      {tab.icon ? (
        <span className="jini-ui-tab-bar-icon" aria-hidden="true">
          {tab.icon}
        </span>
      ) : null}
      {tab.label}
      {tabDotAccessibleSuffix(tab)}
      {tab.tag ? <span className="jini-tab-bar-tag">{tab.tag}</span> : null}
      {tab.count !== undefined ? <span className="jini-ui-tab-bar-count">{tab.count}</span> : null}
    </button>
  );
}

function renderTabs({ tabs, activeId, onChange }: Pick<TabBarProps, 'tabs' | 'onChange'> & { activeId: string | undefined }) {
  const groups: { label: string | undefined; tabs: TabBarTab[] }[] = [];
  for (const tab of tabs) {
    const last = groups.at(-1);
    // Group only adjacent tabs so rendered and keyboard order match the host's input.
    if (last && last.label === tab.group) last.tabs.push(tab);
    else groups.push({ label: tab.group, tabs: [tab] });
  }
  return groups.flatMap(group => {
    const buttons = group.tabs.map(tab => (
      <TabBarButton
        key={`tab:${tab.id}`}
        tab={tab}
        active={activeId === tab.id}
        tabIndex={resolveTabBarTabIndex({ tabs, activeId: activeId ?? "", tab })}
        onChange={onChange}
      />
    ));
    // Ungrouped tabs retain their direct position under the tablist.
    if (group.label === undefined) return buttons;
    return [<div className="jini-ui-tab-bar-group" key={`group:${group.tabs[0]!.id}`} role="group" aria-label={group.label}>
      <span className="jini-ui-tab-bar-group-label" aria-hidden="true">{group.label}</span>
      {buttons}
    </div>];
  });
}

function assertUniqueTabs(tabs: readonly TabBarTab[]) {
  if (new Set(tabs.map(tab => tab.id)).size !== tabs.length) {
    // Duplicate IDs would make selection, React keys, and panel associations ambiguous.
    throw Object.assign(new Error('TabBar requires unique tab IDs'), { code: 'DUPLICATE_TAB_ID' as const });
  }
}

function linkPanels(tabs: readonly TabBarTab[], prefix: string): TabBarTab[] {
  return tabs.map(tab => {
    // Encode code points separately to preserve identity through reorder and accept any string ID.
    const suffix = Array.from(tab.id, char => char.codePointAt(0)!.toString(16)).join('-');
    return {
      ...tab,
      tabId: tab.tabId ?? `${prefix}-tab-${suffix}`,
      ariaControls: tab.ariaControls ?? `${prefix}-panel-${suffix}`,
    };
  });
}

function panelSelection(tabs: readonly TabBarTab[], activeId: string): string | undefined {
  return tabs.find(tab => tab.id === activeId && !tab.disabled)?.id
    ?? tabs.find(tab => !tab.disabled)?.id;
}

function renderPanels(tabs: readonly TabBarTab[], activeId: string | undefined, renderPanel: NonNullable<TabBarProps['renderPanel']>) {
  return tabs.map(tab => (
    <div key={tab.id} role="tabpanel" id={tab.ariaControls} aria-labelledby={tab.tabId}
      hidden={tab.id !== activeId} tabIndex={tab.id === activeId ? 0 : undefined}>
      {renderPanel(tab.id)}
    </div>
  ));
}

/** Controlled button-based selection strip, including roving focus and optional agent handles. */
export function TabBar({
  tabs,
  activeId,
  onChange,
  ariaLabel,
  orientation = 'horizontal',
  renderPanel,
  layout,
  containerHandle,
  useTabBarKeyboardHook = useTabBarKeyboard,
  useActiveTabInViewHook = useActiveTabInView,
}: TabBarProps) {
  const prefix = useId();
  assertUniqueTabs(tabs);
  // Host-authored DOM associations are used when the host owns panel rendering.
  // Generate only missing associations when the bar mounts the panels itself.
  const linkedTabs = renderPanel ? linkPanels(tabs, prefix) : tabs;
  const selection = renderPanel ? panelSelection(tabs, activeId) : activeId;
  const keyboardActiveId = selection ?? activeId;
  const { onKeyDown } = useTabBarKeyboardHook({ tabs, activeId: keyboardActiveId, onChange }, { orientation });
  const stripRef = useActiveTabInViewHook({ activeId: keyboardActiveId });
  const list = (
    <div
      ref={stripRef}
      className="jini-ui-tab-bar"
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation={orientation}
      onKeyDown={onKeyDown}
      {...(containerHandle ? agentHandle({ handle: containerHandle }, { role: "region", label: ariaLabel }) : {})}
    >
      {renderTabs({ tabs: linkedTabs, activeId: selection, onChange })}
    </div>
  );
  const panels = renderPanel ? renderPanels(linkedTabs, selection, renderPanel) : null;
  if (layout) return <>{layout({ list, panels })}</>;
  return <>{list}{panels}</>;
}
