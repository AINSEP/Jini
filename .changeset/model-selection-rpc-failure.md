---
"@jini-ai/agent-runtime": patch
---

Stop and show the actual RPC failure when model selection fails for reasons such as signing in or an internal error. Continue with the current model only when the method is missing or a legacy agent refuses the requested model.
