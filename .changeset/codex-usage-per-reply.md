---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
"@jini-ai/protocol": patch
"@jini-ai/core": patch
"@jini-ai/chat": patch
---

Codex token usage now describes the reply it is attached to. A live chat reply counts all of its
model calls, not only the last one. A resumed one-shot Codex run can only report totals that include
earlier replies; its `usage` event is marked `includesEarlierTurns`, and chat totals leave those
token counts out.
