---
"@jini-ai/agent-runtime": patch
"@jini-ai/canvas": patch
"@jini-ai/chat": patch
"@jini-ai/daemon": patch
"@jini-ai/devops": patch
"@jini-ai/provider-plugins": patch
"@jini-ai/server": patch
"@jini-ai/ui": patch
---

Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.
