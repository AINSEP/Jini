---
"@jini-ai/connectors": minor
---

Breaking: `curatedConnectors` is removed and no vendor is built in. Migrate with `curatedFromConfig({ entries: [linear, notion, composio] })`, importing those from `@jini-ai/connectors/samples/connectors/<name>.json`, and pass the result to `ConnectorsPage` as `curated`.
