---
"@jini-ai/provider-plugins": patch
---

The SQLite trace store keeps more records when the app is busy. A write transaction's time limit grows with the
queue, the bundled drivers reuse prepared write statements, and the WAL checkpoint runs after the queue has gone
quiet instead of inside a commit. SQLite's automatic checkpoint stays as the limit, at 4,000 pages.
