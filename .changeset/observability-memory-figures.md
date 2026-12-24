---
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

Memory figures: the Resources page calls its mean figures "average" instead of "typical" and says that a row
covers every process of one role. A reading stored once for each active run is counted once. The signal tables
are now trimmed when the trace file is over its size limit, not only by age.
