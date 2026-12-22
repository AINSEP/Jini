# screens/providers

Pieces of the admin's Integrations (providers) screen moved out of the host app.

## Wiring

- `api/providers-api.ts` (`createProvidersApi`): the host injects its authenticated admin
  `request` (owns base URL, auth, retries, error decoding, failure publishing) and the
  `workspaceId` every path is scoped under, and binds the result once as its `providersApi`
  singleton.

## Tabs

`Providers` shows `defaultProvidersTabs`. Pass `tabs` to spread, reorder, drop or add, and
`description` if the default page text no longer fits. To mount External MCP or Always allow
inside another tabbed screen, use `bindProvidersPanels(binding)` and render the returned
components from that screen's tab, for example the connectors page's `tabs`. Neither package
imports the other: the host joins them.

A tab's hooks run only when its body renders, so a tab left out of `tabs` makes no requests. Pass
`tabId` to control the selection (`deps.onTabChange` reports clicks), or leave it out. To put host
content inside a default tab, spread the tab and wrap its `render`.
