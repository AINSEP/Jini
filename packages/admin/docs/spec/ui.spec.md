Spec ID: SPEC-JINI-ADMIN-UI
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:061d214df7d394f4d67032a9ce8581866dbcc93cd1aecabc0b14b388706d3a1f
spec_mode: reverse_spec


# Admin UI contract

## Scope and runtime

All UI is exported from `/react`; the shell entry allows narrower imports. React/ReactDOM peers are required for UI consumers. The package ships class-based markup and no authored stylesheet. Host CSS determines layout, breakpoints, hidden labels and visual focus. Browser DOM, native dialog APIs and portals are used; a DOM-free server render is not promised.

Evidence: `src/react/index.ts`, components, shell modules and colocated tests, inspected without running. The current components use the published hook and agent-helper argument shapes.

## Components and composition

| Component | Required props | Optional props / slots |
|---|---|---|
| ConfirmDialog | `open`, `title`, `body: ReactNode`, `confirmLabel`, `onConfirm`, `onCancel` | `cancelLabel`, `tone`, deprecated `destructive`, `pending`, `useDialog`, `agentHandle`, `agentMayConfirm` |
| ConfirmDialogDefaultsProvider | `children` | `cancelLabel` propagated through context |
| DataTable<Row> | `rows`, `columns`, `rowKey(row,index): string` | `empty`, `loading`, `label`, `className`, `rowDetail`, controlled `sort`, `onSortChange` |
| RowMenu | `items: RowMenuItem[]`, `triggerLabel` | `useRowMenu`, `agentHandle`, `portalContainer` (default document.body) |
| Sidebar | `activeId` | `base` default `/admin`, `open` false, `railStorageKey`, `railDefaultCollapsed` false, `label` `Admin`, `className`, `id` `admin-sidebar`, `children` |
| Sidebar.MobileHeader | `onClose()` | `title` `Navigation`, `closeLabel` `Close navigation` |
| Sidebar.Nav | `groups: readonly AdminNavGroup[]` | `soonLabel` `Soon`, `collapsibleGroups` empty |
| Sidebar.Footer | None | `children`, `className` |
| Sidebar.RailToggle | None | `expandLabel` `Expand sidebar`, `collapseLabel` `Collapse sidebar` |

A table column requires `key`, `cell(row,index)`; optional `header`, `headerLabel`, `cellClassName` string, and `sort`. Sort requires `compare(a,b)`, `label(direction | null)` and optional defaultDirection (asc). State is `{column: string, direction: 'asc'|'desc'}`. Table sorting copies rows, keeps stable ties and is parent-controlled. Header activation toggles the active direction; a different column starts its default direction. No pagination, selection, filtering, virtualization or bulk actions are built into DataTable.

The empty slot replaces the table only when not loading and rows are empty. Otherwise table markup renders; owning screens supply loading feedback. Cell/row callback indices refer to displayed order after sorting.

A RowMenuItem requires `key`, `label`, `onSelect()`; optional `tone` and deprecated `destructive`. A SidebarContextValue contains `collapsed`, `toggleRail()`, `open`, `base`, `activeId`, `railTooltipProps(label: string): RailTooltipHandlers`. Tooltip handlers provide mouse enter/leave and focus/blur. The sidebar sanitizes icon markup to geometric SVG tags/allowed attributes; invalid SVG produces no icon.

### Hook substitution seams

- ConfirmDialog invokes `UseConfirmDialog` as `({open, onCancel, document}, {pending})`, expecting the published ConfirmDialogController in api.spec. The default hook uses unique ids, showModal/close with plain open-attribute fallback, cancel focus on open, and trigger restoration on close.
- RowMenuProps.useRowMenu has the inferred internal hook type `({itemCount, window, document}) => controller`. The component supplies `{itemCount, window, document}` and calls selection with `{onSelect}`.

## Shell required wiring and slots

`AdminShellProps` requires `apiBase`, `workspace`, `adminBase`, `defaultPanelId`, `railStorageKey`, `title: ReactNode`, `session: AdminShellSessionPort`, `navigation: AdminShellNavigationPort`, `panels`, `slots`, and all labels. Labels are `navigation`, `openNavigation`, `closeNavigation`, `skipToContent`, `loading`, `sessionError`, `retry`, `expandSidebar`, `collapseSidebar`, `soon`; no product copy is supplied by the shell.

