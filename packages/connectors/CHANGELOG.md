# Changelog

## Unreleased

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
