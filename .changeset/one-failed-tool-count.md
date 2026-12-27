---
"@jini-ai/chat": patch
---

A reply's end line, its tool cards and its collapsed tool line now count failed tool calls the same
way: a failure that was retried successfully is not counted.
