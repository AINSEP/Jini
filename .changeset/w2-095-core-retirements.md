---
"@jini-ai/core": minor
"@jini-ai/platform": minor
---

Retire unused core tagged-text suppression, relative-minute formatting, provider-owned URL replacement, standalone projection/option type exports, reverse tool-name lookups, tool-call example arguments and explicit locale fallbacks. Current Jini and Tovu consumers retain their active contracts; ACP and artifacts keep their own suppression implementations.

Remove the unused platform mail `escapeHtml({ value })` export. Mail, menu, OAuth callback and static redirect rendering now use the existing `@jini-ai/core/text` HTML escaper. Consolidate settings authorization and input declarations without changing grants, transactions or revisions.
