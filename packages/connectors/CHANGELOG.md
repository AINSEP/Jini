# Changelog

## 0.7.58

- Use an icon for the Add connector close button while keeping its translated tooltip and accessible name.

- Style connector sign-in links as actions in cards and the Add connector dialog.

## 0.7.54

- The connector Sign in link now looks like the button beside it, on the card and in the Add connector window.

## 0.7.50

- A saved connector that is signed out keeps its sign-in button after a reload. Only a connector with a catalog name is looked up in the catalog; a connection id is never sent. To keep that name in the hosted store, add a nullable `catalog_listing_id` text column to the external MCP servers table and pass `keepsListingId: true`; without it, the button is built from the saved address.

## 0.7.48

- A composer plus-menu item can carry a `submenu` (rows with an icon and an optional on/off switch), shown inside the "+" menu with arrow-key support. `@jini-ai/connectors/react` adds `useConnectorsMenuItem` and `connectorsMenuItem` for a Connectors submenu. Items without `submenu` behave as before, except that when any item has a submenu, attach-files moves into the "+" menu. A connection that needs sign-in shows that in its row and opens Manage instead of showing a switch. The Connectors submenu also takes `errorText` and `scopeId`.

- Show listing artwork on connector cards with a neutral plug icon when artwork is unavailable.

- Connectors page: a failed read of the added connectors no longer says nothing has been added, a failed registry search has a Retry button, and an address cannot be added again while its connect is still running.

- Show a supplied company name beside the trust badge and omit raw publisher identifiers.

- Connections can now read `offline`, `error` (with a reason and code) or `checking`, shown in words on the card and in the "+" menu with Retry. The MCP installer takes `checkConnection`, and a new `list_connectors` tool reports the same status. Code that switches over every `InstalledConnector['status']` value needs the three new cases.

- A pasted address or an entry that states no sign-in (`auth: "unknown"`) is now asked before it is saved: OAuth servers start sign-in, open servers connect, and anything else is a typed error (`CONNECTOR_UNREACHABLE`, `CONNECTOR_CHECK_FAILED`) with nothing saved. A saved credential-free row for the same endpoint moves to OAuth when the server now needs it. Hosts must pass `createMcpFederationInstaller` an `http` port (`OAuthHttpPorts`) and `discoverResourceMetadata` (`discoverProtectedResourceMetadata` from `@jini-ai/oauth`). A host that keeps its own connection records can pass `store` (`ConnectorStore`) instead of the hosted repo and vault ports.

- Show a pasted connector that is already turned off with its enable control.

- Breaking: `curatedConnectors` is removed and no vendor is built in. Migrate with `curatedFromConfig({ entries: [linear, notion, composio] })`, importing those from `@jini-ai/connectors/samples/connectors/<name>.json`, and pass the result to `ConnectorsPage` as `curated`.

- Connectors page: the heading (`showTitle`) and settings link (`showSettingsLink`) are optional. A failed connect, disconnect or toggle shows the typed error text and code next to what was clicked. Saved servers match their cards by endpoint as well as by listing id, and connecting an already-saved endpoint reuses that connection. `readCuratedConfig` reports bad curated rows (`curatedProblems`) without hiding good ones, and a catalog failure no longer hides curated or folder entries. The list is re-read when the window is focused or becomes visible, without overlapping requests.

- The connector page takes host `tabs`, a replacement card, card and header actions, optional label keys and a `./react/styles.css` stylesheet. The default tab lists added connectors (with on/off when the installer implements `setEnabled`, which the MCP federation installer now does) and offers one Add connector dialog with a single search box. Breaking: `ConnectorsPage` needs `kit={{ Dialog, Switch }}` (or `kit` in the `ConnectorUiProvider` ports) and `AddConnectorDialog` needs `kit={{ Dialog }}`; `@jini-ai/ui-kit/react` supplies both. Hosts can also drop the header (`chrome="panel"`), control the tab (`tabId`), highlight a connection (`targetServerId`), pass a `scopeId` to the installer, translate failures (`errorText`), add content above the list (`slots.beforeList`), check typed addresses (`checkUrl`), and see which connector finished signing in. Sign-in failures keep their `OAUTH_*` code. `createMcpFederationInstaller` takes `redirectUri({ serverId })`; redirect-based OAuth sign-in could not start from the installer without it.

- Require a matching MCP initialize response before reporting a new remote connector as connected.

- Keep a connector health failure and its message visible when rechecking throws.

- Allow hosts that install connectors with declared authentication to omit discovery ports. Report a configuration error when discovery is required.

- Retry the connector action that failed and keep refreshing the list for list failures.

- Keep a newly typed connector URL and display the connection result beside its submitted address.

- Show registry namespaces on connector cards and load remote artwork without requiring cross-origin image access.

- Ship verified connector JSON seeds and a live Node drop-folder loader with atomic saves.
- Add a connector import dialog and a searchable Marketplace with source and publisher verification labels. Connector installation runs directly by default.

## 0.1.0

### New

- Initial extraction of connector discovery and installation into `@jini-ai/connectors`:
  - `./ports` — host-bound installer, registry fetch, listing cache, clock, catalog and copy interfaces.
  - `./catalog` — registry client with validated pages and cache fallback, listing normalization,
    publisher trust and listing policy, curated merging and URL listings.
  - `./mcp` — `ConnectorInstaller` over the existing `@jini-ai/mcp` hosted federation store and OAuth sign-in path.
  - `./tools` — `find_connector` and `connect_connector` agent tools with their risk map and approval preview.
  - `./react` — `ConnectorsPage`, `ConnectorCard` and the catalog/installer hooks.
- Ships the `connectors` skill for agent guidance.
