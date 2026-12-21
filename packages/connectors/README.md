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
| `./catalog` | universal | `createRegistryClient` over the MCP registry, zod-validated pages with cache fallback, `normalizeEntry`, `filterListings`, `mergeCurated`, `listingFromUrl`. |
| `./mcp` | node | `createMcpFederationInstaller`: `ConnectorInstaller` over `@jini-ai/mcp`'s hosted federation store and the host's OAuth sign-in service. |
| `./tools` | universal | `find_connector` / `connect_connector` catalog, handlers, risk map and target-bound approval. Installs run directly by default. Hosts with an explicit confirmation policy can supply `askHuman`. Use `deliverAuthUrl` to send private OAuth links directly to the person. |
| `./react` | browser | `ConnectorsPage`, `ConnectorCard`, `useConnectorCatalog`, `useConnectorInstaller` and the optional `ConnectorUiProvider`. |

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

## Errors

One typed class, `ConnectorError`, with a stable code:
`CONNECTOR_REGISTRY_UNAVAILABLE`, `CONNECTOR_INVALID_URL`,
`CONNECTOR_LOCAL_NOT_ALLOWED`, `CONNECTOR_ID_CONFLICT`, `CONNECTOR_NOT_FOUND`. Every message names the
listing id or URL it is about.

## Agent skill

`skills/connectors/SKILL.md` ships in the package `files`. It tells an agent when to
use the two tools, to prefer verified remote connectors, and to point at the
`google-workspace` and `composio` plugins when the registry has no verified entry.

## Built-in connectors and the drop folder

`curatedConnectors` from `./catalog` loads the verified definitions shipped in
`connectors/*.json`. The JSON files use the MCP Registry server.json format.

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

## Add connector and Marketplace

Pass `saveConnectorFiles` to `ConnectorsPage` to enable the Add connector
dialog. It previews HTTPS URLs, server.json and Claude Desktop or Cursor
`mcpServers` blocks. Bind the port to your host's file writer. For a Node host,
call `writeConnectorFile(folderPath, server)` for each submitted server. The
Marketplace reads the folder snapshot after the watcher sees the save.

Pass `marketplace={{ folder, registry }}` to connect a folder and optionally
override the default public MCP Registry client. Custom registry clients can
set `verifiedNamespaces` for publishers the host has independently verified.
Marketplace includes community and local entries, takes the newest version
per server, labels each source and puts verified entries first.
