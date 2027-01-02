---
"@jini-ai/observability": patch
---

Log file sinks recover after a failed write. The rotating JSON, plain-line and durable incident sinks wait one second after a failure, try again, and become healthy when a write succeeds. A partly written record is removed, so the next record starts on its own line and older files are kept.
