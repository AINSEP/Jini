---
"@jini-ai/agent-runtime": minor
---

Add `@jini-ai/agent-runtime/provider-env` and a `providerEnv` option on `createNativeAgentRuntime`: CLI children no longer inherit credential-shaped env names, and each CLI receives only the provider keys its owner opted in (login shell first, then a boot-held map), with diagnostics that name the variable and never its value.
