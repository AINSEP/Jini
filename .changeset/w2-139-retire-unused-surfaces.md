---
"@jini-ai/registry": minor
"@jini-ai/sandbox": minor
"@jini-ai/search": minor
---

Retire unused E2B workspace and content-registry APIs, scoped/manual catalog readers,
and unused search helpers. Preserve live catalog permission filtering, Node worker
execution, search validation and persisted index formats. Search types now come
from the canonical Core declarations while existing root type exports stay available.
See development/cut-log/w2-139.md for the complete retirement ledger and CI status.
