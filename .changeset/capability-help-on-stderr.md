---
"@jini-ai/agent-runtime": patch
---

Read a CLI's `--help` from stderr when its stdout is blank, so optional flags are detected for CLIs that print help there. A failed `--help` still leaves every optional flag off.

This changes behaviour for OpenCode: current builds print help to stderr, so they now get `--auto` in the default permission mode and tool calls no longer stop for approval. `permissionMode: 'restricted'` is unchanged.
