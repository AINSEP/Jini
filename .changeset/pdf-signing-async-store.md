---
"@jini-ai/office": minor
---

`@jini-ai/office/pdf/signing` adds `createAsyncPdfSigning`, for hosts whose database is asynchronous. It works over a store port scoped by workspace, keeps each person's saved signature private, and publishes each signed copy once even when a request is retried. `createPdfSigningPort` accepts either service. The SQLite signing store is unchanged.
