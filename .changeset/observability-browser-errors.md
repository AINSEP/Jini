---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

An error a page reports keeps its name, code, causes and grouped errors, and the error ID the page showed. A
page's report never replaces an error already saved under its ID. `ErrorReport` has a new optional
`keepExisting` in its context.
A row a page wrote under its own ID gives way to a later server report. A malformed name or code, or a chain
past the limits, drops that label or cuts the chain instead of refusing the whole batch.
