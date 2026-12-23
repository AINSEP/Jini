---
"@jini-ai/mcp": patch
---

The roster change bus now passes `{ cause, timedOut }` to `createLoweringError`, so a host can log why lowering tool access failed and tell a deadline from a listener error. Factories that take no argument keep working.
