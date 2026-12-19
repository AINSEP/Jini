---
"@jini-ai/integrations": patch
---

Project media operation records with `projectAsyncOperationRecord({ record })` from `@jini-ai/integrations/media-providers` before passing them to a strict pre-0.7.31 validator. Version 0.7.31 added the optional `error.failure` diagnostic object to stored rows. The projection keeps the legacy nullable `error` shape with a string `message` and optional numeric `status` and string `code`, while retaining diagnostics on the original record.
