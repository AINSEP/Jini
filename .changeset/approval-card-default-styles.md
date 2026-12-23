---
"@jini-ai/chat": patch
---

Approval cards in `ChatPane` are styled without `reference.css`, from the pane's own colours in light and dark, at zero specificity so host rules win. `reference.css` no longer falls back to fixed white, black and yellow; it reads the shared theme tokens.
