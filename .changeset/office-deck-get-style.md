---
"@jini-ai/office": patch
---

`deck.get` without a `slideId` no longer returns a `style` key with an undefined value for a deck that has no shared
style, so the result is valid JSON output.
