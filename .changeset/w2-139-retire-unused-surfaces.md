---
"@jini-ai/registry": minor
"@jini-ai/sandbox": minor
"@jini-ai/search": minor
---

Retire unused E2B workspace and content-registry APIs, scoped/manual catalog readers,
and unused search helpers. Preserve live catalog permission filtering, Node worker
execution, search validation and persisted index formats. Search types now come
from the canonical Core declarations while existing root contract types stay available.

Remove the retired E2B SDK dependency and keep the per-call worker environment allowlist
internal. Search target promotion now returns whether the switch succeeded. Read the
replaced generation from `listRetired`. The search indexer uses the existing limits of
five attempts per revision and 100 records per scan page. The search registry defaults
to the built-in provider.

See development/cut-log/w2-139.md for the retirement ledger and verification results.
