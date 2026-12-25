---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
"@jini-ai/agent-plugins": patch
"@jini-ai/plugin-catalog": patch
---

Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an
optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`.
The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and
cleared and aged like the other signal tables. A store without these keeps working as before. Warnings
are not exported.

Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and
the `sink` option is optional. Pass `warnings: false` to turn them off.

The observability page lists them under Resources, and its first tab shows a warning card while one is
still going on.

The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form
under Resources, and to the observability tools for `observability_read_warning_settings` and
`observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off
while the app runs.
