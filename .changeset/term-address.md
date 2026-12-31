---
"@jini-ai/cms": minor
---

Allow term renames to set a taxonomy-scoped slug through the service, admin route and assistant. SQL hosts using slugs should add a nullable text column named `slug` to their terms table and a unique index named `terms_taxonomy_slug` on `(workspace_id, taxonomy_id, slug)` before accepting slug writes. Custom repositories should implement `listByTaxonomy` and enforce the same uniqueness on write.
