# `@jini-ai/connectors`

Connector discovery and installation in one place: registry catalog rules, an MCP
federation adapter, agent tools and a React browser. Every entry is independently
importable; the MCP adapter declares its own interface instead of spreading into
`@jini-ai/mcp` or `@jini-ai/agent-plugins`.

## No root `.` export

There is deliberately no `.` export and no `main`/`types` field. The subpaths have
different runtimes (`./mcp` is Node, `./react` is browser) and different peer
requirements, so no subpath is "the default". `typesVersions` covers legacy
TypeScript `moduleResolution: "node"` consumers, which ignore `exports`.

| Import subpath | Runtime | What it is |
|---|---|---|
| `./ports` | universal | The interfaces a host binds: `ConnectorInstaller`, `RegistryFetch`, `ListingCache`, `Clock`, `ConnectorCatalogPort`, `ConnectorsCopy`, and the listing/result data types. Types only. |
| `./catalog` | universal | `createRegistryClient` over the MCP registry, zod-validated pages with cache fallback, `normalizeEntry`, `filterListings`, `curatedFromConfig`, `readCuratedConfig`, `mergeCurated`, `listingFromUrl`. |
| `./mcp` | node | `createMcpFederationInstaller`: `ConnectorInstaller` over `@jini-ai/mcp`'s hosted federation store and the host's OAuth sign-in service. |
| `./app-link` | node | Opt-in local discovery, pairing, shared MCP tools and file transfers. |
| `./tools` | universal | `find_connector` / `connect_connector` / `list_connectors` catalog, handlers, risk map and target-bound approval. Installs run directly by default. Hosts with an explicit confirmation policy can supply `askHuman`. Use `deliverAuthUrl` to send private OAuth links directly to the person. |
| `./react` | browser | `ConnectorsPage`, `defaultConnectorsTabs`, `ConnectorCard`, `useConnectorCatalog`, `useConnectorInstaller` and the optional `ConnectorUiProvider`. |
| `./react/styles.css` | browser | Page and dialog styles on the `--jini-*` theme tokens. |
| `./samples/connectors/*.json` | universal | Example server.json definitions a host may copy or pass in. No source file imports them. |

## Ports first

The host binds the ports in `./ports`. The adapters consume them for installation
and browsing. The Marketplace requests registry pages when opened and accepts
an injected registry client or fetch implementation.

```ts
import type { ConnectorInstaller, ConnectorCatalogPort, ConnectorsCopy } from '@jini-ai/connectors/ports';
import { createRegistryClient, filterListings, mergeCurated } from '@jini-ai/connectors/catalog';

const registry = createRegistryClient({ fetch: hostFetch, cache: hostCache, clock: hostClock });
const page = await registry.list({ search: 'docs' });
const listings = filterListings({ listings: mergeCurated({ registry: page.listings, curated: hostCurated }) });
```

`RegistryFetch` is a fetch-like function (`({ url, signal? }) => response`), so the
client can read the response's byte stream and cancel through the signal. Native
`Response` works directly. Each page defaults to 4 MiB, 15 seconds and at most
1,000 entries. The client accepts `maxResponseBytes` and `timeoutMs` overrides.
`ListingCache` is a TTL cache whose `set` receives the absolute expiry. Use
`onCacheError` for coded cache diagnostics.

## Trust rules

- The publisher is the namespace before the first `/`.
- Registry publishers are unverified by default. Supply exact, independently
  verified publisher names in `verifiedNamespaces`. Entries in
  `untrustedNamespaces` always take precedence, including on cached pages.
- `filterListings` defaults to remote-only, verified publishers, newest version per
  name, deduplicated. `includeCommunity` keeps unverified publishers (still marked
  `verifiedPublisher: false`); `allowLocal` lets local package entries through.
- Curated entries are host-supplied and win on an id clash.

## `./mcp`

`@jini-ai/mcp` is an **optional peer**, used only by this subpath. A connect is one
`saveExternalMcpServer` write; a listing is the workspace's stored rows; a
disconnect is the store's delete plus the sign-in service's `disconnect`. OAuth is
started by the host's `ExternalMcpOAuthService.beginConnect`, never re-implemented
here. Local (stdio) listings are refused with `CONNECTOR_LOCAL_NOT_ALLOWED` unless
the host sets `allowLocal` and supplies a launch command.

## Connection status

