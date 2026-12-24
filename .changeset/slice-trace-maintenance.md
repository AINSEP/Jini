---
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

Clear trace history and prune large traces in bounded transactions, allowing the store to stop between batches. Deleted pages can be reused and incremental reclamation can return pages to the filesystem.
