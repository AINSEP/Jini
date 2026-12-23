---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
---

Expose reported base input and output token rates as optional model metadata when the CLI provides them. Unknown rates remain absent, and older CLIs can still list models without pricing.
