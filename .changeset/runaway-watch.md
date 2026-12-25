---
"@jini-ai/core": minor
"@jini-ai/observability": minor
---

Add a watch for work that does not stop. `createRunawayWatch` takes the calls and freezes a host reports and one processor reading a minute, and tells a sink when to show a warning (a call that keeps repeating, a processor that stays busy, frequent freezes), when to interrupt and when the warning is over. The types are in `@jini-ai/core/contracts/observability-module`. It saves nothing and starts no timer.
