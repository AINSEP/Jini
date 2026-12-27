---
"@jini-ai/core": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/server": patch
---

Keep first-token timing with content capture off, record startup stages through the configured trace port, and surface standalone tool failures on their run's trace. The AI run result also indicates when a successful reply had tool failures.