A connection reads `connected`, `needs_auth`, `disabled`, `offline`, `error` (with `reason` and
`code`) or `checking`. `checking` and check results are never saved. For the MCP installer, pass
`checkConnection` (usually `probeExternalMcpServer` from `@jini-ai/mcp/federation/hosted`): the
card and the "+" menu then offer Retry, and `list` reports what the check found. Results are kept
by that installer instance, so share one instance between the page and the assistant. Installers
that return only the first three values need no change.

## Errors

One typed class, `ConnectorError`, with a stable code:
`CONNECTOR_REGISTRY_UNAVAILABLE`, `CONNECTOR_INVALID_URL`,
`CONNECTOR_LOCAL_NOT_ALLOWED`, `CONNECTOR_ID_CONFLICT`, `CONNECTOR_NOT_FOUND`. Every message names the
listing id or URL it is about. Sign-in failures keep the OAuth service's `OAUTH_*`
code. `createMcpFederationInstaller` takes an optional `checkUrl`: a returned
string refuses a typed address (`CONNECTOR_URL_REFUSED`) and is shown as written.
Plain http is accepted only where the store's `allowLanHttp` approves it; give the
tool handlers the same rule as `allowPlainHttp`.

Pass `redirectUri({ serverId })` with your public OAuth callback: redirect-based sign-in
fails without it. The sign-in link opens in a new tab, so a plain browser works as well
as a desktop shell, provided your callback route is served over HTTP.

## Agent skill

`skills/connectors/SKILL.md` ships in the package `files`. It tells an agent when to
use the two tools, to prefer verified remote connectors, and to point at the
`google-workspace` and `composio` plugins when the registry has no verified entry.

## Curated connectors and the drop folder

No vendor is built in. The host chooses its curated listings and passes them in
as MCP Registry server.json entries or `mcpServers` blocks:

```ts
import { curatedFromConfig } from '@jini-ai/connectors/catalog';
import linear from '@jini-ai/connectors/samples/connectors/linear.json' with { type: 'json' };
import notion from '@jini-ai/connectors/samples/connectors/notion.json' with { type: 'json' };

const curated = curatedFromConfig({ entries: [linear, notion] });
```

Only pass definitions your code ships: these listings are marked verified unless
you pass `{ verified: false }`. An entry states its auth mode with
`_meta["ai.jini/auth"]` (`auth` in a client block), used as given. Without one, and
for a pasted address, the installer asks the server before saving: an OAuth
challenge or published protected-resource metadata means sign-in, a normal MCP
answer means none, and anything else is a typed error with nothing saved. Known limit:
a server that answers `initialize` openly and asks for sign-in only on later calls is
saved as needing none. Pass the
installer `http` (the `OAuthHttpPorts` your sign-in service uses) and
`discoverResourceMetadata` (`discoverProtectedResourceMetadata` from `@jini-ai/oauth`). A host that keeps
connections in its own records passes `store` (`ConnectorStore`) instead of the
hosted repo and vault ports.

An invalid entry throws a `ConnectorError` that names it.

Import `createConnectorFolder` and `writeConnectorFile` from the Node-only
`@jini-ai/connectors/folder` subpath. Pass an existing directory to
`createConnectorFolder(path)`. Call `list()` for the current snapshot and
`subscribe(listener)` for debounced updates. Unsubscribe and call `close()`
when done. Each JSON file can be a server.json or an `mcpServers` block. Invalid
files produce rows with `file`, `code` and `message`. The loader only lists
configurations. Hosts control how they connect or launch servers.

`writeConnectorFile(path, server)` creates the directory if needed and returns
the path of the atomically published server.json. Client stdio commands use
`_meta["ai.jini/stdio"]` to retain their command, arguments and environment.
Treat the folder as private when imported configurations contain credentials.

## The page, its tabs and Add connector

```tsx
import { ConnectorsPage, defaultConnectorsTabs } from '@jini-ai/connectors/react';
import '@jini-ai/connectors/react/styles.css';
import { Dialog, Switch } from '@jini-ai/ui-kit/react';

<ConnectorsPage catalog={catalog} installer={installer} copy={copy} kit={{ Dialog, Switch }} curated={curated}
  tabs={[...defaultConnectorsTabs, { id: 'approvals', label: 'Always allow', render: () => <Approvals /> }]} />
```

The default tab lists added connectors, each with status, sign-in, remove and,
when the installer implements `setEnabled`, an on/off switch. **Add connector**
opens one search box and a paste field.

