---
"@jini-ai/agent-runtime": minor
---

Retire the unused root forwarding exports for individual CLI definitions and their helpers. Select built-in definitions through `AGENT_DEFS` or `getAgentDef`; `opencodeAcpAgentDef` remains an explicit root export.

Remove the retired Gemini CLI stream decoder and tool-call receipt. Use `classifyAgentAuthFailure` for Cursor and DeepSeek authentication guidance and classification, and `discoverModels` for Devin, goose, Hermes, Cursor and Grok model discovery. Their active launch, discovery and authentication behavior is preserved. The full retirement and restoration inventory is recorded in `development/cut-log/w2-036.md`.
