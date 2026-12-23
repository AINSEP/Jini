---
"@jini-ai/provider-plugins": patch
---

SQLite trace store: one refused record no longer loses its whole batch. When a commit fails on a
constraint or type error, the records are saved one by one and only the refused ones are counted as
lost. A full or read-only disk still drops the batch without retrying. AI run times are rounded to
whole milliseconds, and a run event without `tags` is saved.

The writer now commits in slices of about 2 ms and yields between them, and opens the file with
`PRAGMA synchronous = NORMAL`, so a batch no longer holds up the app's requests.
