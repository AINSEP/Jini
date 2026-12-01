import type { agentHandle } from "@jini-ai/core/agent-handles";

import { t as translateInterface } from "./settings-interface-i18n.js";

/** What the panel reads and calls: the two switches' values and their toggles. The host's tab hook
 *  maps its own settings slice onto this shape; the panel never sees the slice's contents. */
export interface UserInterfaceSettingsPanelTab {
  hideChatFabWhileOpen: boolean;
  toggleHideChatFabWhileOpen: () => void;
  wrapTabs: boolean;
  toggleWrapTabs: () => void;
}

/** The host's tab hook: its settings slice in, the switches' state out. */
export type UseUserInterfaceSettingsTab<TSlice> = (slice: TSlice) => UserInterfaceSettingsPanelTab;

export interface UserInterfaceSettingsPanelProps<TSlice> {
  /** Opaque to the panel; handed straight to `useUserInterfaceTabHook`. */
  slice: TSlice;
  locale: string;
  useUserInterfaceTabHook: UseUserInterfaceSettingsTab<TSlice>;
  /** The host's agent-handle attribute builder (required); both switches publish through it. */
  agentHandle: typeof agentHandle;
}

/**
 * Settings → User Interface (owner, 2026-10-06). Switches for how the admin's chrome behaves for
 * this operator: whether the floating chat button hides while the assistant dock is open, and
 * (2026-10-07) whether phone tab strips wrap instead of scrolling. Autosaves through the tab's
 * settings slice like every other Settings control; `App.tsx` reads the same `core.interface`
 * values live (`useInterfacePreferences`). The switch reuses `.jini-agent-plugin-switch`'s paint, and
 * the label says the on/off meaning in words so position is never the only signal.
 *
 * The switch renders `jini-settings-interface-switch` / `-knob`; the host paints them by adding
 * those selectors to its own switch rules.
 */
export function UserInterfaceSettingsPanel<TSlice>({ useUserInterfaceTabHook, agentHandle: handleAttrs, ...props }: UserInterfaceSettingsPanelProps<TSlice>) {
  const tab = useUserInterfaceTabHook(props.slice);
  const t = ({ key }: { key: string }) => translateInterface({ locale: props.locale, key });
  return (
    <>
      <InterfaceSwitchRow
        id="settings-interface-hide-fab-label"
        labelKey="Hide the chat button while the chat is open"
        t={t}
        hint={t({ key: "On: the chat panel's ✕ closes it. Off: the button stays on screen above the open panel and closes it." })}
        checked={tab.hideChatFabWhileOpen}
        onToggle={tab.toggleHideChatFabWhileOpen}
        handle="settings-interface-hide-chat-fab"
        agentHandle={handleAttrs}
      />
      <InterfaceSwitchRow
        id="settings-interface-wrap-tabs-label"
        labelKey="Wrap tabs instead of scrolling"
        t={t}
        hint={t({ key: "On: on narrow screens, tab rows wrap onto more lines so every tab is visible. Off: they stay on one row you swipe sideways." })}
        checked={tab.wrapTabs}
        onToggle={tab.toggleWrapTabs}
        handle="settings-interface-wrap-tabs"
        agentHandle={handleAttrs}
      />
    </>
  );
}

function InterfaceSwitchRow(props: {
  id: string;
  labelKey: string;
  t: (required: { key: string }) => string;
  hint: string;
  checked: boolean;
  onToggle: () => void;
  handle: string;
  agentHandle: typeof agentHandle;
}) {
  return (
    <div className="jini-settings-interface-row">
      <div className="jini-settings-interface-text">
        <span id={props.id} className="jini-settings-interface-label">{props.t({ key: props.labelKey })}</span>
        <p className="jini-settings-interface-hint">{props.hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-labelledby={props.id}
        className="jini-settings-interface-switch"
        onClick={props.onToggle}
        // `checkbox` for the page driver; ARIA stays `switch` (same split as `AgentPluginRow.tsx`).
        {...props.agentHandle({ handle: props.handle }, { role: "checkbox", label: props.labelKey })}
      >
        <span className="jini-settings-interface-switch-knob" aria-hidden="true" />
      </button>
    </div>
  );
}
