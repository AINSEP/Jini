---
"@jini-ai/daemon": minor
---

A run that only needs consent for CLI tools now fails with `NATIVE_TOOL_APPROVAL_REQUIRED` (it was `NATIVE_TOOL_POLICY_UNSUPPORTED`) and carries the tool keys in `error.details.keys`. The run still does not start.
