---
"@jini-ai/chat": patch
---

A message whose reply was stopped is no longer resent to the agent as never delivered. The next prompt carries it, with the partial reply, as context that must not be answered or continued unless the newest message asks. `historyForTranscript` now keeps a stopped reply as a labeled note instead of dropping it.
