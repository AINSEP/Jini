---
'@jini-ai/chat': minor
'@jini-ai/admin': minor
---

Hosts can now tell a message the person typed from one sent by code. `runContext` receives `origin`: `'composer'` only when the person typed and sent the words, `'programmatic'` for anything code wrote or sent, including a draft code filled and the person then edited. Treat an absent value as `'programmatic'`.

Hosts that write dictation into the composer should call `composerHandle.insertDictation` instead of `insertText`, or dictated messages read as `'programmatic'`.
