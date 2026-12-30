---
"@jini-ai/voice": minor
---

While a hold lasts, `PushToTalkMicButton` shows the words heard so far in the composer textarea and
leaves one final copy. `PushToTalkCapture.start` takes an optional `onPreview`, the Web Speech sources
call it and now keep words that were still interim at release, and `createFakeVoiceSource` accepts
scripted `previews`.
