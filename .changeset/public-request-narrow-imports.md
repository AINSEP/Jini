---
"@jini-ai/core": patch
"@jini-ai/cms": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/diagnostics": patch
"@jini-ai/integrations": patch
"@jini-ai/plugins": patch
"@jini-ai/cookie-consent": patch
---

Publish narrow core owners and a cookie-consent contract entry. Use those leaves in public-request dependencies so importing them no longer loads the core root barrel.
