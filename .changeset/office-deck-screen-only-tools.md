---
"@jini-ai/office": patch
---

`deck.chart` and `deck.preview` are now marked for the screen only, like `deck.image`, and calls to all three by the assistant are refused. Hosts must report the person as the caller for calls made by the Slides page.
