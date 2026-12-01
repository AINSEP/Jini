---
"@jini-ai/ui": minor
"@jini-ai/core": minor
---

Retire the unused memory connected/advanced views, legacy memory browser bindings and standalone memory controller exports. Remove unused media label overrides, empty UI catalog and inverse predicate; move the unconsumed media rows fake to private test support while retaining the whole-map fake used by Tovu tests.

Drop unused generated-card browser dark-palette, extra stylesheet and native-submit options, and the unused secret-field metadata member. Reuse core card contracts and the sandbox proxy template while preserving current card output, host theming, validation and credential handling. See development/cut-log/w2-151.md for restoration paths and retained contracts.
