---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
"@jini-ai/http-kit": patch
"@jini-ai/daemon": minor
---

Record failures as they happened.

- A request can say that it failed after a good status, or that an error status was expected, and can give its own outcome label.
- A provider attempt that the run got past is saved as recovered.
- A reported program failure keeps its exit code, signal and redacted stderr, and the SQLite trace saves them.
- Cancelled work is no longer also reported as an error.
- A resumed run records its new attempt as a trace linked to the first, and run events name the request that started the run.
- The browser port announces lost events again when the batch that announced them was not accepted.
- The SQLite log store counts and reports a record it cannot store instead of throwing, and keeps the first error when a rollback also fails.
