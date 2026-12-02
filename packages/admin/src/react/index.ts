/**
 * @file `@jini-ai/admin/react` — the React layer. Presentational primitives the admin shell and its
 * panels are built from.
 *
 * ## What belongs here
 *
 * Components and hooks that are genuinely reusable across hosts. Anything that decides *policy* —
 * which panels exist, what a route means, who may see a section — lives in `/core` and is passed in
 * as data. `Sidebar` is the worked example: it renders an `AdminNavGroup[]` produced by `/core`'s
 * `buildNav`, and has no nav list of its own.
 *
 * ## Styling contract
 *
 * **Every component here is unstyled**. Components emit stable class names
 * (`.cms-nav`, `.row-menu-*`, `.confirm-dialog`, `.btn-danger`, `.btn-warning`, `.btn-secondary`,
 * `.visually-hidden`) and ship no CSS whatsoever — the host owns the stylesheet. Inline styles
 * appear only where a value must be measured at runtime — portal coordinates in `Sidebar`'s rail
 * tooltip and `RowMenu`'s popup.
 *
 * ## Runtime
 *
 * `browser` — `react-dom`'s `createPortal` into `document.body`, `localStorage`, and `window`
 * listeners. Declared as such in `jini.entries`. React and react-dom are optional peers of this
 * package, so a host importing only `/core`, `/browser`, or `/server` never installs them.
 */

// Shared vocabulary. Lives outside any one component so taking `RowMenu` alone does not imply a
// dependency on `ConfirmDialog` — see `types.ts`.
export { resolveTone, toneClassName } from './types.js';
export type { ConfirmTone } from './types.js';

export { ConfirmButton } from './components/ConfirmButton/ConfirmButton.js';
export type { ConfirmButtonProps } from './components/ConfirmButton/ConfirmButton.js';

export { ConfirmDialog } from './components/ConfirmDialog/ConfirmDialog.js';
export type { ConfirmDialogProps } from './components/ConfirmDialog/ConfirmDialog.js';
export { useConfirmRequest } from './components/ConfirmDialog/use-confirm-request.js';
export type { ConfirmRequestController, ConfirmRequestPresentation } from './components/ConfirmDialog/use-confirm-request.js';
// The `useDialog` seam's contract. Exported so a consumer substituting its own dialog hook can
// declare against the interface rather than reverse-engineering the default hook's return shape.
export type { ConfirmDialogController, UseConfirmDialog } from './components/ConfirmDialog/ConfirmDialog.hooks.js';

// Host-wide `ConfirmDialog` defaults (today just a translated `cancelLabel`), set once at an app
// root rather than passed at every call site — see `ConfirmDialogDefaultsProvider`'s doc comment.
export { ConfirmDialogDefaultsProvider } from './components/ConfirmDialog/ConfirmDialog.hooks.js';
export type {
  ConfirmDialogDefaults,
  ConfirmDialogDefaultsProviderProps,
} from './components/ConfirmDialog/ConfirmDialog.hooks.js';

export { ThemePreviewReloadControl } from './components/ThemePreviewReloadControl.js';

// The list table. Sorting is opt-in per column (`DataTableColumn.sort`); pagination and row
// selection are still deliberately absent — see its file header for the corpus evidence behind
// every one of these decisions.
export { DataTable } from './components/DataTable.js';
export type {
  DataTableColumn,
  DataTableColumnSort,
  DataTableProps,
  DataTableSortDirection,
  DataTableSortState,
} from './components/DataTable.js';

export { RowMenu } from './components/RowMenu/RowMenu.js';
export type { RowMenuItem, RowMenuProps } from './components/RowMenu/RowMenu.js';

// Compound: `Sidebar.MobileHeader`, `.Nav`, `.Footer`, `.RailToggle` hang off the root. `useSidebar`
// is exported so a host's own control (a log-out button, a workspace switcher) can read the rail
// state and opt into rail tooltips rather than losing that behavior by not being ours.
export { Sidebar, useSidebar } from './components/Sidebar.js';
export type {
  RailTooltipHandlers,
  SidebarContextValue,
  SidebarFooterProps,
  SidebarMobileHeaderProps,
  SidebarNavProps,
  SidebarProps,
  SidebarRailToggleProps,
} from './components/Sidebar.js';

export { DEFAULT_SIDEBAR_RAIL_STORAGE_KEY, useSidebarRail } from './hooks/use-sidebar-rail.js';
export type { SidebarRail } from './hooks/use-sidebar-rail.js';
export { DEFAULT_NAV_SECTIONS_STORAGE_KEY, useNavSections } from './hooks/use-nav-sections.js';
export type { NavSections, NavSectionState } from './hooks/use-nav-sections.js';

export { useBrowserTelemetryFeed } from './hooks/use-browser-telemetry-feed.js';
export { useRailLabelTitles } from './hooks/use-rail-label-titles.js';
export { useOverflowTitle } from './hooks/use-overflow-title.js';
export { useProcessRestart } from './hooks/use-process-restart.js';
export type { ProcessRestartController, ProcessRestartPort } from './hooks/use-process-restart.js';

export * from './shell/index.js';
export * from './entities/index.js';
