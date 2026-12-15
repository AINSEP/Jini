---
"@jini-ai/agent-plugins": patch
---

The Agent Plugin tools file parser (`parseAgentPluginToolsFile`) no longer limits the number of declarations (was 128), the description length (was 8000 characters) or the input schema size (was 64 KiB). Oversized schema `examples` are kept instead of being dropped with a diagnostic. The name pattern, the `.mjs` module rule, the object-schema rule, the non-empty description and the at-least-one-declaration rule still apply. The refusal texts changed to `tools must list at least one declaration` and `tool '<name>' needs a non-empty description`.
