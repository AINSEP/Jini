---
"@jini-ai/agent-runtime": patch
---

Report a CLI agent's turn cap as the direct loop's `max_tool_turns` verdict. Claude Code's
`error_max_turns` result and ACP's `max_turn_requests` stop reason now emit the same terminal
`end` event, so a capped run is no longer indistinguishable from a completed one.
