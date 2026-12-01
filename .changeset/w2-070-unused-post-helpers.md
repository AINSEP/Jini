---
"@jini-ai/cms": minor
---

Remove the unused unbound `contributePostTools` and `contributePostPreviewTools` entry points,
`HTML_DOCUMENT_KINDS`, and `SYSTEM_MUTATION_ACTOR`. Hosts continue to use `buildPostRegistrations`
and the contributors returned by `bindPostPreviewTools`. System writes pass an explicit actor.

Consolidate post rollback, history, row mapping, memory-store, autosave-type and presentation
helpers while preserving the live write, authorization and validation paths. See
`development/cut-log/w2-070.md` for the removal ledger and cross-repository exclusions.
