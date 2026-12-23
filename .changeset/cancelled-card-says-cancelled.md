---
"@jini-ai/chat": patch
---

A confirmation card the person cancelled now closes as "Cancelled" instead of "Answered", also when
the tool then ends as a failed call or the card belongs to the agent CLI's own tool call. A single
approval card whose offered choice is `allow` or `deny` now reports "Approved" or "Denied".
