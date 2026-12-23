---
'@jini-ai/chat': patch
---

The embed widget's SSE transport now reports an `end` event with reason `error` as a failed run instead of a completed one.
