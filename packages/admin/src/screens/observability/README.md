# Observability screen

Operations > Observability, one tab per kind of work: Overview (recording state, slowest work, recent
failures, OpenTelemetry status and the monitoring-provider note), Pages, Server requests, Database (with
the live query cache for an authorized TanStack host, see `QUERIES.md`), AI (with the owner-only tool-gap
audit), Outside services, Background jobs, and Errors and crashes (launches and the newest server errors).
The time window, app version and chip filters above the tabs apply to all of them.

## Wiring

Architecture: [DR-005 portable package boundaries](../../../../../docs/decisions/DR-005-portable-package-boundaries.md)
(also DR-002/DR-003). This screen renders under `<AdminKitProvider>` and reaches its UI library only
through the kit (`I18nProvider`, `SettingsDialogShell`, `useFetchQuery`, `SETTINGS_DIALOG_DICTIONARIES`).

**The host injects (all required `ObservabilityProps`):**
- `productName` — fills the `{product}` placeholder in the screen's copy.
- `useObservabilityStatusHook` — `useObservabilityStatus({ port, locale, t, describeError })` bound to
  `createObservabilityStatusPort({ api })`.
- `useRecentServerErrorsHook` — `useRecentServerErrors({ port, locale, t, describeError })` bound to
  `createRecentServerErrorsPort({ api, clipboard })`.
- `useRecentErrorItemHook` (`RecentErrorItemHook`) — one row's expand/copy-feedback state.
- `useQueriesTabHook` — `useQueriesTab({ adapter, port }, { development })` bound to the host's identity read.
- `QueryCachePanel` — the vendor cache panel the Queries tab embeds (lazy).
- `readToolGaps` (`ToolGapsRead`) — the host-bound `api.getToolGaps`.
- `readSpeed` (optional `TracePort`, for example `api`) — shows the timings, the launches and the
  filters. `clearTrace` on it adds the Clear button; without it nothing can be removed.
- `extraTabs` (optional) — the host's own tabs. Each is a settings-dialog tab plus an optional
  `before` (the tab id to go in front of; otherwise last). The `id` is what `?tab=` carries, so keep
  it stable. A tab that repeats a shown id is left out. Built-in ids: `overview`, `pages`, `server`,
  `database`, `ai`, `outside`, `jobs`, `errors`.
- `hiddenTabs` (optional) — built-in ids to leave out; a host tab may then reuse one. The former ids
  `recent-errors`, `tool-gaps`, `queries`, `speed` and `providers` still open the tab that now holds them.
- `useAdminThemeBoundaryHook`, `useObservabilityTabHook` — the host's theme boundary and tab/URL adapter.
- `useAdminKitValuesHook` — the host's `useAdminKitValues` (the screen reads `SETTINGS_DIALOG_DICTIONARIES`).
- `layoutClassNames` (`ObservabilityProps["layoutClassNames"]`: `page`, `header`, `headerText`, `kicker`, `title`,
  `description`, `section`) — the host's page-layout classes; the screen's own markup uses only `jini-*`.
- Server-log wire shapes are `ServerLogFilters` / `ServerLogsResult` / `ServerLogEntry` from
  `@jini-ai/core/contracts/site/platform-server-logs` (shared with the reader and the admin route).
- `api` = `createObservabilityApi({ request, workspaceId })`: `request` is the host's authenticated
  admin request (`AdminRequestFn` from `@jini-ai/admin/contracts/admin-request`).
- CSS: the host imports `recent-errors.css` (and its settings-dialog stylesheet) once.

**Known limit of "Page change" times:** `usePageTiming` starts timing when the new route commits,
not at the click, so time spent before that (for example loading the route's code) is not counted.
A host that has the navigation's `event.timeStamp` can pass it as `navigatedAt` to include it.
It is also what tells two pages of one route pattern apart (`/items/1` to `/items/2`): without it
the second one is not timed.

**It provides:** the `Observability` component, the API factory, the ports and their in-memory fakes
(`createFake*Port`), the state hooks, and the `observability-i18n` dictionary (on `ADMIN_COMMON_I18N`).

```tsx
const api = createObservabilityApi({ request, workspaceId: WORKSPACE_ID });
const statusPort = createObservabilityStatusPort({ api });
function useStatus() {
  const locale = useAdminLocale();
  return useObservabilityStatus({ port: statusPort, locale, t: key => t({ locale, key }), describeError: describeApiError });
}
<Observability tabId={tabId} productName="My Site" useObservabilityStatusHook={useStatus}
  useRecentServerErrorsHook={useErrors} useRecentErrorItemHook={useRow} useQueriesTabHook={useQueries}
  QueryCachePanel={LazyDevtools} readToolGaps={() => api.getToolGaps()}
  useAdminThemeBoundaryHook={useThemeBoundary} useObservabilityTabHook={useTabUrl}
  useAdminKitValuesHook={useAdminKitValues} layoutClassNames={LAYOUT_CLASSES} />
```

**Never imports:** host paths, the host's HTTP client, a UI library package directly (only the
admin kit), a query-library devtools package, or host theme hooks.
