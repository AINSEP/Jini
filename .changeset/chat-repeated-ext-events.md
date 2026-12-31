---
"@jini-ai/chat": patch
---

`mergeRunEvents` keeps equal `ext` events in one reply. A host that streams content as `ext` events no
longer loses a repeated short piece live. Equal ones are matched by occurrence, so a full replay adds
nothing and a longer replay of a saved prefix adds only the new ones. Mid-run and peer messages match by
their own id, and the run stream's state events match by content, as before. A replay of only the tail
needs an `eventId` or a `cursor` on each event.
