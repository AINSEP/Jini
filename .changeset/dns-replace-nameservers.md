---
"@jini-ai/devops": patch
"@jini-ai/core": patch
---

Add `dns_replace_nameservers` and the `DnsRegistrar` port (`planNameserverChange`,
`applyNameserverChange`). A host supplies `registrarFor` (its registrar adapter and saved
credentials) and `approvalToolHandler`; with no adapter the tool returns manual steps. No registrar
adapter ships with this release.
