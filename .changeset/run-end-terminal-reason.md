---
"@jini-ai/protocol": patch
"@jini-ai/daemon": patch
---

Carry a parser's terminal reason onto the run's `end` payload. A CLI run that stops at its turn
cap now ends with `reason: "max_tool_turns"`, which a host already reads to offer "Continue".
