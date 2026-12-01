---
"@jini-ai/db": minor
"@jini-ai/desktop-host": minor
---

Retire the unused DB exports `authorizeDestinationVaultContext`, `siteSchemaName`, and `databaseTransferAgentToolCatalog`. Use the vault's injected authorizer, `inspectTarget`, and `getDatabaseTransferAgentToolCatalog` at their existing entry points. Database tool readers now use the shared limit parser without an `optionalNumber` hook.

Retire the desktop-host `./bridge-testing` subpath. The bridge mock now lives with the package's tests.
