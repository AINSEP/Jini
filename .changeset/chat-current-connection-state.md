---
"@jini-ai/chat": patch
---

Clear chat reconnect state when the durable subscription reopens and clear stale transport errors when the saved run confirms recovery. Ending observation during recovery also stops the reconnect. Recovery preserves notices from earlier observers.
