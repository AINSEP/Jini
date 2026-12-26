// `SettingsDialogShell` is now a thin, settings-flavoured wrapper around the generic
// `TabbedDialog` (`../../tabbed-dialog/`, extracted 2026-08-13) — every export below is a
// direct alias/re-export of that module's equivalent, kept under its historical name so
// nothing importing `@jini-ai/ui`'s settings-dialog surface needs to change.
export { findActiveTab, resolveInitialActiveTabId } from '../../tabbed-dialog/rules.js';
export type {
  TabbedDialogChromeLabels as SettingsDialogChromeLabels,
  TabbedDialogTabMeta as SettingsDialogTabMeta,
} from '../../tabbed-dialog/types.js';

export { useTabbedDialog as useSettingsDialogShell } from '../../tabbed-dialog/react/hooks/useTabbedDialog.js';
export type {
  TabbedDialogController as SettingsDialogShellController,
  UseTabbedDialogParams as UseSettingsDialogShellParams,
} from '../../tabbed-dialog/react/hooks/useTabbedDialog.js';
export { SettingsDialogShell } from './react/components/SettingsDialogShell.js';
export type { SettingsDialogShellProps, SettingsDialogTab } from './react/components/SettingsDialogShell.js';

export { AgentBehaviorTab, type AgentBehaviorTabProps } from './react/components/AgentBehaviorTab.js';
