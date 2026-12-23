---
"@jini-ai/agent-plugins": patch
---

The observability and error boundaries skill names `@jini-ai/observability` instead of the old
`@jini-ai/diagnostics/observability` subpath.

It also gives the current rule for error text: an error's type, code, message, stack and causes go out,
masked by `redactErrorText`; output of a failed tool is not error text.
