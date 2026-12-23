---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

After a hard kill the number of lost records cannot be known, and it is now said rather than left to
look like none. `ObservabilityLosses` has an optional `note`, filled by the server module, and the
saved error of a process that ended unexpectedly says that records it had not yet written are lost
and are not counted.
