---
"@jini-ai/office": patch
"@jini-ai/agent-plugins": patch
---

The Slides editor saves an open draft when the user leaves it, instead of dropping it. Opening the deck again waits up to ten seconds for that save. If it fails or takes longer, the Office page says so, or the new `onSaveFailed` option of `mountOffice` receives the error and the deck's id and title.
