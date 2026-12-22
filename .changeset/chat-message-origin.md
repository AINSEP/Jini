---
'@jini-ai/chat': minor
'@jini-ai/admin': minor
'@jini-ai/voice': minor
---

Hosts can now tell a message the person typed from one sent by code. `runContext` receives `origin`: `'composer'` only when the person typed and sent the words, `'programmatic'` for anything code wrote or sent, including a draft code filled and the person then edited. Treat an absent value as `'programmatic'`.

`useComposerVoiceInput` now inserts transcripts with `composerHandle.insertDictation` when the composer has it, so microphone dictation counts as `'composer'`. `insertText` stays `'programmatic'`.

A host that rewrites the person's own draft, for example to redact it before sending, can call `composer.setDraft(text, { keepOrigin: true })` to keep its origin.
