---
'@jini-ai/daemon': patch
---

A read-only run's tool catalog keeps the unaudited start-up lookup, filtered like `describe`, so publishing its start-up tools no longer adds describe calls to the tool-call history. `describeForStartup` now accepts the same optional inputs as `describe`. The audited tool catalog (`withToolCatalogAudit`) now passes `describe`'s options to its source and keeps the source's start-up lookup.
