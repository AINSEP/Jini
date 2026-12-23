---
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/admin": patch
---

The error-saving self-test answers `not_checked`, not pass or fail, for a check it had nothing to read for. The
page's own successful, fast reads are left out of Requests. A refused export save that carries no code of its own
is shown as `observability_export_save_failed`. A crash that cannot be saved on a read-only disk reports the
disk's code instead of `ENOENT`.

A refused clear that carries no code of its own is shown as `observability_clear_failed`.
