---
"@jini-ai/voice": minor
---

Hold actions accept a `trigger` name, so releasing one control (Space) no longer ends a hold started by another (the pointer). `PushToTalkMicButton` gains `keepHoldOutside`, and `primaryPointerHoldHandlers` gives host-drawn buttons the same primary-pointer hold that lasts until release.
