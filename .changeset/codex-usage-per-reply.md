---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
"@jini-ai/protocol": patch
"@jini-ai/core": patch
"@jini-ai/chat": patch
---

Codex token usage now describes the reply it is attached to. A live chat reply counts all of its
model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size
notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its
`usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it
is not added to other replies' counts.
