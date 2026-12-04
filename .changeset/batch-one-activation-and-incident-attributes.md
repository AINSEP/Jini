---
"@jini-ai/plugins": patch
"@jini-ai/diagnostics": patch
"@jini-ai/provider-plugins": patch
---

Observe plugin installation and activation separately. Preserve the installed version and rollback files when activation fails, and return fixed copy with an optional incident reference field. Keep report-specific secrets out of telemetry attribute keys and values.
