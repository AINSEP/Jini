---
"@jini-ai/office": patch
---

When a deck tool changes a slide's layout, the host's `SlideAssets.authorize` is now asked about every Library reference in the new layout, including one the slide already had.
