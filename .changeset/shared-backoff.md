---
"@jini-ai/core": patch
"@jini-ai/chat": patch
"@jini-ai/cms": patch
"@jini-ai/commerce": patch
"@jini-ai/daemon": patch
"@jini-ai/devops": patch
"@jini-ai/infra": patch
"@jini-ai/integrations": patch
"@jini-ai/observability": patch
"@jini-ai/platform": patch
---

`@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.
