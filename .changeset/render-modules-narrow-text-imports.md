---
"@jini-ai/core": patch
"@jini-ai/cms": patch
---

Add `@jini-ai/core/text/escape`, a dependency-free entry for `escapeHtml`, `escapeXml` and `escapeRegExp`, and use it in the CMS render modules. Importing them no longer loads the whole `@jini-ai/core/text` barrel, which matters to hosts that render themes in short-lived workers.
