---
"@jini-ai/core": minor
"@jini-ai/registry": minor
"@jini-ai/mcp": minor
---

Rank tool search with one shared BM25F ranker (`@jini-ai/core/tool-search-ranker`) in the in-memory catalog, the SQLite catalog and the mcp command index, so the same rows and query give the same order everywhere. Query stopwords such as "a" and "the" no longer match "ads" or "theme", plurals and verb forms match their stems, and camelCase ids split into words. Add the `ToolSearchEngine` port: `createMemoryCatalog`, `searchToolCatalog`, both catalog store factories and the command surface host's `searchEngine` accept an engine, with BM25F as the default. SQLite search ties now keep reseed order instead of id order.