- `tabs` is an ordered list of `{ id, label, icon?, render(context) }`. Spread,
  reorder, drop or add. The context carries the catalog and installer state,
  `copy`, `curated`, `marketplace`, the card component, card actions, the scope
  id, the error-text function and `slots`. The tab list is hidden when there is
  only one tab. `tabId` and `onTabChange` let a host route on it. Keep tab ids
  stable: the first tab is the default and also catches unknown ids.
- `components.Card` replaces the card, `cardActions(listing, installed, { state,
  busy })` adds actions to it and `headerActions` adds to the page header.
- `chrome="panel"` drops the header (and `headerActions`) so the page sits in a
  host's own frame. `slots.beforeList` puts host content above the list.
- `targetServerId` highlights and scrolls to one stored connection.
- `scopeId` is passed to the installer calls, so an installer that honours it can
  keep a connector on for one app and off for another. The MCP federation
  installer ignores it.
- `errorText(code, error)` words a failure in the host's language; returning
  `undefined` keeps the built-in text.
- When a sign-in is outstanding, the page re-reads on window focus and says which
  connector signed in.
- With `curated` or `marketplace`, `catalog` may be left out. Host entries come
  first and hide registry rows naming the same server or endpoint.
- Labels beyond the required copy keys are optional and default to English.
- `kit` supplies the dialog and switch. `@jini-ai/ui-kit/react` has both; any
  components with the same props work. Pass it here or in `ConnectorUiProvider`'s ports.

## The composer's "+" menu

`useConnectorsMenuItem({ installer, copy, onAdd, onManage })` returns a
`@jini-ai/chat` plus-menu item: Connectors, with Add connector, Manage
connectors and one on/off switch per added connector. Pass it in
`slots.plusMenuItems`; the host opens its own connector page from `onAdd` and
`onManage`.

## Saving connector files

Pass `saveConnectorFiles` to turn the paste field into the file form. It previews
HTTPS URLs, server.json and Claude Desktop or Cursor `mcpServers` blocks. Bind
the port to your host's file writer. For a Node host, call
`writeConnectorFile(folderPath, server)` for each submitted server. Search reads
the folder snapshot after the watcher sees the save.

Pass `marketplace={{ folder, registry }}` to connect a folder and optionally
override the default public MCP Registry client. Custom registry clients can
set `verifiedNamespaces` for publishers the host has independently verified.
The registry search includes community and local entries, takes the newest version
per server, labels each source and puts verified entries first.

## Local app links

Install the optional `@jini-ai/mcp` peer. Call this once per app, passing the
host's daemon server factory, durable encrypted vault and human approval port.
Use one private discovery directory per OS user, shared by participating apps.
The server factory returns an unbound Node HTTP server. Keep request headers
out of diagnostics.

```ts
import { setupAppLink } from '@jini-ai/connectors/app-link';

const links = await setupAppLink({
  app: { id: 'editor', name: 'Editor', icon: 'document', open: 'editor:' },
  directory: host.userAppRegistry,
  daemon: { createServer: listener => host.daemon.createServer(listener) },
  storage: { vault: host.vault, workspaceId: host.workspaceId, principalId: host.userId },
  askHuman: request => host.askHuman(request),
  onRecordIssue: issue => host.reportRecordIssue(issue),
  tools: [{
    id: 'document_count', description: 'Count open documents',
    inputSchema: { type: 'object', properties: {} }, requiresConfirmation: false,
    call: async () => String(await host.documents.count()),
  }],
  files: {
    maxBytes: 50 * 1024 * 1024,
    onOffer: (peer, offer) => host.inbox.add(peer, offer),
    onProgress: (peer, offer, bytes) => host.progress(peer, offer.size, bytes),
  },
});
host.onShutdown(() => links.close());
```

Read `await links.list()` for a snapshot. Call `links.connect(id)` from the
person's action. The receiving host returns one approval answer with choice
`tools`, `askAI`, `both` or `neither`, or a declined answer. AI consent is
stored only. Supply `links.mcp(id)` as a federation session and list its tools
before calling. Use `links.off(id)` to revoke the pair.

Send with `links.offer(id, { path, name, type, expiresAt })` using an absolute
expiry in milliseconds. Receive with `links.download(id, offer, destination)`.
Each host chooses its own local path. The destination must be new.