Optional props are `ids` (`{sidebar?, main?}`: the `<nav>` and `<main>` DOM ids, defaulting to generated ones; the skip link, the topbar toggle's `aria-controls`, the nav and main all read from them), `useSessionHook`/`useThemeHook`/`useRouteHook`/`useDrawerHook` (each defaulted to the real hook), `capabilities`, `railDefaultCollapsed`, `collapsibleGroups`, `translateNav({groups})`, `mainRef`, `className`, `theme`, `colorScheme`, `themeEnvironment`, `themePreferenceStore`, `onColorSchemeChange({preference})`.

| Slot | Shape / visibility |
|---|---|
| login, required | `({context, refreshSession}) => ReactNode`; anonymous only |
| sessionError | `({error, retry}) => ReactNode`; otherwise built-in alert/retry button |
| sidebar | `(args: AdminShellSidebarArgs) => ReactNode`; replaces the built-in sidebar arrangement. Args: slot args plus `nav` (visible, translated groups), `sidebarProps` (exactly what the built-in sidebar passes to `<Sidebar>`: `activeId`, `base`, `open`, `id`, `label`, `railStorageKey`, `railDefaultCollapsed`) and `setDrawerOpen(open)` (the shell's one drawer state). Absent: today's markup. `sidebarHeader`/`sidebarFooter` are not rendered when present |
| sidebarHeader | ReactNode, authenticated |
| sidebarFooter | `(AdminShellSlotArgs) => ReactNode`, after rail toggle |
| topbar | ReactNode, after title |
| overlays | `(AdminShellSlotArgs) => ReactNode`, authenticated |
| noAccess | `(AdminShellSlotArgs) => ReactNode`; rendered in `<main>` instead of the routed panel when `model.access` is `'denied'`; absent: empty `<main>` |
| assistant | `{content: ReactNode, label: string, open: boolean}`; authenticated aside, stays mounted with hidden when closed |
| frame | `(slotArgs & {children}) => ReactNode`; wraps the whole authenticated layout (root element and everything in it), for providers shared by panels, dock and overlays. Not called for checking, anonymous or error states |
| beforeMain | ReactNode, between the sidebar and the drawer backdrop |
| afterMain | ReactNode, inside the main column right after `<main>` |
| assistantAside | ReactNode rendered instead of the built-in assistant `<aside>` (wins when `assistant` is also set) |

Render args carry context, session and route; slot args also carry logout, refreshSession and optional appearance. The shell passes these args to the resolved panel renderer. The host owns login implementation, assistant controls/content, overlays, labels and actual API adapters. No logout button is built in; place one in a slot.

Shell markup exposes a skip link to a unique main id, `main` with tabIndex -1 and optional ref, `data-agent-page` from the model, navigation label, mobile toggle aria-expanded/aria-controls, labeled close backdrop and assistant aside. Drawer closes on path changes/Escape. The shell does not insert Sidebar.MobileHeader or implement a drawer focus trap/automatic trigger restoration. Host styles must make the skip link and responsive controls usable.

## Theming variables and stylesheet ownership

Theme types are supplied by `@jini-ai/ui/theme`: theme name, body/heading font stacks, optional mono/load stylesheet URLs, complete light and dark palettes, optional radius/density. A theme prop requires an injected `{target, document, matchMedia}` environment. Use the document root when body portals need the same variables.

The theme effect writes `data-admin-theme` and both sets of `--jini-theme-{light|dark}-{primary|primary-ink|bg|surface|text|muted|border|danger|success|warning}`. It writes `--jini-font-body`, `--jini-font-heading`, `--jini-font-mono`, `--jini-radius`, `--jini-density`; appearance writes `data-color-scheme='light'|'dark'`. Host CSS maps the active palette to public variables `--jini-{primary|primary-ink|bg|surface|text|muted|border|danger|success|warning}`. Applying the theme alone does not load a component stylesheet.

The UI theme dependency validates input, restores previous CSS/attribute values on cleanup, deduplicates/reuses font stylesheet links and removes only owned links after their final lease. Optional mono defaults to ui-monospace, monospace, radius to 8px and density to 1. A controlled preference is light/dark/system; system follows matchMedia. Theme persistence is consumer-defined per user/workspace, with no built-in theme picker.

Host selectors include `.cms-nav`, `.is-open`, `.is-rail`, `.cms-section`, `.cms-item`, `.cms-foot`, `.cms-tooltip-portal`, `.row-menu-*`, `.confirm-dialog`, `.confirm-dialog-*`, `.btn-danger`, `.btn-warning`, `.btn-secondary`, `.visually-hidden`, `.table-scroll`, `.list-table`, `.sortable-column-header`, `.admin-layout`, `.admin-main-col`, `.admin-topbar`, `.admin-content`, `.sidebar-backdrop`, `.admin-assistant-pane`, `.skip-link`, `.page`. Visually-hidden content must remain available to assistive technology without consuming layout.

## Interaction and accessibility limits


ConfirmDialog uses aria-labelledby and initially focuses Cancel. Both actions are ordinary buttons; pending disables actions and ignores Escape/backdrop cancellation. Agent handles are opt-in; agentMayConfirm defaults true only when a base handle exists. Tone labels describe irreversible danger or reversible access changes; they are caller assertions, not verified backend capabilities.

DataTable uses table and column scope semantics. Sortable columns expose aria-sort and named buttons; decorative carets are hidden. Provide labels for icon-only headers/actions. Sidebar rows expose aria-current for active links, aria-disabled for inert soon rows, and real links for soonPreviewable rows. Collapsible headings use buttons/aria-controls/hidden panels; rail tooltip portals are presentation-only.

RowMenu hook implements menu roles, ArrowUp/Down wrapping, Home/End, Escape focus return and Tab dismissal. All item markup has tabIndex -1; hook focus is programmatic. Position is fixed, measured before display, with 8px viewport margin and 4px trigger gap, repositioned on captured scroll/resize. No zero-item/oversized-popup usability guarantee is supplied.


## Host interaction responsibilities

Sidebar, RowMenu and ConfirmDialog supply the current object-shaped hook and agent-helper arguments. Host styles, session/navigation adapters and optional agent handles remain required for their respective features. No browser checks were executed for this source-derived specification.
