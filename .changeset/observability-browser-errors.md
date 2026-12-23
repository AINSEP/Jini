---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

An error a page reports keeps its name, code, causes and grouped errors, and the error ID the page showed. A
page's report never replaces an error already saved under its ID. `ErrorReport` has a new optional
`keepExisting` in its context.
