---
"@jini-ai/observability": patch
---

Observability page: a second visual cleanup.

New optional inputs on `ObservabilityPage`:

- `errorTitle?: (errorType: string) => string | undefined` supplies a display title for an error type, used in the error tables and the heading of an opened error. Without it, or when it returns nothing, a dotted id is worded (`measure.sync` shows as "Measure sync failed"). The raw id stays in a `title` attribute. What is recorded and stored is unchanged.
- `showTitle={false}` leaves out the page's own "Observability" title, for a host that already shows one.

Visible changes: the time range and Refresh sit beside the title and are hidden where they change nothing; tab rows that do not fit wrap onto more lines instead of scrolling sideways, with 16px below the main tabs' divider; Errors opens on the first sub-tab with rows and shows counts; empty table columns and zero figures are left out; "too few to tell" is now a dash with a tooltip; First seen and Last seen are one column; single calls are a table; release fields offer the recorded versions.

Styling: the accent is `--jini-observability-accent` (default `--jini-success`), and fields are filled with `--jini-observability-field` (default the page background) in place of `--jini-surface`.
