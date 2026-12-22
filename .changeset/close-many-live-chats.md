---
"@jini-ai/http-kit": minor
"@jini-ai/daemon": minor
---

The close-live-chat route also takes `chatIds`, `principalId` or `everyone: true`. Closing another person's chats is refused unless the host supplies `canCloseOthers`. A `principalId` in the body is now read, where it used to be ignored.

`@jini-ai/daemon` exports `toLegacyWarmPeerRecord` for hosts that keep the older peer-turn record shape.
