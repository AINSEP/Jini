---
"@jini-ai/agent-runtime": minor
---

`createProviderEnvResolver` and `createNativeAgentRuntime` take `savedKeys`, an asynchronous per-CLI
source of keys a person saved, with `savedKeyPolicy` and `savedKeyTimeoutMs`. With it, results carry a
per-agent `fingerprint` for live-session and model-probe keys.
