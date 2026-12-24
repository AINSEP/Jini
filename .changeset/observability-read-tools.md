---
"@jini-ai/observability": minor
"@jini-ai/core": minor
---

The assistant can read what the observability page shows: one read-only tool per reader method
(`observability_read_examples`, `_trace_spans`, `_launches`, `_ai_runs`, `_ai_totals`, `_error_groups`,
`_error_occurrences`, `_crashes`, `_resource_samples`, `_resource_series`, `_freezes`, `_jobs`,
`_job_totals`, `_startup_steps`, `_page_paints`, `_page_paint_totals`) and
`observability_read_export_status`. Each needs `system.read` and is registered only when the reader the
host passes as `traceTimings`, or `readExportStatus`, has the read, so a host that already passes a
reader gets new tools. No existing tool name changes.
